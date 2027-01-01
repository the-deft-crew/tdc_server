// utils/coachLimits.js — feat/coach-limits (owner, 1 Jan): the resume coach and its AI helpers have no visible daily cap
// for students; a hidden abuse guard stays for everyone who isn't an admin (admins keep today's limits, unchanged).
//
//   coachGuard("text" | "voice")   middleware, after the route's sign-in and flag checks:
//     1. per minute, per user (this server's memory): COACH_RATE_PER_MIN (default 30) AI calls a minute, text and voice
//        together
//     2. a hidden daily safety cap, per user per Karachi day, shared by every server (models/AiDayUsage kind
//        "coach_guard"): COACH_SAFETY_DAY_MAX (default 500), text and voice together
//     3. an optional daily limit per kind (no counter is ever shown) (kind "coach_text" / "coach_voice"): COACH_DAILY_LIMIT (the coach
//        chat, the agent, "improve with AI", rewrite / enhance, translate, feedback, cover letter, LinkedIn) and
//        COACH_VOICE_DAILY_LIMIT (voice answers). Default: unlimited (unset, empty, 0, "off" or "unlimited").
//     Any of them hit: 429 SLOW_DOWN with a friendly "thora ruk ke try karein" line in the student's language (never
//     "daily limit"): { code: "SLOW_DOWN", message, messages: { en, roman_ur, ur, sd }, lang, retryAfterSeconds }
//     A count that can't be read lets the call through (logged by error name only): the guard never blocks a student
//     because the database is slow.
//   adminOr(adminLimit, kind)        admins: their old limiter (e.g. perUser("resume_ai")); everyone else: coachGuard(kind)
//   forAdmin(req)                    true for an admin (the routes keep today's daily budgets for admins only)
//   The values are read on every request (a Railway variable change applies after the restart, no code change).
'use strict';
const { rateLimit } = require('express-rate-limit');

const SLOW_DOWN = Object.freeze({
  en: 'lots of requests right now. wait a moment and try again.',
  roman_ur: 'thora ruk ke try karein, abhi bohat requests aa gayi hain.',
  ur: 'تھوڑا رک کر دوبارہ کوشش کریں، ابھی بہت زیادہ درخواستیں آ گئی ہیں۔',
  sd: 'ٿورو ترسي وري ڪوشش ڪريو، هن وقت گهڻيون درخواستون آيون آهن.',
});
const LANGS = Object.keys(SLOW_DOWN);

const posInt = (raw, fallback) => { const n = Number(raw); return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback; };
/** a daily limit from env: a positive number, else unlimited (Infinity) */
function dayLimit(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s || s === '0' || s === 'off' || s === 'unlimited' || s === 'none') return Infinity;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : Infinity;
}
const settings = () => ({
  perMin: posInt(process.env.COACH_RATE_PER_MIN, 30),
  safetyDay: posInt(process.env.COACH_SAFETY_DAY_MAX, 500),
  textDay: dayLimit(process.env.COACH_DAILY_LIMIT),
  voiceDay: dayLimit(process.env.COACH_VOICE_DAILY_LIMIT),
});

const forAdmin = (req) => (req && req.userRole) === 'admin';

/** the student's language: the app's hint (X-Coach-Lang), else what they wrote, else English */
function langOf(req) {
  const hint = String((req && typeof req.get === 'function' && req.get('x-coach-lang')) || '').trim().toLowerCase();
  if (LANGS.includes(hint)) return hint;
  const b = (req && req.body) || {};
  const text = [b.text, b.notes, b.title].find((x) => typeof x === 'string' && x.trim());
  if (text) { try { const l = require('../services/coachAgent/chatV2').detectLanguage(text); if (LANGS.includes(l)) return l; } catch { /* English */ } }
  return 'en';
}
function slowDown(req, res, retryAfterSeconds, why) {
  const lang = langOf(req);
  console.warn(`[coach-guard] slow_down=${why}`); // no user id, no text
  res.setHeader('Retry-After', String(retryAfterSeconds));
  return res.status(429).json({ success: false, code: 'SLOW_DOWN', message: SLOW_DOWN[lang], error: SLOW_DOWN[lang], messages: SLOW_DOWN, lang, retryAfterSeconds });
}

// one per-minute counter per user for text and voice together (a single store)
const minute = rateLimit({
  windowMs: 60 * 1000,
  limit: () => settings().perMin,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `coach_guard:${req.userId}`,
  handler: (req, res) => {
    const reset = req.rateLimit && req.rateLimit.resetTime ? new Date(req.rateLimit.resetTime).getTime() : Date.now() + 60000;
    return slowDown(req, res, Math.max(1, Math.ceil((reset - Date.now()) / 1000)), 'minute');
  },
});

const karachiDay = (now = Date.now()) => new Date(now + 5 * 3600 * 1000).toISOString().slice(0, 10);
/** one call against kind's day: true = allowed (counted), false = at max; unreadable → true (never blocks on the DB) */
async function takeDay(kind, userId, max, now = Date.now()) {
  if (!Number.isFinite(max)) return true;
  const day = karachiDay(now);
  const expiresAt = new Date(Date.parse(`${day}T00:00:00+05:00`) + 3 * 24 * 3600 * 1000);
  try {
    await require('../models/AiDayUsage').updateOne({ user: String(userId), kind, day, n: { $lt: max } }, { $inc: { n: 1 }, $setOnInsert: { expiresAt } }, { upsert: true });
    return true;
  } catch (e) {
    if (e && e.code === 11000) return false;
    console.warn(`[coach-guard] ${kind}: count unavailable (${(e && e.name) || 'Error'}), let through`);
    return true;
  }
}
const secondsToKarachiMidnight = (now = Date.now()) => {
  const next = Date.parse(`${karachiDay(now)}T00:00:00+05:00`) + 24 * 3600 * 1000;
  return Math.max(60, Math.ceil((next - now) / 1000));
};

function coachGuard(kind = 'text') {
  const voice = kind === 'voice';
  return (req, res, next) => {
    if (forAdmin(req)) return next(); // admins: the route's own (unchanged) limits
    minute(req, res, async () => {
      try {
        const s = settings();
        const own = voice ? s.voiceDay : s.textDay;
        if (!(await takeDay(voice ? 'coach_voice' : 'coach_text', req.userId, own))) return slowDown(req, res, secondsToKarachiMidnight(), 'day_limit');
        if (!(await takeDay('coach_guard', req.userId, s.safetyDay))) return slowDown(req, res, secondsToKarachiMidnight(), 'safety_cap');
        return next();
      } catch (e) {
        console.warn(`[coach-guard] failed=1 type=${(e && e.name) || 'Error'}`);
        return next();
      }
    });
  };
}
/** admins: adminLimit (today's behaviour); everyone else: the guard */
const adminOr = (adminLimit, kind = 'text') => { const guard = coachGuard(kind); return (req, res, next) => (forAdmin(req) ? adminLimit(req, res, next) : guard(req, res, next)); };

module.exports = { coachGuard, adminOr, forAdmin, settings, dayLimit, langOf, SLOW_DOWN, takeDay, karachiDay, _resetMinute: (userId) => minute.resetKey(`coach_guard:${userId}`) };
