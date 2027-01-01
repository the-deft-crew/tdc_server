// routes/resumeCoach.routes.js
// Plan P3-4b, mounted at /api/resume/ai (flags resumeV2 + resumeCoach per student; off: 404, as if absent):
//   POST /coach       { action, facts }        → { suggestions, usedFacts, questions, ... }  (services/resumeCoach.js)
//   POST /check       { field, text, current } → { issues }       live checks for one field (spelling cached by text)
//   POST /autofix     { resumeId }             → { changes, patch } "fix everything", previewed; the app saves the patch
//   POST /transcribe  multipart "audio" (≤ 60 s, ≤ 2 MB), lang en / ur / sd → { text, lang }  speak mode (also needs resumeSpeak); never stored
//                     coachChatV2 on and no lang → { text, language: en|roman_ur|ur|sd, confident, lang } (detected)
//   resume full fix, "build it by chatting" (services/resumeChat.js), saved per resume on the server:
//   GET  /chat/:resumeId?topic=&alt=   → { all (the conversation so far), messages, suggestions, state, gaps, done }
//   POST /chat/:resumeId        { text }               → the new messages (cards for what was added), suggestions, gaps
//   POST /chat/:resumeId/keep   { entryId, lines, kind } → lines written to that entry (by id), the next question
//   POST /chat/:resumeId/next                          → done with the suggestions: the next question
//   coach v3 (resumeCoachV3 on AND the app sends X-Resume-Client: coach-v3, round 2): the chat answers carry quality
//   (resumeQualityV3), V3 gaps and suggestions.cards (before / after). Without the header (older apps) the chat is
//   exactly V2, even with the flag on: old phones stay on V2 until they get the update.
//   GET /quality/:resumeId → { score, label, parts, caps, recruiterFlags, spelling } (same gate; its own limit,
//   resume_quality 240 / hour; spelling: the cached AI spelling of the resume text, the builder scores with it too)
// The other routes share the per-user limit resume_ai with the builder's other AI helpers. English only.
const express = require("express");
const multer = require("multer");
const auth = require("../middleware/auth.middleware");
const { perUser } = require("../utils/userRateLimit");
const { isEnabled } = require("../config/featureFlags");
const coach = require("../services/resumeCoach");
const chat = require("../services/resumeChat");

const router = require("../middleware/objectIdParams")(express.Router());
const isId = (v) => /^[0-9a-f]{24}$/i.test(String(v || ""));
const fail = (res, status, code, message) => res.status(status).json({ success: false, code, message, error: message });
const on = (name, req) => isEnabled(name, { id: String(req.userId), role: req.userRole || "student" });
const gate = (...names) => (req, res, next) => {
  if (req.isGuest || !isId(req.userId)) return fail(res, 401, "SIGN_IN", "sign in first");
  return names.every((n) => on(n, req)) ? next() : fail(res, 404, "NOT_FOUND", "not found");
};
const handle = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e instanceof coach.CoachError || e instanceof chat.ChatError) return fail(res, e.status, e.code, e.message);
    if (e && e.code === "NOT_ENGLISH") return fail(res, 422, e.code, e.message); // fix/coach-input: the English guard
    console.error("[resume-coach]", e.message);
    return fail(res, 502, "AI_UNAVAILABLE", "the coach couldn't help right now. try again in a moment.");
  }
};
// feat/coach-limits: students: no visible cap, only the hidden abuse guard (utils/coachLimits.js: 30 a minute, a 500 a
// day safety cap, COACH_* env); admins: the hourly resume_ai limit and the daily budgets below, as before
const CL = require("../utils/coachLimits");
const limit = CL.adminOr(perUser("resume_ai"), "text");
const COACH = [auth, gate("resumeV2", "resumeCoach")];
// the new app says it can show the v3 chat (before / after cards, the V3 score): X-Resume-Client: coach-v3
const V3_CLIENT = "coach-v3";
const v3Client = (req) => String(req.get("x-resume-client") || "").toLowerCase().split(/[\s,]+/).includes(V3_CLIENT);
const v3For = (req) => v3Client(req) && on("resumeCoachV3", req);
// coach v4: the new app also says coach-v4; its chat replies carry the V4 score, labels and recruiter check (no AI, no
// flag: the score is the same one every screen of that app shows)
const v4Client = (req) => String(req.get("x-resume-client") || "").toLowerCase().split(/[\s,]+/).includes("coach-v4");
// coach fix: the app shows the "here's what i'll add" card and the card's undo / move buttons (X-Resume-Client: coach-sort)
const sortClient = (req) => String(req.get("x-resume-client") || "").toLowerCase().split(/[\s,]+/).includes("coach-sort");
const ctxOf = (req) => ({ v3: v3For(req), v4: v4Client(req), sort: sortClient(req) });

router.post("/coach", ...COACH, limit, handle(async (req, res) => res.json({ success: true, data: await coach.coach(req.body || {}) })));
router.post("/check", ...COACH, limit, handle(async (req, res) => {
  const { field, text, current } = req.body || {};
  if (!["bullet", "summary", "title", "email", "phone", "linkedin"].includes(field)) return fail(res, 400, "BAD_FIELD", "field: bullet | summary | title | email | phone | linkedin");
  res.json({ success: true, data: await coach.check({ field, text, current: !!current, userId: String(req.userId) }) });
}));
router.post("/autofix", ...COACH, limit, handle(async (req, res) => {
  const id = req.body?.resumeId;
  if (!isId(id)) return fail(res, 400, "BAD_ID", "resumeId required");
  const resume = await require("../models/Resume").findOne({ _id: id, user: req.userId }).lean();
  if (!resume) return fail(res, 404, "NOT_FOUND", "resume not found");
  res.json({ success: true, data: coach.autofix(resume) });
}));

// resume full fix: the chat interview (its AI calls share resume_ai like every other coach call)
const TOPIC = /^[a-z_]{1,40}$/;
router.get("/chat/:resumeId", ...COACH, handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  const topic = TOPIC.test(String(req.query.topic || "")) ? String(req.query.topic) : null;
  res.json({ success: true, data: await chat.start(req.userId, req.params.resumeId, { topic, entryId: isId(req.query.entryId) ? req.query.entryId : null, alt: req.query.alt === "1" || req.query.alt === "true", review: req.query.review === "1" }, ctxOf(req)) });
}));
router.post("/chat/:resumeId", ...COACH, limit, handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  res.json({ success: true, data: await chat.say(req.userId, req.params.resumeId, typeof req.body?.text === "string" ? req.body.text : "", ctxOf(req)) });
}));
router.post("/chat/:resumeId/keep", ...COACH, handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  const { entryId, lines, originals, kind } = req.body || {};
  if (entryId != null && !isId(entryId)) return fail(res, 400, "BAD_ID", "entryId");
  res.json({ success: true, data: await chat.keep(req.userId, req.params.resumeId, { entryId, lines: Array.isArray(lines) ? lines : [], originals, kind: kind === "summary" ? "summary" : undefined }, ctxOf(req)) });
}));
// coach fix: a saved entry moved to another section (to: projects | experience | activities | volunteering |
// certifications | awards | education) or deleted (to: "delete"), from the chat's cards
const MOVE_TO = ["projects", "experience", "workExperience", "activities", "volunteering", "certifications", "awards", "education", "delete"];
const moveBody = (req, res) => {
  const { field, entryId, to } = req.body || {};
  if (!isId(entryId)) { fail(res, 400, "BAD_ID", "entryId"); return null; }
  if (!MOVE_TO.includes(String(to)) || !MOVE_TO.includes(String(field)) || field === "delete") { fail(res, 400, "BAD_SECTION", "pick a section"); return null; }
  return { field: String(field), entryId: String(entryId), to: String(to) };
};
router.post("/chat/:resumeId/move", ...COACH, handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  const b = moveBody(req, res);
  if (!b) return undefined;
  try { res.json({ success: true, data: await chat.move(req.userId, req.params.resumeId, b, ctxOf(req)) }); }
  catch (e) { if (e instanceof require("../services/resumeMove").MoveError) return fail(res, e.status, e.code, e.message); throw e; }
}));
// the builder's "move to another section" on any entry (old ones too): the resume and its V4 score, no chat
router.post("/move/:resumeId", auth, gate("resumeV2"), handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  const b = moveBody(req, res);
  if (!b) return undefined;
  const Resume = require("../models/Resume");
  const doc = await Resume.findOne({ _id: req.params.resumeId, user: req.userId });
  if (!doc) return fail(res, 404, "NOT_FOUND", "resume not found");
  const M = require("../services/resumeMove");
  let r;
  try { r = M.moveEntry(doc, b.field, b.entryId, b.to); } catch (e) { if (e instanceof M.MoveError) return fail(res, e.status, e.code, e.message); throw e; }
  await doc.save();
  const plain = JSON.parse(JSON.stringify(doc.toObject()));
  const { scoreV4 } = require("../utils/resumeScoreV4");
  res.json({ success: true, data: { resume: plain, moved: r.deleted ? null : { field: r.field, entryId: String(r.entry._id) }, deleted: !!r.deleted, v4: scoreV4(plain) } });
}));
// coach polish: the one-tap fixes with no AI: merge a pair told twice, or write names with capitals. The resume and its V4
// score come back (the score updates straight away). Nothing changes until the student taps the fix.
//   POST /tidy/:resumeId { action: "merge", field, ids: [keep, other] } | { action: "case" }
router.post("/tidy/:resumeId", auth, gate("resumeV2"), handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  const b = req.body || {};
  if (b.action !== "merge" && b.action !== "case") return fail(res, 400, "BAD_ACTION", "merge or case");
  if (b.action === "merge" && !(Array.isArray(b.ids) && b.ids.length === 2 && b.ids.every(isId))) return fail(res, 400, "BAD_ID", "two entry ids");
  const doc = await require("../models/Resume").findOne({ _id: req.params.resumeId, user: req.userId });
  if (!doc) return fail(res, 404, "NOT_FOUND", "resume not found");
  const T = require("../services/resumeTidy");
  let r;
  try { r = b.action === "merge" ? T.mergePair(doc, String(b.field || ""), b.ids) : T.tidyCase(doc); } catch (e) { if (e instanceof T.TidyError) return fail(res, e.status, e.code, e.message); throw e; }
  await doc.save();
  const plain = JSON.parse(JSON.stringify(doc.toObject()));
  res.json({ success: true, data: { resume: plain, done: r, v4: require("../utils/resumeScoreV4").scoreV4(plain) } });
}));

router.post("/chat/:resumeId/next", ...COACH, handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  res.json({ success: true, data: await chat.next(req.userId, req.params.resumeId, ctxOf(req)) });
}));

// coach v3: the recruiter-style score of one resume (resumeQualityV3; V2 stays resume.strength for older apps). The
// spelling is the cached AI check of the resume text (one call per new text, capped per user per day; offline list
// only over the cap or when the AI is down); the result is also stored on resume.quality.
const v3Gate = (req, res, next) => (v3Client(req) ? next() : fail(res, 404, "NOT_FOUND", "not found"));
router.get("/quality/:resumeId", auth, gate("resumeV2", "resumeCoach", "resumeCoachV3"), v3Gate, perUser("resume_quality"), handle(async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  const Resume = require("../models/Resume");
  const doc = await Resume.findOne({ _id: req.params.resumeId, user: req.userId });
  if (!doc) return fail(res, 404, "NOT_FOUND", "resume not found");
  const plain = JSON.parse(JSON.stringify(doc.toObject()));
  const { resumeQualityV3, spellingText } = require("../utils/resumeQualityV3");
  const spelling = await coach.spelling(spellingText(plain), { userId: String(req.userId) });
  const page = (Resume.strengthNow(doc).sections || []).find((s) => s.key === "page");
  const { allFlags, ...q } = resumeQualityV3(plain, { pageGot: page ? page.got : 0, spelling });
  await Resume.updateOne({ _id: doc._id, user: req.userId }, { $set: { quality: require("../services/resumeChatV3").storedQuality(q) } });
  res.json({ success: true, data: { ...q, spelling } });
}));

// coach v4 (flag resumeCoachV4): "improve with AI" in the builder (services/resumeAssist.js). Students: the hidden
// abuse guard only (feat/coach-limits, utils/coachLimits.js); admins: their day (assistBudget, RATE_LIMIT_RESUME_ASSIST_DAY_MAX,
// default 30) and the hourly resume_ai, as before.
//   POST /assist/bullets { notes, section, title, role, exclude[] } → { options: [3], placeholders }
//   POST /assist/summary { resumeId, role? }                        → { options: [2] }
//   POST /assist/skills  { resumeId, role?, exclude[] }             → { suggestions, items: [{ name, group, why }], groups, ai, more }
//                        10–15, ranked by the profile; the kit, the entries and the field even without AI
// The AI down, slow or over the day's cap: a friendly message (503 AI_UNAVAILABLE / 429 AI_DAILY_LIMIT) and the
// student carries on by hand. Logs: counts and error types only.
const assist = require("../services/resumeAssist");
const ASSIST = [auth, gate("resumeV2", "resumeCoach", "resumeCoachV4"), limit];
const AI_DOWN = "AI help isn't available right now. You can keep writing yourself and try again in a minute.";
const AI_DAY = "you've used today's AI suggestions. they come back tomorrow; you can keep writing yourself.";
const keySet = () => !!String(process.env.OPENAI_API_KEY || "").trim();
const takeAssist = (req) => require("../utils/userRateLimit").assistBudget.take(String(req.userId));
const assistRun = (kind, fn) => async (req, res) => {
  try {
    if (!keySet()) return fail(res, 503, "AI_UNAVAILABLE", AI_DOWN);
    if (CL.forAdmin(req) && !(await takeAssist(req))) return fail(res, 429, "AI_DAILY_LIMIT", AI_DAY); // admins only (today's cap)
    res.json({ success: true, data: await fn(req) });
  } catch (e) {
    if (e instanceof assist.AssistError) return fail(res, e.status, e.code, e.message);
    console.warn(`[resume-assist] ${kind} failed=1 type=${(e && e.name) || "Error"}`);
    return fail(res, 503, "AI_UNAVAILABLE", AI_DOWN);
  }
};
const ownResume = async (req) => {
  const id = req.body?.resumeId;
  if (!isId(id)) throw new assist.AssistError(400, "BAD_ID", "resumeId required");
  const doc = await require("../models/Resume").findOne({ _id: id, user: req.userId }).lean();
  if (!doc) throw new assist.AssistError(404, "NOT_FOUND", "resume not found");
  return doc;
};
const SECTIONS = ["experience", "projects", "activities"];
// fix/coach-input: the builder's "tap to translate" (a field typed in Urdu / Sindhi / Roman Urdu) → { text } in English
router.post("/translate", auth, gate("resumeV2"), limit, async (req, res) => {
  const text = typeof (req.body && req.body.text) === "string" ? req.body.text.slice(0, 1500) : "";
  if (!text.trim()) return fail(res, 400, "NO_TEXT", "nothing to translate");
  if (!keySet()) return fail(res, 503, "AI_UNAVAILABLE", require("../utils/resumeEnglish").NOT_ENGLISH_MESSAGE);
  try {
    res.json({ success: true, data: { text: await require("../services/resumeEnglishGuard").translateOne(text, { userId: String(req.userId) }) } });
  } catch (e) {
    console.warn(`[resume-translate] failed=1 type=${(e && e.name) || "Error"}`);
    return fail(res, 503, "NOT_ENGLISH", require("../utils/resumeEnglish").NOT_ENGLISH_MESSAGE);
  }
});
router.post("/assist/bullets", ...ASSIST, assistRun("bullets", async (req) => {
  const b = req.body || {};
  return assist.bullets({ notes: b.notes, section: SECTIONS.includes(b.section) ? b.section : "experience", title: b.title, role: b.role, exclude: Array.isArray(b.exclude) ? b.exclude : [] });
}));
// coach polish: "make this professional" on one saved entry: 2–4 lines from its own words (what was built, the tools,
// their part, a result only if they gave one, else [X]). The app shows them in the editable card before saving.
//   POST /assist/entry { resumeId, field, entryId, role? } → { lines: [2–4], placeholders }
router.post("/assist/entry", ...ASSIST, assistRun("entry", async (req) => assist.entry({ resume: await ownResume(req), field: req.body?.field, entryId: req.body?.entryId, role: req.body?.role })));
router.post("/assist/summary", ...ASSIST, assistRun("summary", async (req) => assist.summary({ resume: await ownResume(req), role: req.body?.role })));
// skills: the role kit needs no AI, so the chips come back even when the AI can't help (ai: false + message)
router.post("/assist/skills", ...ASSIST, async (req, res) => {
  try {
    const resume = await ownResume(req);
    const role = req.body?.role;
    const exclude = Array.isArray(req.body?.exclude) ? req.body.exclude.slice(0, 60) : []; // "more": the chips already shown
    if (!keySet() || (CL.forAdmin(req) && !(await takeAssist(req)))) {
      const kitOnly = await assist.skills({ resume, role, noAi: true, exclude });
      return res.json({ success: true, data: { ...kitOnly, ai: false, message: keySet() ? AI_DAY : AI_DOWN } });
    }
    const out = await assist.skills({ resume, role, exclude });
    res.json({ success: true, data: out.ai ? out : { ...out, message: AI_DOWN } });
  } catch (e) {
    if (e instanceof assist.AssistError) return fail(res, e.status, e.code, e.message);
    console.warn(`[resume-assist] skills failed=1 type=${(e && e.name) || "Error"}`);
    return fail(res, 503, "AI_UNAVAILABLE", AI_DOWN);
  }
});

// feat/coach-agent (flag coachAgent, under resumeV2 + resumeCoach; off: 404 and the app keeps the current coach):
// the AI coach that edits the resume with tools (services/coachAgent). No current step: where things go is decided by
// meaning. One message = one agent turn (students: the hidden guard; admins: RATE_LIMIT_COACH_AGENT_DAY_MAX, default 25); taps
// on its buttons (job / project, delete confirm, skill chips) need no AI and are free.
//   GET  /agent/:resumeId                                   → { messages, buttons, working, resume, v4 }
//   POST /agent/:resumeId  { text, input: text | voice }     → { messages, changes, buttons, turn, working, resume, v4 }
//                          { choice: { id, value } } | { skill }
//   POST /agent/:resumeId/undo { turn, force? }             → that turn put back (409 CHANGED if edited since)
//   POST /agent/:resumeId/edit { field, entryId, title?, bullets? } → the student's own edit from the changes card
const agent = require("../services/coachAgent");
// feat/coach-v2-rollout: the agent only for an app that says coach-chat-v2 (admins: any app, as today); any other app
// gets 404 here, as with the flag off, and keeps the pre-agent coach (utils/coachV2Client.js agentClient)
const agentApp = (req, res, next) => (require("../utils/coachV2Client").agentClient(req, req.userRole || "student") ? next() : fail(res, 404, "NOT_FOUND", "not found"));
const AGENT = [auth, gate("resumeV2", "resumeCoach", "coachAgent"), agentApp];
const AGENT_DAY = "you've used today's coach turns. you can still edit in the builder, and the coach is back tomorrow.";
const agentRun = (fn) => async (req, res) => {
  if (!isId(req.params.resumeId)) return fail(res, 400, "BAD_ID", "resumeId required");
  try { res.json({ success: true, data: await fn(req, res) }); } catch (e) {
    if (res.headersSent) return undefined;
    if (e instanceof agent.AgentError) return res.status(e.status).json({ success: false, code: e.code, message: e.message, error: e.message, ...(e.fallback ? { fallback: true } : {}), ...(e.suggestion ? { suggestion: e.suggestion } : {}) });
    console.warn(`[coach-agent] route failed=1 type=${(e && e.name) || "Error"}`);
    return fail(res, 503, "AI_UNAVAILABLE", "the coach couldn't answer right now. try again in a moment.");
  }
};
// coach chat v2 (flag coachChatV2 on top of coachAgent): the reply in the student's language, suggestions saved only
// when the student taps (POST /agent/:resumeId/confirm { accept: [itemId], reject: [itemId] }). Off: as before.
// feat/coach-v2-rollout: and only for an app that can show it (X-Resume-Client: … coach-chat-v2, utils/coachV2Client.js);
// any other app keeps the old coach even with the flag on. strict = the resume standard on the agent's saves (v2 only).
const { v2Client } = require("../utils/coachV2Client");
const chatV2 = (req) => v2Client(req) && on("coachChatV2", req);
const v2Only = (req, res, next) => (v2Client(req) ? next() : fail(res, 404, "NOT_FOUND", "not found"));
router.get("/agent/:resumeId", ...AGENT, agentRun((req) => agent.start(req.userId, req.params.resumeId, { v2: chatV2(req) })));
router.post("/agent/:resumeId", ...AGENT, async (req, res, next) => {
  const b = req.body || {};
  if (b.choice || b.skill) return next(); // taps: no AI, no limit
  return limit(req, res, next);
}, agentRun(async (req) => {
  const b = req.body || {};
  if (b.choice && typeof b.choice === "object") return agent.choose(req.userId, req.params.resumeId, { id: String(b.choice.id || ""), value: String(b.choice.value || "") }, { strict: chatV2(req) });
  if (typeof b.skill === "string" && b.skill.trim()) return agent.skill(req.userId, req.params.resumeId, b.skill.slice(0, 40), { strict: chatV2(req) });
  const text = typeof b.text === "string" ? b.text.slice(0, 1500) : "";
  if (!text.trim()) throw new agent.AgentError(400, "NO_TEXT", "type or say something first.");
  const v2 = chatV2(req);
  const skip = v2 && require("../services/coachAgent/chatV2").isSkip(text); // "skip" needs no AI and is never refused
  if (!skip && !keySet()) throw new agent.AgentError(503, "AI_UNAVAILABLE", "the coach isn't available right now. you can edit in the builder.");
  if (!skip && CL.forAdmin(req) && !(await require("../utils/userRateLimit").agentBudget.take(String(req.userId)))) throw new agent.AgentError(429, "AGENT_DAILY_LIMIT", AGENT_DAY); // admins only
  return agent.say(req.userId, req.params.resumeId, { text, input: b.input === "voice" ? "voice" : "text", v2 });
}));
router.post("/agent/:resumeId/confirm", auth, gate("resumeV2", "resumeCoach", "coachAgent", "coachChatV2"), agentApp, v2Only, agentRun((req) => {
  const b = req.body || {};
  const ids = (v) => (Array.isArray(v) ? v.slice(0, 20).map((x) => String(x).slice(0, 12)) : []);
  // Batch 4: replace { itemId: "skill on the resume" } = the student picked "replace weakest" at the 15-skill cap
  const replace = b.replace && typeof b.replace === "object" && !Array.isArray(b.replace) ? Object.fromEntries(Object.entries(b.replace).slice(0, 5).filter(([, v]) => typeof v === "string").map(([k, v]) => [String(k).slice(0, 12), v.slice(0, 60)])) : {};
  return agent.confirm(req.userId, req.params.resumeId, { accept: ids(b.accept), reject: ids(b.reject), replace });
}));
router.post("/agent/:resumeId/undo", ...AGENT, agentRun((req) => agent.undo(req.userId, req.params.resumeId, { turn: Number(req.body && req.body.turn), force: !!(req.body && req.body.force), strict: chatV2(req) })));
router.post("/agent/:resumeId/edit", ...AGENT, agentRun((req) => {
  const b = req.body || {};
  if (!isId(b.entryId)) throw new agent.AgentError(400, "BAD_ID", "entryId");
  return agent.edit(req.userId, req.params.resumeId, { field: String(b.field || ""), entryId: String(b.entryId), title: typeof b.title === "string" ? b.title : undefined, bullets: Array.isArray(b.bullets) ? b.bullets.slice(0, 6).map(String) : undefined, strict: chatV2(req) });
}));

const audio = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single("audio");
// coach input (owner, 22 Dec): lang (en / ur / sd, from the app's chip) picks the language and script; voice has its
// own daily cap for admins (RATE_LIMIT_TRANSCRIBE_DAY_MAX, default 40; students: the hidden guard). Up to 60 s. The
// audio is only in memory and is never stored; the text is sent back and never stored or logged (errors: name only).
const VOICE_DAY = "you've used today's voice answers. you can still type, and voice is back tomorrow.";
router.post("/transcribe", auth, gate("resumeV2", "resumeSpeak"), (req, res, next) => audio(req, res, (err) => (err ? fail(res, 413, "TOO_LONG", "keep it under a minute.") : next())), CL.coachGuard("voice"), async (req, res) => {
  try {
    const seconds = Number(req.body?.seconds);
    if (Number.isFinite(seconds) && seconds > 60) return fail(res, 413, "TOO_LONG", "keep it under a minute.");
    const raw = req.body?.lang;
    if (raw != null && raw !== "" && !require("../utils/voiceScript").langOf(raw)) return fail(res, 400, "BAD_LANG", "lang is en, ur or sd");
    if (!req.file?.buffer?.length) return fail(res, 400, "NO_AUDIO", "nothing was recorded. tap the mic and talk.");
    if (!keySet()) return fail(res, 503, "AI_UNAVAILABLE", "voice isn't available right now. you can type your answer.");
    if (CL.forAdmin(req) && !(await require("../utils/userRateLimit").transcribeBudget.take(String(req.userId)))) return fail(res, 429, "VOICE_DAILY_LIMIT", VOICE_DAY); // admins only
    // coachChatV2 (Batch 3): one mic and no language from the app → the language is detected and the answer says how
    // sure it is ({ text, language, confident }). A language sent (an app before this) or the flag off: as before.
    const auto = (raw == null || raw === "") && chatV2(req);
    const out = auto ? await coach.transcribeAuto(req.file.buffer, req.file.mimetype || "audio/m4a") : await coach.transcribe(req.file.buffer, req.file.mimetype || "audio/m4a", raw);
    res.json({ success: true, data: out });
  } catch (e) {
    if (e instanceof coach.CoachError) return fail(res, e.status, e.code, e.message);
    console.warn(`[resume-voice] failed=1 type=${(e && e.name) || "Error"}`);
    return fail(res, 503, "AI_UNAVAILABLE", "couldn't turn that into text. try again or type it.");
  }
});

module.exports = router;
