// routes/adminEmail.routes.js — admin e-mail campaigns (feat/email-campaigns), mounted at /api/admin/email.
// Every route needs an admin and the email.send permission (map at the end). No approval step (owner, 21 Dec 2026).
//   GET    /status                    provider set up?, today's mail and campaign counts, the daily limits, queued
//   POST   /audience/count { audience, kind } → { total, withEmail, noEmail, unsubscribed, sendable, dailyLimit, days }
//   GET    /people?q=&role=           accounts to pick (students, brands, employers, organizers, travelers), 20 at most
//   GET    /groups                    voucher groups (a group of students) to send to
//   GET    /campaigns                 newest first          POST /campaigns { name, kind, audience, subject, preheader,
//   GET    /campaigns/:id             (+ people: the picked     heading, body, button, imageUrl, replyTo } → draft
//                                      accounts' labels)
//   PUT    /campaigns/:id             draft / scheduled only (a scheduled one goes back to draft)
//   DELETE /campaigns/:id             drafts only
//   POST   /campaigns/preview         { …the fields } → { subject, preheader, html, text, problem } (no campaign needed)
//   POST   /campaigns/:id/test        to the requesting admin's own address only, "[test] " subject (5 a minute)
//   POST   /campaigns/:id/send        { scheduleAt? } now (preparing) or later (scheduled, Karachi time)
//   POST   /campaigns/:id/pause | /resume | /cancel
//   GET    /campaigns/:id/results     counts, and the share of the list still queued
//   GET    /campaigns/:id/recipients?page=&limit=&status=&q=   (feat/email-campaigns-redesign) the list written when
//                                      sending started, read only: address, status, why it was skipped, when. 50 a
//                                      page at most; nothing new is kept
//   GET    /install/summary           (feat/app-install-reach) the "get the app" reminder: per segment (come_back /
//                                      get_app) students without the app, sendable now, reminded too often / too
//                                      recently, installed after a reminder; the preset copy; the rules
//   POST   /install/campaign { segment, reason }  a draft with the preset copy (audience install, purpose
//                                      app_install); the reason (at least 10 characters) is kept and logged. Then
//                                      the usual /campaigns/:id/test, /send, /pause, /resume, /cancel, /results.
//   GET    /not-on-app?reason=&city=&university=&seen=&reminders=&emailable=&page=  (feat/not-on-app) students with
//                                      no valid push token: why, last seen, app version, reminders, e-mail status;
//                                      the address MASKED; counts per reason; 50 a page; no export
//   POST   /not-on-app/plan { ids | all + filters }  per copy (logged_out / come_back / get_app) how many get it now
//                                      and what is skipped and why
//   POST   /not-on-app/send { ids | all + filters, reason }  one install campaign per copy (≤2,000 each), started
//                                      now; the install rules apply (max 3, 7 days apart, stop once a token is saved,
//                                      MAIL_CAMPAIGN_DAILY_LIMIT); AdminActionLog email.notonapp.create
//   GET    /not-on-app/results        the app_install campaigns: sent, opened, installed / logged in after it
// Every action is a domain event email.campaign.* (who, which, when). The recipient list leaves the server only
// through /recipients, a page at a time, to an admin with email.send.
const express = require("express");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const auth = require("../middleware/auth.middleware");
const User = require("../models/User");
const EmailCampaign = require("../models/EmailCampaign");
const EmailCampaignSend = require("../models/EmailCampaignSend");
const audience = require("../services/email/audience");
const template = require("../services/email/template");
const { karachi, fromKarachi } = require("../services/push/campaigns");
const { recordSafe } = require("../services/domainEvents");

const router = require("../middleware/objectIdParams")(express.Router());
const isId = (v) => mongoose.isObjectIdOrHexString(v) && /^[a-f0-9]{24}$/i.test(String(v));
const bad = (m) => Object.assign(new TypeError(m), { status: 400 });
const notFound = (res) => res.status(404).json({ error: "Not found", message: "Not found" });
const fail = (res, err) => {
  if (err instanceof TypeError || err?.status === 400) return res.status(400).json({ error: err.message, message: err.message });
  console.error(`[admin email] (${err?.name})`);
  return res.status(500).json({ error: "Something went wrong", message: "Something went wrong" });
};
const conflict = (res, status, message) => res.status(409).json({ error: "WRONG_STATUS", status, message });
const event = (type, c, actor, data = {}) => recordSafe(`email.campaign.${type}`, randomUUID(), { actor, subject: { kind: "EmailCampaign", id: c._id }, data });

router.use(auth, async (req, res, next) => {
  try {
    const id = String(req.userId || "");
    if (!isId(id)) return res.status(403).json({ message: "Access denied. Admins only." });
    const user = await User.findById(id).select("role adminAccess");
    if (!require("../services/adminAccess").isAdminAccount(user)) return res.status(403).json({ message: "Access denied. Admins only." });
    next();
  } catch (err) { fail(res, err); }
});

const limiter = (limit, message) => require("express-rate-limit").rateLimit({
  windowMs: 60_000, limit, keyGenerator: (req) => String(req.userId), standardHeaders: true, legacyHeaders: false, message: { message },
});
const countLimit = limiter(30, "Too many audience counts. Try again in a minute.");
const testLimit = limiter(5, "Too many test e-mails. Try again in a minute.");

const EDITABLE = ["draft", "scheduled"];
const CANCELLABLE = ["draft", "scheduled", "preparing", "sending", "paused"];
const STATUS_LABEL = { campaign_limit: "today's campaign e-mails are used up: it goes on tomorrow", shared_reserve: "today's e-mails are used up (the rest are kept for sign-up codes): it goes on tomorrow", provider_quota: "the e-mail provider's quota is used up: it tries again in an hour", provider_error: "the e-mail provider isn't answering: it tries again soon" };

const view = (c) => ({
  _id: c._id, name: c.name, kind: c.kind, status: c.status,
  audience: { mode: c.audience?.mode || "filters", filters: c.audience?.filters || {}, userIds: (c.audience?.userIds || []).map(String), emails: c.audience?.emails || [], ...(c.audience?.mode === "install" ? { segment: c.audience.segment || "" } : {}) },
  purpose: c.purpose || "",
  subject: c.subject || "", preheader: c.preheader || "", heading: c.heading || "", body: c.body || "",
  button: { label: c.button?.label || "", url: c.button?.url || "" }, imageUrl: c.imageUrl || "", replyTo: c.replyTo || "",
  scheduleAt: c.scheduleAt || null, scheduleAtKarachi: karachi(c.scheduleAt),
  createdBy: c.createdBy, updatedBy: c.updatedBy || null, createdAt: c.createdAt, updatedAt: c.updatedAt,
  startedAt: c.startedAt || null, preparedAt: c.preparedAt || null, finishedAt: c.finishedAt || null, pausedAt: c.pausedAt || null, cancelledAt: c.cancelledAt || null,
  waitUntil: c.waitUntil || null, waitReason: c.waitReason || "", waitLabel: c.waitUntil && +new Date(c.waitUntil) > Date.now() ? STATUS_LABEL[c.waitReason] || "" : "",
  lastError: c.lastError || "",
  noticeReason: c.notice?.reason || "", consentConfirmed: !!c.consent?.confirmed,
  counts: { recipients: c.counts?.recipients || 0, sent: c.counts?.sent || 0, failed: c.counts?.failed || 0, skipped: c.counts?.skipped || {} },
});
// a list row: without the pasted addresses and ids (they can be 2,000 long)
const listView = (c) => { const v = view(c); v.audience = { mode: v.audience.mode, size: v.audience.mode === "people" ? v.audience.userIds.length : v.audience.mode === "emails" ? v.audience.emails.length : null, ...(v.audience.segment ? { segment: v.audience.segment } : {}) }; return v; };

const nameOf = (raw) => {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) throw bad("Give the campaign a name (up to 80 characters).");
  return name;
};
const future = (raw, now = new Date()) => {
  const at = fromKarachi(raw);
  if (+at <= +now) throw bad("That time has already passed. Pick a time in the future (Karachi time).");
  if (+at > +now + 60 * 24 * 3600 * 1000) throw bad("Schedule it at most 60 days ahead.");
  return at;
};

async function input(body = {}, { partial = false } = {}) {
  const set = {};
  if (!partial || body.name !== undefined) set.name = nameOf(body.name);
  if (!partial || body.kind !== undefined) {
    const kind = body.kind ?? "news";
    if (!EmailCampaign.KINDS.includes(kind)) throw bad(`kind must be one of: ${EmailCampaign.KINDS.join(", ")}.`);
    set.kind = kind;
  }
  if (!partial || body.audience !== undefined) {
    const a = audience.cleanAudience(body.audience || {});
    if (a.filters.includeGroupIds?.length) {
      const n = await require("../models/VoucherGroup").countDocuments({ _id: { $in: a.filters.includeGroupIds } });
      if (n !== a.filters.includeGroupIds.length) throw bad("A group you picked doesn't exist any more.");
    }
    set.audience = a;
    // the app reminder's rules (max 3, 7 days apart, stop once installed) follow the install audience
    set.purpose = a.mode === "install" ? "app_install" : "";
    if (a.mode === "install") set.kind = "news";
  }
  const fields = ["subject", "preheader", "heading", "body", "button", "imageUrl"];
  if (!partial || fields.some((k) => body[k] !== undefined)) {
    const c = template.checkContent(body);
    for (const k of fields) if (!partial || body[k] !== undefined) set[k] = c[k];
  }
  // fix/email-campaign-safety: why an important notice is needed (checked again on send: at least 15 characters)
  if (!partial || body.noticeReason !== undefined) {
    const r = String(body.noticeReason ?? "").trim().replace(/\s+/g, " ");
    if (r.length > 500) throw bad("The reason is too long (at most 500 characters).");
    set["notice.reason"] = r;
  }
  // pasted addresses that aren't tdc accounts: "these people agreed to get e-mails from tdc"
  if (!partial || body.consentConfirmed !== undefined) set["consent.confirmed"] = body.consentConfirmed === true;
  if (!partial || body.replyTo !== undefined) {
    const r = String(body.replyTo ?? "").trim().toLowerCase();
    if (r && !audience.isEmail(r)) throw bad("The reply-to address isn't an e-mail address.");
    set.replyTo = r;
  }
  return set;
}
const load = async (req, res) => {
  if (!isId(req.params.id)) { notFound(res); return null; }
  const c = await EmailCampaign.findById(req.params.id).lean();
  if (!c) notFound(res);
  return c;
};
const move = async (c, from, set) => {
  const r = await EmailCampaign.updateOne({ _id: c._id, status: { $in: from } }, { $set: set });
  return r.modifiedCount ? EmailCampaign.findById(c._id).lean() : null;
};
const changed = async (res, c) => conflict(res, (await EmailCampaign.findById(c._id).select("status").lean())?.status, "This campaign changed meanwhile. Reload it.");

router.get("/status", async (req, res) => {
  try {
    const mailer = require("../utils/mailer");
    const day = new Date().toISOString().slice(0, 10);
    const d = await require("../models/MailDay").findById(day).lean();
    const num = (v, def) => { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : def; };
    const [queued, active] = await Promise.all([
      EmailCampaignSend.countDocuments({ status: "queued" }),
      EmailCampaign.countDocuments({ status: { $in: ["scheduled", "preparing", "sending", "paused"] } }),
    ]);
    res.set("Cache-Control", "no-store").json({
      provider: mailer.mailProvider(), // resend / brevo / smtp / none (never a key)
      fromSet: !!(process.env.EMAIL_FROM || process.env.EMAIL_USER),
      linksReady: !!process.env.JWT_SECRET,
      jobOn: require("../config/featureFlags").jobEnabled("emailCampaigns"),
      day, sentToday: d?.sent || 0, campaignToday: d?.campaign || 0,
      dailyLimit: num(process.env.MAIL_DAILY_LIMIT, 100), criticalReserve: num(process.env.MAIL_CRITICAL_RESERVE, 30),
      campaignLimit: audience.campaignLimit(), queued, active,
    });
  } catch (err) { fail(res, err); }
});

router.post("/audience/count", countLimit, async (req, res) => {
  try {
    const kind = req.body?.kind === "important" ? "important" : "news";
    res.set("Cache-Control", "no-store").json(await audience.count(req.body?.audience || {}, { kind }));
  } catch (err) { fail(res, err); }
});

router.get("/people", async (req, res) => {
  try {
    const role = req.query.role ? String(req.query.role) : null;
    res.set("Cache-Control", "no-store").json({ items: await audience.searchPeople(req.query.q, role) });
  } catch (err) { fail(res, err); }
});

router.get("/groups", async (req, res) => {
  try {
    const rows = await require("../models/VoucherGroup").find({}).select("_id name kind audience emails").sort({ createdAt: -1 }).limit(200).lean();
    res.set("Cache-Control", "no-store").json({ items: rows.map((g) => ({ _id: g._id, name: g.name, kind: g.kind, size: g.kind === "manual" ? (g.audience?.students || []).length : g.kind === "upload" ? (g.emails || []).length : null })) });
  } catch (err) { fail(res, err); }
});

// feat/app-install-reach: the "get the app" reminder
const INSTALL_REASON_MIN = 10;
router.get("/install/summary", countLimit, async (req, res) => {
  try {
    res.set("Cache-Control", "no-store").json(await require("../services/email/install").summary());
  } catch (err) { fail(res, err); }
});
router.post("/install/campaign", async (req, res) => {
  try {
    const install = require("../services/email/install");
    const segment = String(req.body?.segment ?? "");
    const p = install.preset(segment);
    const reason = String(req.body?.reason ?? "").trim().replace(/\s+/g, " ");
    if (reason.length < INSTALL_REASON_MIN) throw bad(`Say why this reminder goes out now (at least ${INSTALL_REASON_MIN} characters).`);
    if (reason.length > 500) throw bad("The reason is too long (at most 500 characters).");
    const day = new Date().toISOString().slice(0, 10);
    const set = await input({ name: `${p.name} ${day}`, kind: "news", audience: { mode: "install", segment }, subject: p.subject, preheader: p.preheader, heading: p.heading, body: p.body, noticeReason: reason });
    const doc = await EmailCampaign.create({ ...nest(stamp(set, req)), status: "draft", createdBy: req.userId });
    await event("created", doc, req.userId, { purpose: "app_install", segment });
    await require("../services/adminActionLog").recordSafe({ admin: req.userId, action: "email.install.create", targetType: "EmailCampaign", targetId: String(doc._id),
      after: { segment }, reason, requestId: req.id || "" });
    res.status(201).json(view(doc.toObject()));
  } catch (err) { fail(res, err); }
});

// feat/not-on-app: the push campaigns page's "not on app" tab (services/push/notOnApp.js). E-mails masked, no export.
const notOnAppSendLimit = limiter(5, "Too many reminder sends. Try again in a minute.");
const notOnAppFilters = (b = {}) => ({ reason: b.reason, city: b.city, university: b.university, seen: b.seen, reminders: b.reminders, emailable: b.emailable });
router.get("/not-on-app", countLimit, async (req, res) => {
  try {
    const q = req.query || {};
    res.set("Cache-Control", "no-store").json(await require("../services/push/notOnApp").list(notOnAppFilters(q), { page: Number.parseInt(String(q.page ?? "1"), 10) || 1, limit: Number.parseInt(String(q.limit ?? "50"), 10) || 50 }));
  } catch (err) { fail(res, err); }
});
const notOnAppPick = (b = {}) => ({ ids: Array.isArray(b.ids) ? b.ids.slice(0, 5001) : [], all: b.all === true });
router.post("/not-on-app/plan", countLimit, async (req, res) => {
  try {
    const plan = await require("../services/push/notOnApp").select(notOnAppFilters(req.body?.filters || {}), notOnAppPick(req.body));
    res.set("Cache-Control", "no-store").json({ ...plan, groups: plan.groups.map(({ ids, ...g }) => g), dailyLimit: audience.campaignLimit() });
  } catch (err) { fail(res, err); }
});
router.post("/not-on-app/send", notOnAppSendLimit, async (req, res) => {
  try {
    const reason = String(req.body?.reason ?? "").trim().replace(/\s+/g, " ");
    if (reason.length < INSTALL_REASON_MIN) throw bad(`Say why these reminders go out now (at least ${INSTALL_REASON_MIN} characters).`);
    if (reason.length > 500) throw bad("The reason is too long (at most 500 characters).");
    const plan = await require("../services/push/notOnApp").select(notOnAppFilters(req.body?.filters || {}), notOnAppPick(req.body));
    if (!plan.sendable) throw bad("None of these students can get a reminder now (unverified, unsubscribed, bounced, had 3 already or one in the last 7 days).");
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const made = [];
    for (const g of plan.groups) {
      for (let i = 0; i < g.ids.length; i += audience.MAX_LIST) {
        const chunk = g.ids.slice(i, i + audience.MAX_LIST);
        const p = g.preset;
        const set = await input({ name: `${p.name} (not on app) ${day}`, kind: "news", audience: { mode: "install", segment: g.copy, userIds: chunk }, subject: p.subject, preheader: p.preheader, heading: p.heading, body: p.body, noticeReason: reason });
        template.checkContent(set, { forSend: true });
        const doc = await EmailCampaign.create({ ...nest(stamp(set, req)), status: "preparing", startedAt: now, createdBy: req.userId });
        await event("started", doc, req.userId, { purpose: "app_install", segment: g.copy, source: "not_on_app", picked: chunk.length });
        made.push(doc.toObject());
      }
    }
    await require("../services/adminActionLog").recordSafe({ admin: req.userId, action: "email.notonapp.create", targetType: "EmailCampaign", targetId: String(made[0]._id),
      after: { campaigns: made.map((c) => String(c._id)), byCopy: Object.fromEntries(plan.groups.map((g) => [g.copy, g.count])), skipped: plan.skipped, all: req.body?.all === true }, reason, requestId: req.id || "" });
    res.status(201).json({ campaigns: made.map(listView), sendable: plan.sendable, skipped: plan.skipped, picked: plan.picked, dailyLimit: audience.campaignLimit() });
  } catch (err) { fail(res, err); }
});
router.get("/not-on-app/results", countLimit, async (req, res) => {
  try {
    const campaigns = await EmailCampaign.find({ purpose: "app_install" }).sort({ createdAt: -1 }).limit(30).lean();
    const ids = campaigns.map((c) => c._id);
    const [opened, converted] = ids.length ? await Promise.all([
      EmailCampaignSend.aggregate([{ $match: { campaign: { $in: ids }, openedAt: { $gt: new Date(0) } } }, { $group: { _id: "$campaign", n: { $sum: 1 } } }]),
      require("../models/InstallReminderConversion").aggregate([{ $match: { campaign: { $in: ids } } }, { $group: { _id: "$campaign", n: { $sum: 1 } } }]),
    ]) : [[], []];
    const by = (list) => new Map(list.map((r) => [String(r._id), r.n]));
    const o = by(opened); const cv = by(converted);
    const items = campaigns.map((c) => {
      const v = listView(c);
      return { _id: v._id, name: v.name, status: v.status, segment: v.audience.segment || "", size: (c.audience?.userIds || []).length || null,
        recipients: v.counts.recipients, sent: v.counts.sent, failed: v.counts.failed, skipped: v.counts.skipped,
        opened: o.get(String(c._id)) || 0, installed: cv.get(String(c._id)) || 0,
        startedAt: v.startedAt, finishedAt: v.finishedAt, createdAt: v.createdAt, waitLabel: v.waitLabel, lastError: v.lastError };
    });
    const sum = (k) => items.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    res.set("Cache-Control", "no-store").json({ totals: { campaigns: items.length, sent: sum("sent"), opened: sum("opened"), installed: sum("installed") }, items });
  } catch (err) { fail(res, err); }
});

router.get("/campaigns", async (req, res) => {
  try {
    const rows = await EmailCampaign.find({}).sort({ createdAt: -1 }).limit(100).lean();
    res.set("Cache-Control", "no-store").json({ items: rows.map(listView), campaignLimit: audience.campaignLimit() });
  } catch (err) { fail(res, err); }
});

// fix/email-campaign-safety: an "important account notice" reaches people who unsubscribed: only an admin with
// email.notice (super admins, or a member given it) makes, changes or sends one
const NOTICE_CONFIRM = "send to unsubscribed";
const NOTICE_MIN = 15;
async function noticeAllowed(req, res) {
  const user = await User.findById(String(req.userId)).select("role adminAccess").lean();
  if (require("../services/adminAccess").has(user, "email.notice")) return true;
  res.status(403).json({ error: "ADMIN_PERMISSION_REQUIRED", permission: "email.notice", message: "only a super admin (or an admin given \"important notices\") can send an important account notice." });
  return false;
}
// the flat "notice.reason" / "consent.confirmed" keys of input() as the nested fields a new document takes
const nest = (set) => {
  const out = { ...set };
  for (const k of Object.keys(out)) if (k.includes(".")) { const [a, b] = k.split("."); out[a] = { ...(out[a] || {}), [b]: out[k] }; delete out[k]; }
  return out;
};
const stamp = (set, req) => {
  const now = new Date();
  if (set["notice.reason"]) Object.assign(set, { "notice.by": req.userId, "notice.at": now });
  if (set["consent.confirmed"]) Object.assign(set, { "consent.by": req.userId, "consent.at": now });
  return set;
};

router.post("/campaigns", async (req, res) => {
  try {
    const set = stamp(await input(req.body || {}), req);
    if (set.audience?.mode === "install") throw bad("Make an app reminder from the \"get the app\" card (it needs a reason).");
    if (set.kind === "important" && !(await noticeAllowed(req, res))) return;
    const doc = await EmailCampaign.create({ ...nest(set), status: "draft", createdBy: req.userId });
    await event("created", doc, req.userId);
    res.status(201).json(view(doc.toObject()));
  } catch (err) { fail(res, err); }
});

// before /campaigns/:id: the editor's live preview, from the fields as typed (nothing saved)
router.post("/campaigns/preview", async (req, res) => {
  try {
    const b = req.body || {};
    let problem = null;
    let content;
    try { content = template.checkContent(b, { forSend: true }); } catch (e) { problem = e.message; content = { subject: String(b.subject || ""), preheader: String(b.preheader || ""), heading: String(b.heading || ""), body: String(b.body || ""), button: { label: "", url: "" }, imageUrl: "" }; }
    const p = template.preview({ ...content, kind: b.kind === "important" ? "important" : "news" });
    res.json({ subject: p.subject, preheader: p.preheader, html: p.html, text: p.text, sample: p.sample, problem });
  } catch (err) { fail(res, err); }
});

router.get("/campaigns/:id", async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    const v = view(c);
    if (v.audience.mode === "people") v.people = await audience.describePeople(v.audience.userIds);
    res.set("Cache-Control", "no-store").json(v);
  } catch (err) { fail(res, err); }
});

router.put("/campaigns/:id", async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    if (!EDITABLE.includes(c.status)) return conflict(res, c.status, "This campaign can't be changed any more.");
    const set = { ...stamp(await input(req.body || {}, { partial: true }), req), updatedBy: req.userId, status: "draft", scheduleAt: null };
    if ((set.purpose ?? c.purpose) === "app_install" && (set.kind || c.kind) !== "news") throw bad("The app reminder is a news e-mail (unsubscribed people are skipped).");
    if (c.purpose === "app_install" && set.audience && set.audience.mode !== "install") throw bad("The app reminder's audience can't be changed. Make a new one from the \"get the app\" card.");
    if (c.purpose !== "app_install" && set.audience?.mode === "install") throw bad("Make an app reminder from the \"get the app\" card.");
    if ((set.kind || c.kind) === "important" && !(await noticeAllowed(req, res))) return;
    const after = await move(c, EDITABLE, set);
    if (!after) return changed(res, c);
    await event("updated", after, req.userId, { from: c.status });
    res.json(view(after));
  } catch (err) { fail(res, err); }
});

router.delete("/campaigns/:id", async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    if (c.status !== "draft") return conflict(res, c.status, "Only a draft can be deleted. Cancel it instead.");
    const r = await EmailCampaign.deleteOne({ _id: c._id, status: "draft" });
    if (!r.deletedCount) return changed(res, c);
    await event("deleted", c, req.userId);
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

// to the requesting admin's own address only (never anyone else), whatever the audience; counts as a normal e-mail
router.post("/campaigns/:id/test", testLimit, async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    template.checkContent(c, { forSend: true });
    const me = await User.findById(req.userId).select("name email universityName city").lean();
    if (!me?.email || !audience.isEmail(String(me.email).toLowerCase())) throw bad("Your account has no e-mail address to send the test to.");
    const unsub = require("../services/email/unsubscribe");
    const link = unsub.url(me.email);
    const msg = template.render(c, me, { unsubscribeUrl: link, manageUrl: link });
    try {
      await require("../utils/mailer").sendMail({ to: me.email, subject: `[test] ${msg.subject}`.slice(0, 200), html: msg.html, text: msg.text, kind: "campaign_test", ...(c.replyTo ? { replyTo: c.replyTo } : {}) });
    } catch (e) {
      await event("tested", c, req.userId, { sent: false });
      const why = e?.code === "EMAIL_DEFERRED" ? "Today's e-mails are used up (the rest are kept for sign-up codes). Try tomorrow."
        : e?.code === "EMAIL_QUOTA" ? "The e-mail provider's quota is used up. Try again in an hour."
        : !e?.code ? "E-mail isn't set up on the server (no provider or sender address)." : "The e-mail provider refused it. Try again.";
      return res.status(409).json({ sent: false, error: e?.code || "EMAIL_NOT_SET_UP", message: why });
    }
    await event("tested", c, req.userId, { sent: true });
    res.json({ sent: true, to: me.email });
  } catch (err) { fail(res, err); }
});

router.post("/campaigns/:id/send", async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    if (c.status !== "draft") return conflict(res, c.status, "Only a draft can be sent.");
    template.checkContent(c, { forSend: true });
    const important = c.kind === "important";
    if (important) {
      if (!(await noticeAllowed(req, res))) return;
      if (String(c.notice?.reason || "").trim().length < NOTICE_MIN) throw bad(`Say why this important notice is needed (at least ${NOTICE_MIN} characters), then save.`);
      if (String(req.body?.confirm || "").trim().toLowerCase() !== NOTICE_CONFIRM) throw bad(`Type "${NOTICE_CONFIRM}" to send an important notice.`);
    }
    const n = await audience.count(c.audience || {}, { kind: c.kind });
    if (!n.sendable) throw bad("Nobody in this audience can get this e-mail (no address, or everyone unsubscribed).");
    if (!important && n.nonAccounts > 0 && !c.consent?.confirmed) {
      throw bad(`${n.nonAccounts} of these addresses ${n.nonAccounts === 1 ? "isn't a tdc account" : "aren't tdc accounts"}. News and offers can only go to them if they agreed to get e-mails from tdc: tick that box and save, or remove them.`);
    }
    const raw = req.body?.scheduleAt;
    const now = new Date();
    const at = raw == null || raw === "" ? null : future(raw, now);
    const base = { counts: { recipients: 0, sent: 0, failed: 0, skipped: {} }, prepareCursor: null, lastError: "", waitUntil: null, waitReason: "", lockedUntil: null };
    const after = at
      ? await move(c, ["draft"], { ...base, status: "scheduled", scheduleAt: at })
      : await move(c, ["draft"], { ...base, status: "preparing", startedAt: now, scheduleAt: null });
    if (!after) return changed(res, c);
    await event(at ? "scheduled" : "started", after, req.userId, { sendable: n.sendable, ...(at ? { scheduleAt: at } : {}) });
    // who sent an important notice to people who unsubscribed, to how many, and why (the admin's own words)
    if (important) {
      await require("../services/adminActionLog").recordSafe({ admin: req.userId, action: "email.notice.send", targetType: "EmailCampaign", targetId: String(c._id),
        after: { sendable: n.sendable, unsubscribedIncluded: true, scheduled: !!at }, reason: c.notice.reason, requestId: req.id || "" });
    }
    res.json({ ...view(after), count: n });
  } catch (err) { fail(res, err); }
});

for (const [action, from, set, msg, ev] of [
  ["pause", ["preparing", "sending"], () => ({ status: "paused", pausedAt: new Date() }), "Only a campaign that is sending can be paused.", "paused"],
  // back to preparing when the list wasn't complete yet (the job goes on from its cursor)
  ["resume", ["paused"], (req, c) => ({ status: c.preparedAt ? "sending" : "preparing", pausedAt: null, waitUntil: null, waitReason: "" }), "Only a paused campaign can go on.", "resumed"],
  ["cancel", CANCELLABLE, (req) => ({ status: "cancelled", cancelledAt: new Date(), cancelledBy: req.userId, lockedUntil: null }), "This campaign has already finished.", "cancelled"],
]) {
  router.post(`/campaigns/:id/${action}`, async (req, res) => {
    try {
      const c = await load(req, res); if (!c) return;
      if (!from.includes(c.status)) return conflict(res, c.status, msg);
      const after = await move(c, from, set(req, c));
      if (!after) return changed(res, c);
      await event(ev, after, req.userId, { from: c.status });
      res.json(view(after));
    } catch (err) { fail(res, err); }
  });
}

router.get("/campaigns/:id/results", async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    const queued = await EmailCampaignSend.countDocuments({ campaign: c._id, status: "queued" });
    const counts = view(c).counts;
    const skipped = Object.values(counts.skipped || {}).reduce((a, b) => a + (Number(b) || 0), 0);
    const limit = audience.campaignLimit();
    res.set("Cache-Control", "no-store").json({
      status: c.status, kind: c.kind, ...counts, skippedTotal: skipped, queued,
      done: counts.recipients ? Math.round(((counts.sent + counts.failed) / counts.recipients) * 100) : 0,
      daysLeft: limit > 0 ? Math.ceil(queued / limit) : null, waitUntil: c.waitUntil || null, waitLabel: view(c).waitLabel,
      startedAt: c.startedAt || null, finishedAt: c.finishedAt || null,
    });
  } catch (err) { fail(res, err); }
});

// feat/email-campaigns-redesign: who is on the list, a page at a time (the results page's table). Read only.
const RECIPIENT_STATUS = ["queued", "sent", "failed", "skipped"];
const RECIPIENTS_MAX = 50;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const int = (v, dflt) => { const n = Number.parseInt(String(Array.isArray(v) ? v[0] : v ?? ""), 10); return Number.isFinite(n) ? n : dflt; };
router.get("/campaigns/:id/recipients", async (req, res) => {
  try {
    const c = await load(req, res); if (!c) return;
    const limit = Math.min(RECIPIENTS_MAX, Math.max(1, int(req.query.limit, RECIPIENTS_MAX)));
    const page = Math.min(100000, Math.max(1, int(req.query.page, 1)));
    const status = String(req.query.status ?? "").trim();
    if (status && !RECIPIENT_STATUS.includes(status)) throw bad("Unknown status: use queued, sent, failed or skipped.");
    const q = String(req.query.q ?? "").trim().toLowerCase().slice(0, 100);
    const filter = { campaign: c._id };
    if (status) filter.status = status;
    if (q) filter.email = { $regex: escRe(q) };
    const total = await EmailCampaignSend.countDocuments(filter);
    const rows = await EmailCampaignSend.find(filter).sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).select("email status reason sentAt createdAt").lean();
    res.set("Cache-Control", "no-store").json({
      items: rows.map((s) => ({ email: s.email, status: s.status, reason: s.status === "skipped" ? s.reason || "" : "", at: s.sentAt || s.createdAt || null })),
      page, limit, total, pages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) { fail(res, err); }
});

// Phase A: the permission each admin route needs (middleware/adminAccess.js)
require("../middleware/adminAccess").applyPermissions(router, {
  "GET /status": "email.send",
  "POST /audience/count": "email.send",
  "GET /people": "email.send",
  "GET /groups": "email.send",
  "GET /campaigns": "email.send",
  "GET /install/summary": "email.send",
  "POST /install/campaign": "email.send",
  "GET /not-on-app": "email.send",
  "POST /not-on-app/plan": "email.send",
  "POST /not-on-app/send": "email.send",
  "GET /not-on-app/results": "email.send",
  "POST /campaigns": "email.send",
  "POST /campaigns/preview": "email.send",
  "GET /campaigns/:id": "email.send",
  "PUT /campaigns/:id": "email.send",
  "DELETE /campaigns/:id": "email.send",
  "POST /campaigns/:id/test": "email.send",
  "POST /campaigns/:id/send": "email.send",
  "POST /campaigns/:id/pause": "email.send",
  "POST /campaigns/:id/resume": "email.send",
  "POST /campaigns/:id/cancel": "email.send",
  "GET /campaigns/:id/results": "email.send",
  "GET /campaigns/:id/recipients": "email.send",
}, "adminEmail.routes.js");

module.exports = router;
