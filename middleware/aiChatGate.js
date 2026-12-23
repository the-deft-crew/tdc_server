// middleware/aiChatGate.js — fix/security-hotfix (H5): the gate in front of the AI chat service (chat-service, mounted
// at /api/v1). Its own rate limiter was never mounted (server.js mounts only its routes) and keyed by address anyway
// (one address for everyone behind Railway's proxy), its auth accepts the guest token and doesn't know suspended
// accounts, and nothing capped the paid calls. So, before any chat-service route except /health:
//   1. the main auth (middleware/auth.middleware.js): a guest or a signed-out caller → 401; a suspended account → its
//      usual 401/403 (while the accountStatusEnforce flag is on, as everywhere else)
//   2. per user per minute: RATE_LIMIT_AI_CHAT_PER_MINUTE (default 10) → 429 AI_CHAT_TOO_FAST
//   3. per user per Karachi day, only the calls that pay OpenAI (a chat message or stream, a travel stream, a knowledge
//      search): RATE_LIMIT_AI_CHAT_DAY_MAX (default 30; AiDayUsage kind "chat") → 429 AI_CHAT_DAILY_LIMIT
// A suspended or banned account is refused here (403 AI_CHAT_ACCOUNT_LOCKED) even while the accountStatusEnforce flag
// is off: the rest of the app still follows the flag, but the paid AI calls never run for a locked account.
// Admins aren't capped (the knowledge base's reindex / sync are theirs). Logs counts only.
const auth = require("./auth.middleware");

const PUBLIC = /^\/health(\/|$)/i;
const GATED = /^\/(chat|knowledge|travel|sync)(\/|$)/i;
const PAID = [/^\/chat\/(message|stream)\/?$/i, /^\/travel\/stream\/?$/i, /^\/knowledge\/search\/?$/i];
const isPaid = (method, path) => method === "POST" && PAID.some((re) => re.test(path));

const DAY_MESSAGE = "you've used today's AI chat. it's back tomorrow.";
const FAST_MESSAGE = "slow down a little: try again in a minute.";

const perMinute = () => {
  const n = Math.floor(Number(process.env.RATE_LIMIT_AI_CHAT_PER_MINUTE));
  return Number.isFinite(n) && n > 0 ? n : 10;
};

// a small per-user window in memory (one instance; the daily cap is in Mongo and shared)
const windows = new Map();
function tooFast(userId, now = Date.now()) {
  const w = windows.get(userId);
  if (!w || now - w.start >= 60 * 1000) { windows.set(userId, { start: now, n: 1 }); return false; }
  w.n += 1;
  return w.n > perMinute();
}
const sweep = setInterval(() => { const now = Date.now(); for (const [k, w] of windows) if (now - w.start >= 60 * 1000) windows.delete(k); }, 5 * 60 * 1000);
if (sweep.unref) sweep.unref();

const counts = { guest: 0, locked: 0, fast: 0, daily: 0 };

// banned, or suspended with no end / an end still ahead (the flag-free reading of services/accountStatus.lockOf)
const lockedNow = (u, now = Date.now()) => {
  if (!u) return false;
  if (u.accountStatus === "banned") return true;
  if (u.accountStatus !== "suspended") return false;
  const until = u.suspensionExpiry ? new Date(u.suspensionExpiry).getTime() : NaN;
  return Number.isNaN(until) || until > now;
};
const refuse = (res, status, code, message, reason) => {
  counts[reason] += 1;
  console.warn(`[ai-chat] refused reason=${reason} count=${counts[reason]}`);
  return res.status(status).json({ success: false, code, message });
};

function aiChatGate(req, res, next) {
  const path = req.path || "/";
  if (PUBLIC.test(path) || !GATED.test(path) || req.method === "OPTIONS") return next();
  return auth(req, res, async (err) => {
    if (err) return next(err);
    try {
      if (req.isGuest || !req.userId || req.userId === "guest-user") return refuse(res, 401, "SIGN_IN_REQUIRED", "Sign in to use the AI assistant.", "guest");
      if (require("../services/adminAccess").isAdminAccount(req.user)) return next();
      const id = String(req.userId);
      const me = await require("../models/User").findById(id).select("accountStatus suspensionExpiry").lean();
      if (lockedNow(me)) return refuse(res, 403, "AI_CHAT_ACCOUNT_LOCKED", "your account is paused, so the AI assistant is off for now.", "locked");
      if (tooFast(id)) return refuse(res, 429, "AI_CHAT_TOO_FAST", FAST_MESSAGE, "fast");
      if (isPaid(req.method, path) && !(await require("../utils/userRateLimit").chatBudget.take(id))) return refuse(res, 429, "AI_CHAT_DAILY_LIMIT", DAY_MESSAGE, "daily");
      return next();
    } catch (e) {
      return next(e);
    }
  });
}

module.exports = aiChatGate;
module.exports.isPaid = isPaid;
module.exports.lockedNow = lockedNow;
module.exports._reset = () => { windows.clear(); for (const k of Object.keys(counts)) counts[k] = 0; };
