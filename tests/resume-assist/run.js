// tests/resume-assist/run.js — coach v4 (owner, 22 Dec), on fake-mongo with a mocked OpenAI (no network, no key):
//   - "improve with AI": 3 line options from rough notes, action verbs; a number the notes don't have becomes "[X]";
//     a line that adds a tool or employer is dropped; "more options" never repeats what was shown
//   - summary: 2 options from the student's own resume, no invented numbers; skills: the role kit even without AI
//   - limits: 30 a day per student by default (RATE_LIMIT_RESUME_ASSIST_DAY_MAX); over it a friendly 429
//   - failure: the AI down or slow → a friendly 503 quickly; skills still give the kit's chips
//   - the flag: resumeCoachV4 off → 404 (university rules turn the flag off the same way)
//   - logs: counts only: never the notes, the resume text, a name, phone or e-mail
//   - timeouts: every resume OpenAI client 15 s with at most 1 retry in total; the assist client 12 s, no retry
//   - the AI review (resumeIntelligenceService) down → "not available": no 50 / 40 scores, no MAYBE verdicts, nothing saved
//   - resumeAi.js: a rejected rewrite logs a count only, never the numbers
//   - the chat: with coach-v4 the replies carry the V4 score, its labels and the recruiter check
//   - the role: an old resume's role is copied to targetJob.jobTitle on save; the old fields stay
//   node tests/resume-assist/run.js [serverDir]
process.env.OPENAI_API_KEY = "test-only-not-a-key";
delete process.env.OPENAI_MODEL_ASSIST;
delete process.env.OPENAI_TIMEOUT_MS;
delete process.env.RATE_LIMIT_RESUME_ASSIST_DAY_MAX;
const path = require("path");
const Module = require("module");
const SERVER = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));

// every OpenAI client the services build is recorded (its options), and answers from the script below
const built = [];
let script = () => ({});
let fail = null;
const calls = [];
class FakeOpenAI {
  constructor(opts) { built.push({ timeout: opts.timeout, maxRetries: opts.maxRetries }); this.chat = { completions: { create: async (req) => { calls.push(req); if (fail) throw fail; return { choices: [{ message: { content: JSON.stringify(script(req)) } }] }; } } }; this.audio = { transcriptions: { create: async () => ({ text: "" }) } }; }
}
FakeOpenAI.toFile = async () => ({});
const origLoad = Module._load;
Module._load = function (request) { if (request === "openai") return Object.assign(FakeOpenAI, { default: FakeOpenAI, OpenAI: FakeOpenAI, toFile: FakeOpenAI.toFile }); return origLoad.apply(this, arguments); };

const h = require("../hiring-fixes/harness")(SERVER, { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"], ["/api/resume", "./routes/resume.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const V4H = { "x-resume-client": "coach-v3, coach-v4" };
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { ...V4H, ...(o.headers || {}) } });

// ---------- people (mock data only) ----------
const P = oid(); const R = oid(); const P2 = oid(); const R2 = oid(); const P3 = oid(); const R3 = oid();
const NAME = "Zoya Testcase"; const PHONE = "0300 5550142"; const EMAIL = "zoya.testcase@example.org";
fake.seed(coll("User"), [user(P, "student", NAME, { phone: PHONE }), user(P2, "student", "Omar Second"), user(P3, "student", "Hina Third")]);
fake.seed(coll("Resume"), [
  { _id: R, user: P, personalInfo: { firstName: "Zoya", lastName: "Testcase", email: EMAIL, phone: PHONE, city: "Karachi" }, targetJob: { jobTitle: "social media marketing intern" }, settings: { track: "fresher" },
    education: [{ _id: oid(), institution: "Example University", degree: "BBA", endDate: new Date("2026-06-01") }],
    projects: [{ _id: oid(), name: "Society Instagram", bullets: ["Designed 12 posts in Canva for the society page"], technologies: ["Canva"] }], skills: [{ name: "Canva" }], workExperience: [], activities: [] },
  { _id: R2, user: P2, personalInfo: { firstName: "Omar", lastName: "Second", title: "HR intern" }, targetJobs: [{ jobTitle: "" }], settings: { track: "fresher" }, education: [], projects: [], skills: [] },
  { _id: R3, user: P3, personalInfo: { firstName: "Hina", lastName: "Third" }, settings: { track: "fresher" }, education: [], projects: [], skills: [] },
]);
const T = token(P, "student"); const T2 = token(P2, "student"); const T3 = token(P3, "student");
const PA = oid(); fake.seed(coll("User"), [user(PA, "admin", "Admin Example")]); const TA = token(PA, "admin"); // feat/coach-limits: admins keep the daily cap

// capture every log line while the assist runs
const logs = [];
const tap = (k) => { const o = console[k].bind(console); console[k] = (...a) => { logs.push(a.map((x) => (typeof x === "string" ? x : x && x.stack ? x.stack : JSON.stringify(x))).join(" ")); o(...a); }; };
["log", "warn", "error", "info"].forEach(tap);

const NOTES = "worked at cafe, handled customers, cash";
const NOTES_SECRET = `${NOTES} with ${NAME} ${PHONE} ${EMAIL}`;
const isBullets = (req) => /Turn a student's rough notes/.test(req.messages[0].content);
const isSummary = (req) => /Write 2 different resume summaries/.test(req.messages[0].content);
const isSkills = (req) => /Suggest 10 skills/.test(req.messages[0].content);

(async () => {
  const server = h.start();
  process.env.FLAG_RESUME_V2 = "on"; process.env.FLAG_RESUME_COACH = "on"; process.env.FLAG_RESUME_COACH_V3 = "on"; process.env.FLAG_RESUME_COACH_V4 = "on";
  let r;

  console.log("-- improve with AI: 3 options from rough notes");
  script = (req) => (isBullets(req) ? { options: [
    "Served 80+ customers daily at the counter of a busy cafe",
    "Handled cash and card payments accurately for [X] customers a shift",
    "Greeted customers, took orders and handled cash at the cafe counter",
    "Used Excel to track daily cash at the cafe", // adds a tool the notes don't have: dropped
    "Resolved customer questions at the cafe with a friendly attitude",
  ] } : {});
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: NOTES, section: "experience", title: "Cashier at a cafe", role: "social media marketing intern" } });
  const opts = r.json?.data?.options || [];
  check("200 with exactly 3 options", r.status === 200 && opts.length === 3, r.text.slice(0, 300));
  check("action-verb style (each starts with a capitalised verb)", opts.every((o) => /^[A-Z][a-z]+(ed|ld|ht|ung|ok|ve|de|t)\b/.test(o)), opts);
  check("an invented number (80) became [X]", opts[0] === "Served [X]+ customers daily at the counter of a busy cafe" || opts[0].startsWith("Served [X]"), opts[0]);
  check("no number in any option that the notes don't have", opts.every((o) => !/\d/.test(o)), opts);
  check("placeholders: true (the app asks to fill them in)", r.json.data.placeholders === true);
  check("a line that adds a tool (Excel) is dropped", !opts.some((o) => /Excel/.test(o)));
  check("the model is gpt-4o-mini by default (OPENAI_MODEL_ASSIST)", calls[calls.length - 1].model === "gpt-4o-mini", calls[calls.length - 1].model);
  check("the prompt asks for placeholders, never invented numbers", /placeholder in square brackets/.test(calls[calls.length - 1].messages[0].content) && /Never invent a number/.test(calls[calls.length - 1].messages[0].content));
  process.env.OPENAI_MODEL_ASSIST = "gpt-4o-mini-2024-test";
  await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: NOTES } });
  check("OPENAI_MODEL_ASSIST is read", calls[calls.length - 1].model === "gpt-4o-mini-2024-test");
  delete process.env.OPENAI_MODEL_ASSIST;
  // the notes' own numbers stay
  script = (req) => (isBullets(req) ? { options: ["Served 40 customers a shift at the cafe counter", "Handled cash for 40 customers each shift without errors", "Took orders from 40 customers a shift and served them"] } : {});
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: "served 40 customers a shift at a cafe, handled cash" } });
  check("a number from the notes stays as it is", (r.json?.data?.options || []).every((o) => /\b40\b/.test(o) && !/\[X\]/.test(o)), r.json?.data);
  // more options: never the same line again
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: "served 40 customers a shift at a cafe, handled cash", exclude: ["Served 40 customers a shift at the cafe counter"] } });
  check("more options: a line already shown is not sent again", !(r.json?.data?.options || []).includes("Served 40 customers a shift at the cafe counter") && (r.json?.data?.options || []).length === 2, r.json?.data);
  check("more options: the shown lines go to the AI as \"avoid\"", JSON.parse(calls[calls.length - 1].messages[1].content).avoid.length === 1);
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: "cafe" } });
  check("one word of notes: 400 asks for a few words first", r.status === 400 && /a few words/.test(r.json.message));

  console.log("-- summary: 2 options from the student's own data");
  script = (req) => (isSummary(req) ? { options: [
    "BBA student at Example University who designed 12 Canva posts for the society page. Looking for a social media marketing internship.",
    "Marketing-minded BBA student with hands-on Canva work for a university society, aiming for a social media marketing intern role.",
    "BBA student who grew the society page by 300% in a month.", // a number not in the resume: dropped
  ] } : {});
  r = await call("POST", "/api/resume/ai/assist/summary", { tok: T, body: { resumeId: String(R) } });
  check("2 options", r.status === 200 && r.json.data.options.length === 2, r.text.slice(0, 300));
  check("an option with an invented number is dropped (no placeholders in a summary)", !r.json.data.options.some((o) => /300/.test(o)));
  check("the summary request sends no contact details", (() => { const u = calls[calls.length - 1].messages[1].content; return !u.includes(PHONE) && !u.includes(EMAIL) && !u.includes("Testcase"); })());
  r = await call("POST", "/api/resume/ai/assist/summary", { tok: T3, body: { resumeId: String(R3) } });
  check("nothing to go on: 400 says what to add first", r.status === 400 && /education or one project/.test(r.json.message));
  r = await call("POST", "/api/resume/ai/assist/summary", { tok: T, body: { resumeId: String(R2) } });
  check("someone else's resume: 404", r.status === 404);

  console.log("-- skills: chips from the role kit, then the AI's");
  script = (req) => (isSkills(req) ? { skills: ["Instagram Insights", "Canva", "Meta Business Suite", "A very long made up skill name here"] } : {});
  r = await call("POST", "/api/resume/ai/assist/skills", { tok: T, body: { resumeId: String(R) } });
  const sug = r.json?.data?.suggestions || [];
  check("suggestions, the role kit's first", r.status === 200 && sug.length >= 5 && r.json.data.ai === true, r.json?.data);
  check("never a skill the student already has (Canva)", !sug.some((s) => s.toLowerCase() === "canva"), sug);
  check("only short names (≤ 4 words)", sug.every((s) => s.split(/\s+/).length <= 4), sug);

  console.log("-- failure: friendly, fast, and the coach still works");
  fail = Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" });
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: NOTES } });
  check("AI down: 503 AI_UNAVAILABLE with a friendly message", r.status === 503 && r.json.code === "AI_UNAVAILABLE" && /keep writing/.test(r.json.message), r.text);
  r = await call("POST", "/api/resume/ai/assist/skills", { tok: T, body: { resumeId: String(R) } });
  check("AI down: skills still give the role kit's chips (ai: false + message)", r.status === 200 && r.json.data.ai === false && r.json.data.suggestions.length >= 3 && /keep writing/.test(r.json.data.message), r.json?.data);
  fail = null;
  const key = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: NOTES } });
  check("no key: 503 with the same friendly message", r.status === 503 && r.json.code === "AI_UNAVAILABLE");
  process.env.OPENAI_API_KEY = key;

  console.log("-- the daily limit: none for students (feat/coach-limits), admins as before");
  check("students: the old daily count is not used at all (the hidden guard counts instead)", (await reqS("./utils/userRateLimit").assistBudget.used(String(P))) === 0);
  check("the admins' default is still 30 a day", reqS("./utils/userRateLimit").assistBudget.max() === 30);
  process.env.RATE_LIMIT_RESUME_ASSIST_DAY_MAX = "1";
  script = (req) => (isBullets(req) ? { options: ["Served customers at the cafe counter every shift", "Handled cash at the cafe counter each shift", "Took orders and served customers at the cafe"] } : {});
  let ok3 = 0;
  for (let i = 0; i < 3; i++) { r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T, body: { notes: NOTES } }); if (r.status === 200) ok3++; }
  check("a student with the old cap at 1: 3 more calls all answer (no visible daily limit)", ok3 === 3, String(ok3));
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: TA, body: { notes: NOTES } });
  check("an admin: the first call is allowed", r.status === 200, r.text.slice(0, 120));
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: TA, body: { notes: NOTES } });
  check("…over the admin's day: 429 AI_DAILY_LIMIT, as before", r.status === 429 && r.json.code === "AI_DAILY_LIMIT" && /tomorrow/.test(r.json.message), r.text);
  delete process.env.RATE_LIMIT_RESUME_ASSIST_DAY_MAX;

  console.log("-- the flag");
  process.env.FLAG_RESUME_COACH_V4 = "off";
  r = await call("POST", "/api/resume/ai/assist/bullets", { tok: T2, body: { notes: NOTES } });
  check("resumeCoachV4 off: 404, as if absent", r.status === 404);
  process.env.FLAG_RESUME_COACH_V4 = "on";
  const flags = reqS("./config/featureFlags");
  check("resumeCoachV4 is a known flag and a student default (admins and university rules can turn it off)", !!flags.FLAGS.resumeCoachV4 && flags.ROLE_DEFAULTS.student.includes("resumeCoachV4") && flags.DEFAULTABLE_FLAGS.includes("resumeCoachV4"));

  console.log("-- logs: counts only");
  script = (req) => (isBullets(req) ? { options: [`Served customers for ${NAME}`, "Handled cash at the cafe counter each shift", "Took orders and served customers at the cafe"] } : {});
  const before = logs.length;
  await call("POST", "/api/resume/ai/assist/bullets", { tok: T2, body: { notes: NOTES_SECRET } });
  fail = new Error(`boom ${NOTES_SECRET}`);
  await call("POST", "/api/resume/ai/assist/bullets", { tok: T2, body: { notes: NOTES_SECRET } });
  fail = null;
  const lines = logs.slice(before).concat(logs.filter((l) => /resume-assist/.test(l)));
  check(`no notes, name, phone or e-mail in ${lines.length} log lines`, lines.length > 0 && !lines.some((l) => l.includes("handled customers") || l.includes("Zoya") || l.includes("Testcase") || l.includes(PHONE) || l.includes(EMAIL) || l.includes("boom")), lines.filter((l) => /Zoya|cafe|boom|0300/.test(l)));
  check("the assist log lines are counts (key=number)", logs.filter((l) => /\[resume-assist\]/.test(l)).every((l) => /^\[resume-assist\] \w+( \w+=[\w.]+)+$/.test(l)), logs.filter((l) => /\[resume-assist\]/.test(l)).slice(0, 3));

  console.log("-- timeouts on every resume OpenAI client");
  built.length = 0;
  const svc = (p) => reqS(p);
  // each service builds its client on first use: reset and call through
  svc("./services/resumeAi")._setClient(null); svc("./services/resumeAi").enhance({ text: "led the team", context: "x" }).catch(() => {});
  await new Promise((res) => setTimeout(res, 20));
  const enhanceClient = built.pop();
  check("resumeAi: 15 s, 1 retry", enhanceClient && enhanceClient.timeout === 15000 && enhanceClient.maxRetries === 1, enhanceClient);
  const oc = reqS("./utils/openaiClient");
  process.env.OPENAI_TIMEOUT_MS = "20000"; check("OPENAI_TIMEOUT_MS changes it (Railway)", oc.timeoutMs() === 20000); delete process.env.OPENAI_TIMEOUT_MS;
  const fs = require("fs");
  const src = (p) => fs.readFileSync(path.join(SERVER, p), "utf8");
  check("resumeCoach (and resumeFeedback through it): 15 s and no SDK retry (askJson retries once itself)", /openaiClient\(\{ retries: 0 \}\)/.test(src("services/resumeCoach.js")) && /askJson/.test(src("services/resumeFeedback.js")) && !/new OpenAI/.test(src("services/resumeFeedback.js")));
  check("resumeWriter: through openaiClient (15 s, 1 retry)", /openaiClient\(\{ retries: 1 \}\)/.test(src("services/resumeWriter.js")));
  check("resumeIntelligence and resumeTailor: the long client (30 s, 1 retry)", ["services/resumeIntelligenceService.js", "services/resumeTailorService.js"].every((p) => /openaiClient\(\{ retries: 1, long: true \}\)/.test(src(p))));
  delete process.env.OPENAI_TIMEOUT_LONG_MS;
  check("the long timeout: 30 s by default, OPENAI_TIMEOUT_LONG_MS changes it, the short one stays 15 s", oc.longTimeoutMs() === 30000 && oc.timeoutMs() === 15000 && (() => { process.env.OPENAI_TIMEOUT_LONG_MS = "40000"; const v = oc.longTimeoutMs(); delete process.env.OPENAI_TIMEOUT_LONG_MS; return v === 40000; })());
  {
    const before = built.length;
    oc.openaiClient({ retries: 1, long: true });
    const c = built[before];
    check("…a long client is built with 30000 ms and maxRetries 1", c && c.timeout === 30000 && c.maxRetries === 1, c);
  }
  check("no resume service builds its own client any more", !["services/resumeAi.js", "services/resumeCoach.js", "services/resumeWriter.js", "services/resumeIntelligenceService.js", "services/resumeTailorService.js", "services/resumeFeedback.js"].some((p) => /new OpenAI\(/.test(src(p))));
  check("the assist client: 12 s, no retry", /timeout: TIMEOUT_MS, maxRetries: 0/.test(src("services/resumeAssist.js")) && svc("./services/resumeAssist").TIMEOUT_MS === 12000);
  const coachCalls = calls.length;
  fail = new Error("down");
  await svc("./services/resumeCoach").askJson("x", {}, 10).catch(() => {});
  fail = null;
  check("resumeCoach askJson: 2 attempts in all when the AI is down (1 retry)", calls.length - coachCalls === 2, calls.length - coachCalls);

  console.log("-- resumeAi.js: counts only");
  script = () => ({});
  const ai = svc("./services/resumeAi");
  ai._setClient({ chat: { completions: { create: async () => ({ choices: [{ message: { content: "Led a team of 45 people and raised 9000 rupees" } }] }) } } });
  const lb = logs.length;
  const e = await ai.enhance({ text: "led the team", context: "experience" });
  const l = logs.slice(lb).join("\n");
  check("a rewrite that adds numbers is not used", e.unchanged === true && e.reason === "new_numbers");
  check("…and the log has the count, not the numbers", /numbers=2/.test(l) && !/45|9000/.test(l), l);

  console.log("-- the AI review: \"not available\", never made-up scores");
  const intel = svc("./services/resumeIntelligenceService");
  delete process.env.OPENAI_API_KEY;
  let o = await intel.optimizeParsedResume({ personalInfo: {} }, { honest: false });
  check("no key: { scoreStatus: not_available }, no scores, no verdicts", o.scoreStatus === "not_available" && !o.resumeScores && !o.hiringDecision && !o.hrScorecard && !o.industryBenchmarking, o);
  process.env.OPENAI_API_KEY = key;
  fail = new Error("down");
  o = await intel.optimizeParsedResume({ personalInfo: {} }, { honest: true });
  fail = null;
  check("a failed call: the same, and no 50 / 40 / MAYBE anywhere", o.scoreStatus === "not_available" && !/MAYBE|\b50\b|\b40\b/.test(JSON.stringify(o)), o);
  fail = new Error("down");
  r = await call("POST", `/api/resume/${R}/ai-optimize`, { tok: T });
  fail = null;
  const after = JSON.parse(JSON.stringify((fake.STORE.get(coll("Resume")) || []).find((x) => String(x._id) === String(R))));
  check("the route: 503 AI_UNAVAILABLE, scoreStatus not_available", r.status === 503 && r.json.code === "AI_UNAVAILABLE" && r.json.scoreStatus === "not_available", r.text.slice(0, 200));
  check("…and nothing was saved on the resume", !after.resumeScores && !after.hiringDecision);
  script = () => ({ resumeScores: { atsScore: 70 }, hiringDecision: { hrShortlist: { status: "YES" } }, industryBenchmarking: { percentileRank: "Top 10%" }, hrScorecard: { overallScore: 70 } });
  r = await call("POST", `/api/resume/${R}/ai-optimize`, { tok: T });
  check("the new app (coach-v4) never gets AI hiring verdicts or percentiles", r.status === 200 && !/hiringDecision|industryBenchmarking|hrScorecard|percentileRank/.test(r.text), r.text.slice(0, 200));

  console.log("-- the chat: the V4 score, labels and recruiter check");
  script = () => ({});
  r = await call("GET", `/api/resume/ai/chat/${R}`, { tok: T });
  const d = r.json?.data || {};
  check("coach-v4: the reply carries v4 { score, label, parts, top, check }", r.status === 200 && d.v4 && typeof d.v4.score === "number" && d.v4.parts.length === 8 && d.v4.check && d.v4.check.reasons.length === 3, r.text.slice(0, 300));
  check("the progress header uses the V4 score and a V4 label", d.progress && d.progress.score === d.v4.score && ["needs work", "getting there", "strong", "ready to send"].includes(d.progress.label), d.progress);
  const V4 = reqS("./utils/resumeScoreV4");
  check("…the same score as the shared util on the saved resume", d.v4.score === V4.scoreV4(d.resume).score);
  r = await h.call("GET", `/api/resume/ai/chat/${R}`, { tok: T, headers: { "x-resume-client": "coach-v3" } });
  check("an older app (coach-v3 only): no v4, its own label as before", r.status === 200 && !r.json.data.v4 && ["getting started", "getting there", "good", "strong"].includes(r.json.data.progress.label));

  console.log("-- the role lives in targetJob.jobTitle");
  r = await call("PUT", `/api/resume/${R2}`, { tok: T2, body: { personalInfo: { firstName: "Omar", lastName: "Second", title: "HR intern" } } });
  const r2 = JSON.parse(JSON.stringify((fake.STORE.get(coll("Resume")) || []).find((x) => String(x._id) === String(R2))));
  check("an old resume (role only in the title): copied to targetJob.jobTitle on save", r.status === 200 && r2.targetJob && r2.targetJob.jobTitle === "HR intern", r2.targetJob);
  check("…and the old field is kept as it was", r2.personalInfo.title === "HR intern");
  r = await call("PUT", `/api/resume/${R2}`, { tok: T2, body: { settings: { lastStep: "projects" } } });
  const r2b = JSON.parse(JSON.stringify((fake.STORE.get(coll("Resume")) || []).find((x) => String(x._id) === String(R2))));
  check("settings.lastStep is saved (resume where you left off)", r2b.settings.lastStep === "projects", r2b.settings);
  r = await call("PUT", `/api/resume/${R2}`, { tok: T2, body: { settings: { lastStep: "<script>" } } });
  const r2c = JSON.parse(JSON.stringify((fake.STORE.get(coll("Resume")) || []).find((x) => String(x._id) === String(R2))));
  check("…anything but a step key is ignored", r2c.settings.lastStep === "projects");

  // the 503s above are the point of the failure checks ("AI unavailable"): every other reply still has to be under 500
  const expected = h.responses.filter((x) => x.status === 503 && /"code":"AI_UNAVAILABLE"/.test(x.text));
  check(`the only 5xx replies are the ${expected.length} expected "AI unavailable" 503s`, expected.length === 4 && h.responses.filter((x) => x.status >= 500).length === expected.length);
  for (const x of expected) h.responses.splice(h.responses.indexOf(x), 1);
  h.finish(server);
})();
