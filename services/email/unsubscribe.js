// services/email/unsubscribe.js — the unsubscribe link in a campaign e-mail (feat/email-campaigns).
//   token(email)          "<address, base64url>.<HMAC-SHA256 of it, 22 chars>": the secret comes from JWT_SECRET, so a
//                         link can't be made for somebody else's address. It doesn't expire (an old e-mail's link
//                         must still work).
//   read(token)           → the address, or null (bad format or signature)
//   url(email)            PUBLIC_BASE_URL/api/email/unsubscribe/<token> (routes/emailPublic.routes.js)
//   isSuppressed(email) / suppress(email, { source, campaign }) / resubscribe(email)
const crypto = require("crypto");

const norm = (e) => String(e || "").trim().toLowerCase();
const key = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET is not set: unsubscribe links can't be made");
  return crypto.createHash("sha256").update(`email-unsubscribe:${s}`).digest();
};
const sign = (payload) => crypto.createHmac("sha256", key()).update(payload).digest("base64url").slice(0, 22);
const TOKEN_RE = /^[A-Za-z0-9_-]{4,400}\.[A-Za-z0-9_-]{22}$/;

function token(email) {
  const payload = Buffer.from(norm(email), "utf8").toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function read(t) {
  const s = String(t || "");
  if (!TOKEN_RE.test(s)) return null;
  const [payload, sig] = s.split(".");
  let want;
  try { want = sign(payload); } catch { return null; }
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  const email = Buffer.from(payload, "base64url").toString("utf8");
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
const base = () => String(process.env.PUBLIC_BASE_URL || "https://the-deft-crew-production.up.railway.app").replace(/\/$/, "");
const url = (email) => `${base()}/api/email/unsubscribe/${token(email)}`;

const Suppression = () => require("../../models/EmailSuppression");
const isSuppressed = async (email) => !!(await Suppression().exists({ _id: norm(email) }));
async function suppress(email, { source = "link", campaign = null } = {}) {
  await Suppression().updateOne({ _id: norm(email) }, { $setOnInsert: { _id: norm(email), source, campaign, at: new Date() } }, { upsert: true });
}
async function resubscribe(email) {
  const r = await Suppression().deleteOne({ _id: norm(email) });
  return r.deletedCount > 0;
}

module.exports = { token, read, url, isSuppressed, suppress, resubscribe, norm, TOKEN_RE };
