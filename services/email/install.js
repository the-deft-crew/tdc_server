// services/email/install.js — the "get the app" reminder e-mail (feat/app-install-reach).
// Who: students with a verified address (the sign-up code was entered), an active account and no app on any phone
// (no valid Expo push token), in one of two segments:
//   come_back  had the app once: a token was removed (device gone, logout, another account) or a push was sent
//   get_app    never had it (no sign of a token ever)
// Rules: at most MAX_REMINDERS sent per student, at least GAP_DAYS apart (a reminder still queued counts as recent);
// stops once the app is installed (the job skips them: "installed"); news kind, so unsubscribed and bounced addresses
// are skipped and MAIL_CAMPAIGN_DAILY_LIMIT applies (services/email/campaignJob.js).
//   userQuery(segment, { now, userIds })  the User filter for audience { mode: "install", segment[, userIds] }
//                feat/not-on-app: with userIds (students picked on the push page's "not on app" tab) only those, with
//                the same rules; segment then only picks the copy (COPIES: come_back, get_app, logged_out)
//   summary({ now })             counts per segment for the portal (never an address)
//   preset(segment)              the subject / heading / body the owner approved
//   noteInstalled(userId)        save-token: records a conversion once, only for a reminded student
const mongoose = require("mongoose");

const MAX_REMINDERS = 3;
const GAP_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const PURPOSE = "app_install";
const SEGMENTS = ["come_back", "get_app"];
// feat/not-on-app: the copies a reminder can use; logged_out only for picked students (userIds)
const COPIES = [...SEGMENTS, "logged_out"];
const OUT = ["suspended", "banned", "deactivated"];
const TOKEN_RE = /^Expo(nent)?PushToken\[.+\]$/;
const NO_APP = { "pushTokens.token": { $not: TOKEN_RE } };
const HAS_APP = { "pushTokens.token": TOKEN_RE };
const HAS_EMAIL = { email: { $type: "string", $regex: /@/ } };
const VERIFIED = { emailVerified: { $ne: false } };
const model = (name, file) => mongoose.models[name] || require(`../../models/${file}`);
const bad = (m) => Object.assign(new TypeError(m), { status: 400 });

const PLAY = "https://play.google.com/store/apps/details?id=com.aqkhan110.tdc";
const APPLE = "https://apps.apple.com/app/id6765877675";
const PRESETS = {
  come_back: {
    name: "app reminder: come back",
    subject: "we miss you on tdc",
    preheader: "New Coach, deals, events and jobs are waiting.",
    heading: "we miss you on tdc",
    body: `Hi {first_name|there}, looks like tdc isn't on your phone anymore. New Coach, deals, events and jobs are waiting.\n\n[Google Play](${PLAY}) · [App Store](${APPLE})\n\nTeam tdc`,
  },
  // feat/not-on-app: logged out, or the phone signed in to another account
  logged_out: {
    name: "app reminder: log in again",
    subject: "you're logged out of tdc",
    preheader: "Log in again to keep getting deals, events and job replies.",
    heading: "you're logged out of tdc",
    body: `Hi {first_name|there}, you're logged out of the tdc app on your phone. Log in again to keep getting deals near you, campus events and replies to your job applications.\n\n[Open tdc on Google Play](${PLAY}) · [Open tdc on the App Store](${APPLE})\n\nTeam tdc`,
  },
  get_app: {
    name: "app reminder: get the app",
    subject: "your tdc app is waiting",
    preheader: "Deals, events, jobs and your resume coach are all there.",
    heading: "your tdc app is waiting",
    body: `Hi {first_name|there}, your tdc account is ready, but you're not on the app yet. Deals, events, jobs and your resume coach are all there.\n\n[Get it on Google Play](${PLAY}) · [Download on the App Store](${APPLE})\n\nTeam tdc`,
  },
};
function preset(segment) {
  if (!COPIES.includes(segment)) throw bad(`segment must be one of: ${COPIES.join(", ")}.`);
  return { ...PRESETS[segment] };
}

const base = () => [{ role: "student" }, { accountStatus: { $nin: OUT } }, HAS_EMAIL, NO_APP];

/** students without the app, verified, split by segment, with who was reminded too often / too recently */
async function classify({ now = new Date() } = {}) {
  const User = model("User", "User");
  const ids = await User.distinct("_id", { $and: [...base(), VERIFIED] });
  const [removed, pushed] = ids.length ? await Promise.all([
    model("PushTokenRemoval", "PushTokenRemoval").distinct("user", { user: { $in: ids } }),
    model("PushLog", "PushLog").distinct("user", { user: { $in: ids }, status: "sent" }),
  ]) : [[], []];
  const had = new Set([...removed, ...pushed].map(String));
  const seg = { come_back: [], get_app: [] };
  for (const id of ids) seg[had.has(String(id)) ? "come_back" : "get_app"].push(id);

  const campaigns = await model("EmailCampaign", "EmailCampaign").distinct("_id", { purpose: PURPOSE });
  const sends = campaigns.length && ids.length
    ? await model("EmailCampaignSend", "EmailCampaignSend").find({ campaign: { $in: campaigns }, user: { $in: ids }, status: { $in: ["sent", "queued", "sending"] } }).select("user status sentAt createdAt").lean()
    : [];
  const state = new Map();
  for (const s of sends) {
    const k = String(s.user);
    const st = state.get(k) || { sent: 0, last: 0, pending: false };
    if (s.status === "sent") { st.sent += 1; st.last = Math.max(st.last, +new Date(s.sentAt || s.createdAt || 0)); } else st.pending = true;
    state.set(k, st);
  }
  const maxed = new Set();
  const recent = new Set();
  for (const [k, st] of state) {
    if (st.sent >= MAX_REMINDERS) maxed.add(k);
    else if (st.pending || st.last > +now - GAP_DAYS * DAY) recent.add(k);
  }
  return { seg, maxed, recent };
}

async function userQuery(segment, { now = new Date(), userIds = null } = {}) {
  if (!COPIES.includes(segment)) throw bad(`segment must be one of: ${COPIES.join(", ")}.`);
  const picked = Array.isArray(userIds) && userIds.length ? userIds.filter((x) => mongoose.isObjectIdOrHexString(x)).map((x) => new mongoose.Types.ObjectId(String(x))) : null;
  if (!picked && !SEGMENTS.includes(segment)) throw bad(`the ${segment} copy is only for picked students (userIds).`);
  const { seg, maxed, recent } = await classify({ now });
  // picked students: still only verified, active, without the app (base + VERIFIED below), at most 3, 7 days apart
  const pool = picked || seg[segment];
  const eligible = pool.filter((id) => !maxed.has(String(id)) && !recent.has(String(id)));
  return { $and: [...base(), VERIFIED, { _id: { $in: eligible } }] };
}

async function summary({ now = new Date() } = {}) {
  const User = model("User", "User");
  const audience = require("./audience");
  const { seg, maxed, recent } = await classify({ now });
  const [unverified, conversions] = await Promise.all([
    User.countDocuments({ $and: [...base(), { emailVerified: false }] }),
    model("InstallReminderConversion", "InstallReminderConversion").find({}).select("segment").lean(),
  ]);
  const out = { segments: {}, unverifiedExcluded: unverified, rules: { maxReminders: MAX_REMINDERS, gapDays: GAP_DAYS, dailyLimit: audience.campaignLimit() } };
  for (const s of SEGMENTS) {
    const n = await audience.count({ mode: "install", segment: s }, { kind: "news", now });
    out.segments[s] = {
      withoutApp: seg[s].length,
      maxed: seg[s].filter((id) => maxed.has(String(id))).length,
      recentlyReminded: seg[s].filter((id) => recent.has(String(id))).length,
      eligible: n.total,
      unsubscribed: n.unsubscribed,
      bounced: n.bounced,
      sendable: n.sendable,
      days: n.days,
      installedAfterReminder: conversions.filter((c) => c.segment === s).length,
      preset: preset(s),
    };
  }
  return out;
}

/** save-token: the student now has the app. Once per student, only if an app_install reminder was sent to them. */
async function noteInstalled(userId, { now = new Date() } = {}) {
  if (!mongoose.isObjectIdOrHexString(userId)) return null;
  const Conv = model("InstallReminderConversion", "InstallReminderConversion");
  const campaigns = await model("EmailCampaign", "EmailCampaign").find({ purpose: PURPOSE }).select("_id audience.segment").lean();
  if (!campaigns.length) return null;
  const sent = await model("EmailCampaignSend", "EmailCampaignSend").find({ campaign: { $in: campaigns.map((c) => c._id) }, user: userId, status: "sent" }).select("campaign sentAt").sort({ sentAt: -1 }).lean();
  if (!sent.length || (await Conv.exists({ _id: userId }))) return null;
  const last = sent[0];
  const segment = campaigns.find((c) => String(c._id) === String(last.campaign))?.audience?.segment || "";
  try {
    return await Conv.create({ _id: userId, campaign: last.campaign, segment, reminders: sent.length, remindedAt: last.sentAt || null, installedAt: now });
  } catch (e) {
    if (e?.code === 11000) return null; // two saves at once: one record
    throw e;
  }
}

/** which of these users have the app now (the job skips them: "installed") */
async function withApp(userIds) {
  const ids = userIds.filter(Boolean);
  if (!ids.length) return new Set();
  return new Set((await model("User", "User").find({ $and: [{ _id: { $in: ids } }, HAS_APP] }).select("_id").lean()).map((u) => String(u._id)));
}

module.exports = { userQuery, summary, preset, noteInstalled, withApp, classify, base, PURPOSE, SEGMENTS, COPIES, MAX_REMINDERS, GAP_DAYS, PRESETS, TOKEN_RE, VERIFIED };
