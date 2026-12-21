// models/CoachEvent.js (feat/coach-guide): counts for the admin's resume coach page (services/coachEvents.js). Never a
// student's id, name or words: one row per event with a Karachi day, the kind, a short key (a chat topic, a question's
// topic, an error type) and, for the filters, the university name and the target role's kit (never the role as typed).
//   kind: started | finished (scoreBefore, scoreAfter, questions) | skipped (key: the topic) | asked (key: the question's
//         topic) | ai_failure (model, route, errType) | fallback (route) | cap_hit (route) | busy (the student was told
//         "our AI is busy") | alert (admins were alerted)
// Rows remove themselves after 180 days (TTL on expiresAt).
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    kind: { type: String, required: true, enum: ["started", "finished", "skipped", "asked", "ai_failure", "fallback", "cap_hit", "busy", "alert"] },
    day: { type: String, required: true, maxlength: 10 }, // "2026-12-21", Karachi time
    at: { type: Date, required: true },
    key: { type: String, default: "", maxlength: 40 },
    university: { type: String, default: "", maxlength: 120 },
    role: { type: String, default: "", maxlength: 20 },
    scoreBefore: { type: Number },
    scoreAfter: { type: Number },
    questions: { type: Number },
    model: { type: String, default: "", maxlength: 40 },
    route: { type: String, default: "", maxlength: 30 },
    errType: { type: String, default: "", maxlength: 40 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false }
);
schema.index({ kind: 1, day: 1 });
schema.index({ kind: 1, at: -1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.CoachEvent || mongoose.model("CoachEvent", schema);
