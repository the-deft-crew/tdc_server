// services/email/campaignJob.js — sends admin e-mail campaigns (feat/email-campaigns), every minute (server.js,
// JOB_EMAIL_CAMPAIGNS). Idle (one small read) when no campaign is scheduled, preparing or sending.
//   1. a scheduled campaign whose time has come starts (preparing)
//   2. it takes the lease (lockedUntil) on one campaign, oldest first, that isn't waiting (waitUntil)
//   3. preparing: writes the recipient list (models/EmailCampaignSend.js), up to PREPARE_PAGES pages of 1,000 people a
//      tick (filters mode, by user _id after prepareCursor); unsubscribed (news) and no-address people are counted as
//      skipped. When the list is complete: sending.
//   4. sending: up to PER_TICK e-mails, ~GAP_MS apart (the provider's per-second limit), within TIME_BUDGET_MS, never
//      more than today's campaign allowance (MAIL_CAMPAIGN_DAILY_LIMIT, default 50, UTC day, every server:
//      MailDay.campaign). Each goes through utils/mailer.sendMail as normal priority (so the codes' reserve is never
//      touched), kind "campaign", with List-Unsubscribe headers (news: one-click unsubscribe; RFC 8058).
//        allowance used up        → waits for the next UTC day (waitReason campaign_limit)
//        EMAIL_DEFERRED           → the codes' reserve is reached: next UTC day (shared_reserve)
//        EMAIL_QUOTA / no provider → an hour (provider_quota / provider_error); the e-mail stays queued
//        a refused address (4xx) → that row failed; anything else is tried 3 times
//      pause / cancel are read again every 10 e-mails. No queued rows left: sent.
// A restart sends only queued rows: nobody gets a campaign twice. Logs counts only, never an address.
// fix/api-hardening: each row is claimed atomically (queued → sending) right before it is sent, so two servers in a
// deploy overlap can't both send it even if both hold the campaign; a row still "sending" after the lease (a crash
// mid-send: it may have gone out) is marked failed "interrupted", never sent again.
const mongoose = require("mongoose");

const PER_TICK = 60;
const GAP_MS = 550;
const TIME_BUDGET_MS = 45 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const PREPARE_PAGE = 1000;
const PREPARE_PAGES = 5;
const MAX_TRIES = 3;
const HOUR = 60 * 60 * 1000;

const model = (name, file) => mongoose.models[name] || require(`../../models/${file}`);
const utcDay = (now) => now.toISOString().slice(0, 10);
const nextUtcDay = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
const event = (type, c) => require("../domainEvents").recordSafe(`email.campaign.${type}`, `${c._id}:${type}`, { actor: null, subject: { kind: "EmailCampaign", id: c._id } });

async function campaignSentToday(now) {
  const d = await model("MailDay", "MailDay").findById(utcDay(now)).select("campaign").lean();
  return d?.campaign || 0;
}

/** write up to PREPARE_PAGES pages of the list; → { done, added } */
async function prepare(c, now) {
  const Campaign = model("EmailCampaign", "EmailCampaign");
  const Send = model("EmailCampaignSend", "EmailCampaignSend");
  const audience = require("./audience");
  const a = audience.cleanAudience(c.audience || {});
  let after = c.prepareCursor || null;
  let added = 0;
  for (let i = 0; i < PREPARE_PAGES; i += 1) {
    const page = await audience.recipients(a, { kind: c.kind, after, limit: PREPARE_PAGE, now });
    let n = 0;
    if (page.rows.length) {
      // a restart in the middle of a page: the rows already written are left out
      const have = new Set(await Send.distinct("email", { campaign: c._id, email: { $in: page.rows.map((r) => r.email) } }));
      const docs = page.rows.filter((r) => !have.has(r.email)).map((r) => ({ campaign: c._id, email: r.email, user: r.user, firstName: r.firstName, university: r.university, city: r.city }));
      try {
        if (docs.length) { const r = await Send.insertMany(docs, { ordered: false }); n = Array.isArray(r) ? r.length : r?.insertedCount ?? docs.length; }
      } catch (e) {
        // two servers writing the same page at once: the unique index keeps one row
        if (e?.code !== 11000 && !e?.writeErrors && !e?.insertedDocs) throw e;
        n = (e.insertedDocs || []).length || (e.result?.insertedCount ?? e.insertedCount ?? 0);
      }
    }
    added += n;
    const inc = { "counts.recipients": n };
    for (const [k, v] of Object.entries(page.skipped || {})) if (v) inc[`counts.skipped.${k}`] = v;
    after = page.last || after;
    await Campaign.updateOne({ _id: c._id }, { $inc: inc, $set: { prepareCursor: after || null } });
    if (page.done) {
      await Campaign.updateOne({ _id: c._id, status: "preparing" }, { $set: { status: "sending", preparedAt: new Date() } });
      return { done: true, added };
    }
    const fresh = await Campaign.findById(c._id).select("status").lean();
    if (fresh?.status !== "preparing") return { done: false, added, stopped: fresh?.status || "gone" };
  }
  return { done: false, added };
}

function headersFor(c, unsubscribeUrl, replyTo) {
  const h = { "X-Entity-Ref-ID": String(c._id) };
  if (c.kind !== "important" && unsubscribeUrl) {
    h["List-Unsubscribe"] = `<${unsubscribeUrl}>`;
    h["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  return { headers: h, ...(replyTo ? { replyTo } : {}) };
}

/** one sending pass; → { sent, failed, waiting?, finished?, stopped? } */
async function sendSome(c, now, { send, sleep, clock }) {
  const Campaign = model("EmailCampaign", "EmailCampaign");
  const Send = model("EmailCampaignSend", "EmailCampaignSend");
  const template = require("./template");
  const unsub = require("./unsubscribe");
  const audience = require("./audience");
  const out = { sent: 0, failed: 0 };
  const wait = async (until, reason, lastError = "") => {
    await Campaign.updateOne({ _id: c._id }, { $set: { waitUntil: until, waitReason: reason, lastError } });
    out.waiting = { until: until.toISOString(), reason };
    return out;
  };

  const allowance = Math.min(PER_TICK, audience.campaignLimit() - (await campaignSentToday(now)));
  const queuedLeft = await Send.exists({ campaign: c._id, status: "queued" });
  if (!queuedLeft) {
    // claimed but never marked: another server is sending it now (wait), or one crashed mid-send (failed, not resent)
    const stale = await Send.updateMany({ campaign: c._id, status: "sending", claimedAt: { $lt: new Date(+now - LEASE_MS) } }, { $set: { status: "failed", reason: "interrupted" } });
    const stuck = stale?.modifiedCount || 0;
    if (stuck) await Campaign.updateOne({ _id: c._id }, { $inc: { "counts.failed": stuck } });
    if (await Send.exists({ campaign: c._id, status: "sending" })) return out;
    const r = await Campaign.updateOne({ _id: c._id, status: "sending" }, { $set: { status: "sent", finishedAt: new Date(), waitUntil: null, waitReason: "" } });
    if (r.modifiedCount) await event("sent", c);
    out.finished = true;
    return out;
  }
  if (allowance <= 0) return wait(nextUtcDay(now), "campaign_limit");

  const rows = await Send.find({ campaign: c._id, status: "queued" }).sort({ _id: 1 }).limit(allowance).lean();
  // a claimed row goes back to the queue when nothing was sent (quota, reserve, no provider, a retry)
  const release = (row, extra = {}) => Send.updateOne({ _id: row._id, status: "sending" }, { $set: { status: "queued", claimedAt: null }, ...extra });
  // unsubscribed after the list was made (news), bounced / complained (any kind), or, for the app reminder, the app
  // is on the phone now: skipped, never sent (feat/app-install-reach)
  const sup = await audience.suppressedOf(rows.map((r) => r.email));
  const installed = c.purpose === "app_install" ? await require("./install").withApp(rows.map((r) => r.user)) : new Set();
  const skipOf = (row) => sup.hard.has(row.email) ? "bounced" : c.kind !== "important" && sup.unsub.has(row.email) ? "unsubscribed" : row.user && installed.has(String(row.user)) ? "installed" : null;
  const started = clock();
  let streak = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (i && i % 10 === 0) {
      const fresh = await Campaign.findById(c._id).select("status").lean();
      if (fresh?.status !== "sending") { out.stopped = fresh?.status || "gone"; return out; }
    }
    if (clock() - started > TIME_BUDGET_MS) break;
    const skip = skipOf(row);
    if (skip) {
      await Send.updateOne({ _id: row._id, status: "queued" }, { $set: { status: "skipped", reason: skip } });
      await Campaign.updateOne({ _id: c._id }, { $inc: { [`counts.skipped.${skip}`]: 1 } });
      continue;
    }
    // the claim: only one server sends this row
    const claim = await Send.updateOne({ _id: row._id, status: "queued" }, { $set: { status: "sending", claimedAt: new Date() } });
    if (!claim.modifiedCount) continue;
    const person = { name: row.firstName, universityName: row.university, city: row.city };
    const unsubscribeUrl = unsub.url(row.email);
    const msg = template.render(c, person, { unsubscribeUrl, manageUrl: unsubscribeUrl });
    try {
      if (i) await sleep(GAP_MS);
      const r = await send({ to: row.email, subject: msg.subject, html: msg.html, text: msg.text, kind: "campaign", ...headersFor(c, unsubscribeUrl, c.replyTo) });
      await Send.updateOne({ _id: row._id, status: "sending" }, { $set: { status: "sent", sentAt: new Date(), claimedAt: null, providerId: String(r?.id || "").slice(0, 120) }, $inc: { tries: 1 } });
      await Campaign.updateOne({ _id: c._id }, { $inc: { "counts.sent": 1 } });
      out.sent += 1;
      streak = 0;
    } catch (e) {
      if (e?.code === "EMAIL_DEFERRED") { await release(row); return wait(nextUtcDay(now), "shared_reserve"); }
      if (e?.code === "EMAIL_QUOTA") { await release(row); return wait(new Date(+now + HOUR), "provider_quota"); }
      if (!e?.code) await release(row);
      if (!e?.code) return wait(new Date(+now + HOUR), "provider_error", String(e?.message || "").slice(0, 200)); // no provider / EMAIL_FROM
      const refused = e.status >= 400 && e.status < 500 && e.status !== 429;
      const tries = (row.tries || 0) + 1;
      if (refused || tries >= MAX_TRIES) {
        await Send.updateOne({ _id: row._id, status: "sending" }, { $set: { status: "failed", claimedAt: null, reason: refused ? "refused" : "send_failed" }, $inc: { tries: 1 } });
        await Campaign.updateOne({ _id: c._id }, { $inc: { "counts.failed": 1 } });
        out.failed += 1;
      } else {
        await release(row, { $inc: { tries: 1 } });
      }
      streak = refused ? 0 : streak + 1;
      if (streak >= 5) return wait(new Date(+now + 15 * 60 * 1000), "provider_error", "the provider failed 5 times in a row");
    }
  }
  return out;
}

async function tick({ now = new Date(), send = null, sleep = null, clock = Date.now } = {}) {
  const Campaign = model("EmailCampaign", "EmailCampaign");
  send = send || require("../../utils/mailer").sendMail;
  sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

  // 1. due scheduled campaigns start
  for (const c of await Campaign.find({ status: "scheduled", scheduleAt: { $lte: now } }).select("_id").limit(20).lean()) {
    const r = await Campaign.updateOne({ _id: c._id, status: "scheduled", scheduleAt: { $lte: now } }, { $set: { status: "preparing", startedAt: now, lockedUntil: null, waitUntil: null } });
    if (r.modifiedCount) await event("started", c);
  }

  // 2. the lease on one campaign
  const free = { $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] };
  const ready = { $or: [{ waitUntil: null }, { waitUntil: { $lte: now } }] };
  const candidates = await Campaign.find({ status: { $in: ["preparing", "sending"] }, $and: [free, ready] }).select("_id").sort({ startedAt: 1 }).limit(5).lean();
  let c = null;
  for (const x of candidates) {
    const r = await Campaign.updateOne({ _id: x._id, status: { $in: ["preparing", "sending"] }, $and: [free, ready] }, { $set: { lockedUntil: new Date(+now + LEASE_MS), waitUntil: null, waitReason: "" } });
    if (r.modifiedCount) { c = await Campaign.findById(x._id).lean(); break; }
  }
  if (!c) return { idle: "nothing_to_send" };

  const release = () => Campaign.updateOne({ _id: c._id }, { $set: { lockedUntil: null } });
  try {
    if (c.status === "preparing") {
      const p = await prepare(c, now);
      if (!p.done) { await release(); return { campaign: String(c._id), preparing: true, added: p.added, ...(p.stopped ? { stopped: p.stopped } : {}) }; }
      c = await Campaign.findById(c._id).lean();
      if (c.status !== "sending") { await release(); return { campaign: String(c._id), prepared: true, stopped: c.status }; }
    }
    const r = await sendSome(c, now, { send, sleep, clock });
    await release();
    return { campaign: String(c._id), ...r };
  } catch (e) {
    await release().catch(() => {});
    console.error(`[email campaigns] tick failed (${e?.name})`);
    await Campaign.updateOne({ _id: c._id }, { $set: { lastError: String(e?.name || "Error") } }).catch(() => {});
    return { campaign: String(c._id), error: e?.name || "Error" };
  }
}

let timer = null;
let running = false;
function start(everyMs = 60 * 1000) {
  if (timer) return () => {};
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await tick();
      if (r && !r.idle) console.log(`[email campaigns] ${JSON.stringify(r)}`);
    } catch (e) {
      console.error(`[email campaigns] tick failed (${e?.name})`);
    } finally { running = false; }
  };
  timer = setInterval(run, everyMs);
  timer.unref?.();
  return () => { clearInterval(timer); timer = null; };
}

module.exports = { tick, start, PER_TICK, GAP_MS, nextUtcDay, _test: { prepare, sendSome, headersFor, campaignSentToday } };
