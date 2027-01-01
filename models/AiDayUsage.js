// models/AiDayUsage.js
// coach v3 round 2 (owner, 13 Dec): per-user daily caps on paid AI calls, shared by every server instance and kept
// across restarts (utils/userRateLimit.js dayBudget). One row per user + kind + Karachi day; n counts the calls taken.
//   kind "coach": calls on the bigger coach model (rewrite, summary, probe), RATE_LIMIT_RESUME_AI_COACH_DAY_MAX
//   kind "spell": AI spelling checks of resume text, RATE_LIMIT_RESUME_SPELL_DAY_MAX
//   kind "assist": coach v4 "improve with AI" calls (lines, summary, skills), RATE_LIMIT_RESUME_ASSIST_DAY_MAX (default 30)
//   kind "transcribe": voice answers turned into text, RATE_LIMIT_TRANSCRIBE_DAY_MAX (default 40)
//   kind "agent": coach agent turns (feat/coach-agent), RATE_LIMIT_COACH_AGENT_DAY_MAX (default 25)
//   kind "coach_guard" / "coach_text" / "coach_voice": feat/coach-limits (utils/coachLimits.js): the hidden safety cap
//     (COACH_SAFETY_DAY_MAX, default 500) and the optional COACH_DAILY_LIMIT / COACH_VOICE_DAILY_LIMIT (default unlimited)
// Rows remove themselves 2 days after the day they count (TTL on expiresAt).
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    user: { type: String, required: true, maxlength: 40 },
    kind: { type: String, required: true, enum: ["coach", "spell", "assist", "transcribe", "agent", "chat", "coach_guard", "coach_text", "coach_voice"] },
    day: { type: String, required: true, maxlength: 10 }, // "2026-12-13", Karachi time
    n: { type: Number, default: 0, min: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false }
);
schema.index({ user: 1, kind: 1, day: 1 }, { unique: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.AiDayUsage || mongoose.model("AiDayUsage", schema);
