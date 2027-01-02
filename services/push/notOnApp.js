// services/push/notOnApp.js — feat/not-on-app: the push campaigns page's "not on app" tab. Students with an e-mail, an
// active account and no valid Expo push token, one row each, with WHY (the same rules as the admin test push's
// diagnosis: services/push/userDiagnosis.js verdictOf) and whether a reminder e-mail can go to them now.
//   list(filters, { page, limit, now })  → { total, counts (per reason, every filter but reason), page, pages, limit, items }
//   select(filters, { ids, all, now })   → the plan (filters apply to all only) for "send e-mail": per copy the ids that can get it now, and what
//                                          was skipped and why (services/email/install.js makes the campaigns)
// A row: id, name, the e-mail MASKED (ma***@gmail.com), university, city, reason (+ label), the copy it gets, last seen,
// the last app version + platform (an app open in the last 180 days), reminders sent, the last one's date, e-mail status (ok / unsubscribed / bounced /
// complained / unverified), canEmail + why not. Never the full address, never a token; no export.
const mongoose = require("mongoose");
const install = require("../email/install");
const { verdictOf } = require("./userDiagnosis");

const model = (name) => mongoose.models[name] || require(`../../models/${name}`);
const DAY = 24 * 3600 * 1000;
const PAGE_MAX = 50;

// reason → its words and the copy of the reminder (null: no e-mail)
const REASONS = Object.freeze({
  logged_out: { label: "logged out", copy: "logged_out" },
  other_account: { label: "other account", copy: "logged_out" },
  uninstalled: { label: "uninstalled (device gone)", copy: "come_back" },
  removed_unrecorded: { label: "removed, no record", copy: "come_back" },
  permission_denied: { label: "permission denied", copy: "get_app" },
  never_installed: { label: "never installed", copy: "get_app" },
  token_fetch_failed: { label: "token fetch failed", copy: "get_app" },
  signup_not_finished: { label: "sign-up not finished", copy: null },
});
const FROM_VERDICT = {
  fetch_failed: "token_fetch_failed", permission_denied: "permission_denied", removed_device_gone: "uninstalled",
  removed_logout: "logged_out", removed_other_account: "other_account", had_one_no_record: "removed_unrecorded", never_saved: "never_installed",
};
const SEEN = ["d7", "d30", "d90", "older", "never"];
const EMAIL_STATUS = ["ok", "unsubscribed", "bounced", "complained", "unverified"];

/** ma***@gmail.com: the first two letters of the name part (one when it is short), the domain */
function maskEmail(email) {
  const e = String(email || "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return "";
  const local = e.slice(0, at);
  return `${local.slice(0, local.length > 3 ? 2 : 1)}***@${e.slice(at + 1)}`;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const str = (v, max = 80) => String(Array.isArray(v) ? v[0] : v ?? "").trim().slice(0, max);
const bad = (m) => Object.assign(new TypeError(m), { status: 400 });

/** the filters from a query string / body; unknown values → 400 */
function cleanFilters(raw = {}) {
  const f = {};
  const reasons = (Array.isArray(raw.reason) ? raw.reason : str(raw.reason, 400).split(",")).map((x) => String(x).trim()).filter(Boolean);
  for (const r of reasons) if (!REASONS[r]) throw bad(`unknown reason: ${r.slice(0, 40)}`);
  if (reasons.length) f.reason = [...new Set(reasons)];
  if (str(raw.city)) f.city = str(raw.city);
  if (str(raw.university)) f.university = str(raw.university);
  if (str(raw.seen)) { if (!SEEN.includes(str(raw.seen))) throw bad(`seen must be one of: ${SEEN.join(", ")}`); f.seen = str(raw.seen); }
  if (str(raw.reminders) !== "") {
    const n = Number(str(raw.reminders));
    if (!Number.isInteger(n) || n < 0 || n > install.MAX_REMINDERS) throw bad(`reminders must be 0 to ${install.MAX_REMINDERS}`);
    f.reminders = n;
  }
  if (["1", "true", "yes"].includes(str(raw.emailable).toLowerCase()) || raw.emailable === true) f.emailable = true;
  return f;
}

const seenBucket = (d, now) => {
  if (!d) return "never";
  const age = +now - +new Date(d);
  return age <= 7 * DAY ? "d7" : age <= 30 * DAY ? "d30" : age <= 90 * DAY ? "d90" : "older";
};

/** every student without the app, as rows (unfiltered); one pass over the related collections */
async function rowsOf({ now = new Date() } = {}) {
  const User = model("User");
  const users = await User.find({ $and: install.base() }).select("_id name email emailVerified universityName city").lean();
  if (!users.length) return [];
  const ids = users.map((u) => u._id);
  const campaigns = await model("EmailCampaign").find({ purpose: install.PURPOSE }).select("_id").lean();
  const [profiles, removals, problems, pushed, opens, sends, suppressions] = await Promise.all([
    model("EngagementProfile").find({ user: { $in: ids } }).select("user stats.lastActiveAt osPushPermission pushPermissionAskedAt").lean(),
    model("PushTokenRemoval").find({ user: { $in: ids } }).select("user reason platform at").sort({ at: -1 }).lean(),
    model("PushTokenProblem").find({ user: { $in: ids } }).select("user errorType platform at").sort({ at: -1 }).lean(),
    model("PushLog").distinct("user", { user: { $in: ids }, status: "sent" }),
    model("EngagementEvent").find({ user: { $in: ids }, name: "app_open", "meta.appVersion": { $exists: true }, createdAt: { $gte: new Date(+now - 180 * DAY) } }).select("user meta createdAt").sort({ createdAt: -1 }).lean(),
    campaigns.length ? model("EmailCampaignSend").find({ campaign: { $in: campaigns.map((c) => c._id) }, user: { $in: ids }, status: { $in: ["sent", "queued", "sending"] } }).select("user status sentAt createdAt").lean() : [],
    model("EmailSuppression").find({ _id: { $in: users.map((u) => String(u.email || "").trim().toLowerCase()) } }).select("_id source").lean(),
  ]);
  const first = (list) => { const m = new Map(); for (const r of list) if (!m.has(String(r.user))) m.set(String(r.user), r); return m; };
  const prof = new Map(profiles.map((p) => [String(p.user), p]));
  const lastRemoval = first(removals); const lastProblem = first(problems); const lastOpen = first(opens);
  const pushedSet = new Set(pushed.map(String));
  const sup = new Map(suppressions.map((s) => [s._id, s.source]));
  const rem = new Map();
  for (const s of sends) {
    const k = String(s.user);
    const st = rem.get(k) || { sent: 0, last: null, pending: false };
    if (s.status === "sent") { st.sent += 1; const at = s.sentAt || s.createdAt; if (at && (!st.last || +new Date(at) > +st.last)) st.last = new Date(at); } else st.pending = true;
    rem.set(k, st);
  }
  return users.map((u) => {
    const k = String(u._id); const p = prof.get(k); const r = lastRemoval.get(k); const pr = lastProblem.get(k); const o = lastOpen.get(k);
    let reason;
    if (u.emailVerified === false) reason = "signup_not_finished";
    else {
      const v = verdictOf({
        tokens: { count: 0 }, removed: { last: r || null }, fetchFailed: { last: pr || null },
        permission: { status: p?.osPushPermission || "none", reportedAt: p?.pushPermissionAskedAt || null }, pushesSent: pushedSet.has(k) ? 1 : 0,
      });
      reason = FROM_VERDICT[v.code] || "never_installed";
    }
    const email = String(u.email || "").trim().toLowerCase();
    const s = sup.get(email);
    const emailStatus = u.emailVerified === false ? "unverified" : s === "complaint" ? "complained" : s === "bounce" ? "bounced" : s ? "unsubscribed" : "ok";
    const st = rem.get(k) || { sent: 0, last: null, pending: false };
    const copy = REASONS[reason].copy;
    const whyNot = emailStatus !== "ok" ? emailStatus
      : st.sent >= install.MAX_REMINDERS ? "had_3"
      : st.pending || (st.last && +now - +st.last < install.GAP_DAYS * DAY) ? "too_recent"
      : !copy ? "no_copy" : null;
    return {
      id: k, name: u.name || "", email: maskEmail(email), university: u.universityName || "", city: u.city || "",
      reason, reasonLabel: REASONS[reason].label, copy,
      lastSeenAt: p?.stats?.lastActiveAt || null,
      app: o?.meta?.appVersion ? { version: String(o.meta.appVersion).slice(0, 20), platform: ["android", "ios"].includes(o.meta.platform) ? o.meta.platform : "unknown" } : null,
      reminders: st.sent, lastReminderAt: st.last, pending: st.pending,
      nextReminderAt: st.last && st.sent < install.MAX_REMINDERS ? new Date(+st.last + install.GAP_DAYS * DAY) : null,
      emailStatus, canEmail: !whyNot, whyNot,
    };
  });
}

function matches(row, f, now, { skipReason = false } = {}) {
  if (!skipReason && f.reason && !f.reason.includes(row.reason)) return false;
  if (f.city && row.city.toLowerCase() !== f.city.toLowerCase()) return false;
  if (f.university && !new RegExp(esc(f.university), "i").test(row.university)) return false;
  if (f.seen && seenBucket(row.lastSeenAt, now) !== f.seen) return false;
  if (f.reminders != null && row.reminders !== f.reminders) return false;
  if (f.emailable && !row.canEmail) return false;
  return true;
}

const byLastSeen = (a, b) => (+new Date(b.lastSeenAt || 0) - +new Date(a.lastSeenAt || 0)) || (a.id < b.id ? -1 : 1);

async function list(raw = {}, { page = 1, limit = PAGE_MAX, now = new Date() } = {}) {
  const f = cleanFilters(raw);
  const all = await rowsOf({ now });
  const counts = Object.fromEntries(Object.keys(REASONS).map((k) => [k, 0]));
  let canEmail = 0;
  const rows = [];
  for (const r of all) {
    if (!matches(r, f, now, { skipReason: true })) continue;
    counts[r.reason] += 1;
    if (!f.reason || f.reason.includes(r.reason)) { rows.push(r); if (r.canEmail) canEmail += 1; }
  }
  rows.sort(byLastSeen);
  const lim = Math.min(PAGE_MAX, Math.max(1, Number(limit) || PAGE_MAX));
  const pages = Math.max(1, Math.ceil(rows.length / lim));
  const pg = Math.min(pages, Math.max(1, Number(page) || 1));
  return {
    total: rows.length, canEmail, counts, all: all.length, filters: f, page: pg, pages, limit: lim,
    reasons: Object.entries(REASONS).map(([id, r]) => ({ id, label: r.label, copy: r.copy })),
    rules: { maxReminders: install.MAX_REMINDERS, gapDays: install.GAP_DAYS, dailyLimit: require("../email/audience").campaignLimit() },
    items: rows.slice((pg - 1) * lim, pg * lim).map(({ pending, ...r }) => r),
  };
}

/** the plan for "send e-mail": the picked rows (ids, or every row the filters match with all) by copy */
async function select(raw = {}, { ids = [], all = false, now = new Date() } = {}) {
  const f = cleanFilters(raw);
  const want = all ? null : new Set((Array.isArray(ids) ? ids : []).map(String).filter((x) => /^[a-f0-9]{24}$/i.test(x)));
  if (!all && !want.size) throw bad("pick at least one student, or all that match the filters.");
  if (want && want.size > 5000) throw bad("too many picked (at most 5,000): use select all with filters instead.");
  // picked rows are taken as picked (still only students without the app); "all" takes every row the filters match
  const rows = await rowsOf({ now });
  const picked = want ? rows.filter((r) => want.has(r.id)) : rows.filter((r) => matches(r, f, now));
  const skipped = {};
  const byCopy = {};
  for (const r of picked) {
    if (!r.canEmail) { skipped[r.whyNot] = (skipped[r.whyNot] || 0) + 1; continue; }
    (byCopy[r.copy] = byCopy[r.copy] || []).push(r.id);
  }
  const groups = install.COPIES.filter((c) => byCopy[c]?.length).map((c) => ({ copy: c, ids: byCopy[c], count: byCopy[c].length, preset: install.preset(c) }));
  return { picked: picked.length, notFound: want ? want.size - picked.length : 0, sendable: groups.reduce((a, g) => a + g.count, 0), skipped, groups };
}

module.exports = { list, select, rowsOf, cleanFilters, maskEmail, REASONS, SEEN, EMAIL_STATUS, PAGE_MAX };
