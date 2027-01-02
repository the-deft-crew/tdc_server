// services/email/audience.js — who an admin e-mail campaign goes to (feat/email-campaigns).
//   cleanAudience(raw)          → { mode, filters, userIds, emails } checked (a TypeError, status 400)
//   count(audience, { kind })   → { mode, total, withEmail, noEmail, unsubscribed, sendable, dailyLimit, days }
//   recipients(audience, { kind, after, limit })  one page of { email, user, firstName, university, city } (filters
//                               mode pages by user _id; people / emails are one page) → { rows, last, done, skipped }
//   searchPeople(q, role)       accounts to pick (name / brand / company / e-mail contains q), at most 20
// Modes:
//   filters  the push audience filters (services/push/audience.js: cities, universities, university types, gender,
//            year, verified, crew level, activity, claimed, tickets, applied to a job, excludeGroupIds) plus
//              userTypes[]        student / brand / employee (employers) / organizer (event creators) / traveler
//              includeGroupIds[]  only the members of these voucher groups (a group of students)
//            (excludePushedToday is push only)
//   people   picked accounts of any of those roles (up to 2,000); a suspended / banned / deactivated one is left out
//   emails   pasted addresses, accounts or not (up to 2,000; one per line, or separated by commas / spaces)
//   install  { segment: come_back | get_app }: the app-install reminder (services/email/install.js); feat/not-on-app:
//            { segment: come_back | get_app | logged_out, userIds }: only the picked students, same rules
// "news" leaves out addresses that unsubscribed (models/EmailSuppression.js); "important" doesn't. Every kind leaves
// out addresses that bounced or complained (Resend's webhook): counted as "bounced".
// Counts only leave this file, except searchPeople (the admin picks people by name; admins see accounts already).
const mongoose = require("mongoose");
const pushAudience = require("../push/audience");

const USER_TYPES = ["student", "brand", "employee", "organizer", "traveler"];
const MODES = ["filters", "people", "emails", "install"];
const SEGMENTS = ["come_back", "get_app"];
const HARD = ["bounce", "complaint"];
const MAX_LIST = 2000;
const EMAIL_RE = /^[^\s@<>(),;:"'\\[\]]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const OUT = ["suspended", "banned", "deactivated"];
const bad = (m) => Object.assign(new TypeError(m), { status: 400 });
const isId = (v) => mongoose.isObjectIdOrHexString(v) && /^[a-f0-9]{24}$/i.test(String(v));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const model = (name, file) => mongoose.models[name] || require(`../../models/${file}`);
const norm = (e) => String(e || "").trim().toLowerCase();
const isEmail = (e) => EMAIL_RE.test(String(e || "")) && String(e).length <= 254;

function campaignLimit() {
  const n = Number(process.env.MAIL_CAMPAIGN_DAILY_LIMIT);
  return process.env.MAIL_CAMPAIGN_DAILY_LIMIT !== undefined && process.env.MAIL_CAMPAIGN_DAILY_LIMIT !== "" && Number.isInteger(n) && n >= 0 ? n : 50;
}

function cleanFilters(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("filters must be an object.");
  const { userTypes, includeGroupIds, ...rest } = raw;
  if ("excludePushedToday" in rest) throw bad("unknown filter: excludePushedToday");
  const f = pushAudience.clean(rest);
  if (userTypes != null) {
    if (!Array.isArray(userTypes) || !userTypes.length || userTypes.length > USER_TYPES.length) throw bad(`userTypes: choose from ${USER_TYPES.join(", ")}.`);
    for (const t of userTypes) if (!USER_TYPES.includes(t)) throw bad(`userTypes: "${String(t).slice(0, 30)}" is not valid.`);
    f.userTypes = [...new Set(userTypes)];
  }
  if (includeGroupIds != null) {
    if (!Array.isArray(includeGroupIds) || includeGroupIds.length > 20) throw bad("includeGroupIds: a list of at most 20.");
    for (const g of includeGroupIds) if (!isId(g)) throw bad("includeGroupIds: not a group id.");
    if (includeGroupIds.length) f.includeGroupIds = [...new Set(includeGroupIds.map(String))];
  }
  return f;
}

/** emails pasted as text or given as a list → unique, lower case; a bad one is a 400 naming it */
function parseEmails(raw) {
  const items = Array.isArray(raw) ? raw : String(raw ?? "").split(/[\s,;]+/);
  const out = [];
  const seen = new Set();
  for (const x of items) {
    const e = norm(String(x ?? "").replace(/^<|>$/g, ""));
    if (!e) continue;
    if (!isEmail(e)) throw bad(`"${e.slice(0, 60)}" isn't an e-mail address.`);
    if (!seen.has(e)) { seen.add(e); out.push(e); }
  }
  if (out.length > MAX_LIST) throw bad(`At most ${MAX_LIST} addresses (${out.length} given).`);
  return out;
}

function cleanAudience(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("audience must be an object.");
  const mode = raw.mode || "filters";
  if (!MODES.includes(mode)) throw bad(`audience.mode must be one of: ${MODES.join(", ")}.`);
  const out = { mode, filters: {}, userIds: [], emails: [] };
  if (mode === "install") {
    // feat/not-on-app: picked students (userIds) may use the logged_out copy too
    const COPIES = require("./install").COPIES;
    const ids = Array.isArray(raw.userIds) ? raw.userIds : [];
    if (ids.length > MAX_LIST) throw bad(`At most ${MAX_LIST} people.`);
    for (const id of ids) if (!isId(id)) throw bad("userIds: not an account id.");
    if (!COPIES.includes(raw.segment) || (!ids.length && !SEGMENTS.includes(raw.segment))) throw bad(`audience.segment must be one of: ${(ids.length ? COPIES : SEGMENTS).join(", ")}.`);
    out.segment = raw.segment;
    out.userIds = [...new Set(ids.map(String))];
  }
  if (mode === "filters") out.filters = cleanFilters(raw.filters || {});
  if (mode === "people") {
    const ids = Array.isArray(raw.userIds) ? raw.userIds : [];
    if (ids.length > MAX_LIST) throw bad(`At most ${MAX_LIST} people.`);
    for (const id of ids) if (!isId(id)) throw bad("userIds: not an account id.");
    out.userIds = [...new Set(ids.map(String))];
  }
  if (mode === "emails") out.emails = parseEmails(raw.emails ?? []);
  return out;
}

/** the Mongo filter on User for filters / people mode (people with an e-mail, not suspended / banned / closed) */
async function userQuery(a, { now = new Date(), verifiedOnly = false } = {}) {
  if (a.mode === "install") return require("./install").userQuery(a.segment, { now, userIds: a.userIds?.length ? a.userIds : null });
  if (a.mode === "people") {
    return { $and: [{ _id: { $in: a.userIds.map(oid) } }, { role: { $in: USER_TYPES } }, { accountStatus: { $nin: OUT } }] };
  }
  const { includeGroupIds, ...f } = a.filters || {};
  const q = await pushAudience.userQuery(f, { now });
  if (includeGroupIds?.length) {
    const groups = await model("VoucherGroup", "VoucherGroup").find({ _id: { $in: includeGroupIds.map(oid) } }).lean();
    if (groups.length !== includeGroupIds.length) throw bad("a group in includeGroupIds doesn't exist.");
    q.$and.push({ $or: groups.map(pushAudience.groupFilter) });
  }
  if (verifiedOnly) q.$and.push(VERIFIED);
  return q;
}
const HAS_EMAIL = { email: { $type: "string", $regex: /@/ } };
// the sign-up code was entered (accounts from before e-mail codes have no field: counted as verified)
const VERIFIED = { emailVerified: { $ne: false } };

/** → { unsub: addresses that unsubscribed (news only), hard: bounced / complained (every kind) } */
async function suppressedOf(emails) {
  const out = { unsub: new Set(), hard: new Set() };
  if (!emails.length) return out;
  const rows = await model("EmailSuppression", "EmailSuppression").find({ _id: { $in: emails } }).select("_id source").lean();
  for (const r of rows) (HARD.includes(r.source) ? out.hard : out.unsub).add(r._id);
  return out;
}

async function count(raw, { kind = "news", now = new Date(), batch = 2000, verifiedOnly = false } = {}) {
  const a = cleanAudience(raw);
  const out = { mode: a.mode, total: 0, withEmail: 0, noEmail: 0, unsubscribed: 0, bounced: 0, sendable: 0 };
  const news = kind !== "important";
  const tally = async (emails) => {
    const s = await suppressedOf(emails);
    out.bounced += s.hard.size;
    if (news) out.unsubscribed += s.unsub.size;
  };
  if (a.mode === "emails") {
    out.total = out.withEmail = a.emails.length;
    await tally(a.emails);
    // fix/email-campaign-safety: addresses that aren't a tdc account (news needs their consent)
    const known = a.emails.length ? await model("User", "User").countDocuments({ email: { $in: a.emails } }) : 0;
    out.nonAccounts = Math.max(0, a.emails.length - known);
  } else {
    const User = model("User", "User");
    const q = await userQuery(a, { now, verifiedOnly });
    out.total = await User.countDocuments(q);
    const seen = new Set();
    let last = null;
    for (;;) {
      const page = await User.find({ $and: [q, HAS_EMAIL, ...(last ? [{ _id: { $gt: last } }] : [])] }).select("_id email").sort({ _id: 1 }).limit(batch).lean();
      if (!page.length) break;
      last = page[page.length - 1]._id;
      const emails = page.map((u) => norm(u.email)).filter((e) => isEmail(e) && !seen.has(e));
      emails.forEach((e) => seen.add(e));
      out.withEmail += emails.length;
      await tally(emails);
      if (page.length < batch) break;
    }
    out.noEmail = Math.max(0, out.total - out.withEmail);
  }
  out.sendable = Math.max(0, out.withEmail - out.unsubscribed - out.bounced);
  out.dailyLimit = campaignLimit();
  out.days = out.dailyLimit > 0 ? Math.ceil(out.sendable / out.dailyLimit) : null;
  return out;
}

const firstName = (u) => String(u?.name || "").trim().split(/\s+/)[0] || "";
/** one page of recipients; unsubscribed (news) and bounced (any kind) come back as skipped, not in rows */
async function recipients(a, { kind = "news", after = null, limit = 1000, now = new Date() } = {}) {
  const news = kind !== "important";
  let rows = [];
  let last = after;
  let done = true;
  const skipped = { unsubscribed: 0, no_email: 0, bounced: 0 };
  if (a.mode === "emails") {
    const accounts = await model("User", "User").find({ email: { $in: a.emails } }).select("_id email name universityName city").lean();
    const byEmail = new Map(accounts.map((u) => [norm(u.email), u]));
    rows = a.emails.map((e) => { const u = byEmail.get(e); return { email: e, user: u?._id || null, firstName: firstName(u), university: u?.universityName || "", city: u?.city || "" }; });
  } else {
    const User = model("User", "User");
    const q = await userQuery(a, { now });
    const page = await User.find({ $and: [q, ...(after ? [{ _id: { $gt: after } }] : [])] }).select("_id email name universityName city").sort({ _id: 1 }).limit(limit).lean();
    done = page.length < limit;
    last = page.length ? page[page.length - 1]._id : after;
    for (const u of page) {
      const e = norm(u.email);
      if (!isEmail(e)) { skipped.no_email += 1; continue; }
      rows.push({ email: e, user: u._id, firstName: firstName(u), university: u.universityName || "", city: u.city || "" });
    }
  }
  const sup = await suppressedOf(rows.map((r) => r.email));
  skipped.bounced = rows.filter((r) => sup.hard.has(r.email)).length;
  rows = rows.filter((r) => !sup.hard.has(r.email));
  if (news) {
    skipped.unsubscribed = rows.filter((r) => sup.unsub.has(r.email)).length;
    rows = rows.filter((r) => !sup.unsub.has(r.email));
  }
  return { rows, last, done, skipped };
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const label = (u) => (u.role === "brand" ? u.brandName : u.role === "employee" ? u.companyName : "") || u.name || "";
async function searchPeople(q, role, { limit = 20 } = {}) {
  const s = String(q ?? "").trim().slice(0, 60);
  const roles = role ? [role] : USER_TYPES;
  if (role && !USER_TYPES.includes(role)) throw bad(`role must be one of: ${USER_TYPES.join(", ")}.`);
  const and = [{ role: { $in: roles } }, { accountStatus: { $nin: OUT } }];
  if (s) {
    const re = new RegExp(escRe(s), "i");
    and.push({ $or: [{ name: re }, { brandName: re }, { companyName: re }, { email: re }, { universityName: re }] });
  }
  const rows = await model("User", "User").find({ $and: and }).select("_id name brandName companyName email role universityName city").sort({ _id: -1 }).limit(limit).lean();
  return rows.map((u) => ({ _id: u._id, label: label(u), name: u.name || "", role: u.role, email: u.email || "", university: u.universityName || "", city: u.city || "" }));
}
/** picked accounts back as labels (the editor shows them as chips) */
async function describePeople(ids) {
  if (!ids?.length) return [];
  const rows = await model("User", "User").find({ _id: { $in: ids.map(oid) } }).select("_id name brandName companyName email role universityName").lean();
  return rows.map((u) => ({ _id: u._id, label: label(u), role: u.role, email: u.email || "", university: u.universityName || "" }));
}

module.exports = { cleanAudience, cleanFilters, parseEmails, count, recipients, searchPeople, describePeople, userQuery, suppressedOf, campaignLimit, isEmail, USER_TYPES, MODES, SEGMENTS, HARD, MAX_LIST };
