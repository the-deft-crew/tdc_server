// Coach input (22 Dec): voice in the right language and script, its own daily cap, nothing kept; Urdu-script,
// Sindhi-script and Roman Urdu answers understood by the chat, the resume always in English.
//   1. utils/voiceScript: en / ur / sd only; a prompt in each script; Devanagari → Urdu / Sindhi letters
//   2. POST /resume/ai/transcribe: lang → the model's language + a prompt in that script; no lang (older apps) → no
//      language, as before; a bad lang → 400 (no AI call); Hindi letters back for ur / sd → converted; the prompt
//      echoed back (silence) → nothing; 20 s timeout, no retry; over 60 s → 413
//   3. its own daily cap (RATE_LIMIT_TRANSCRIBE_DAY_MAX, counted in Mongo): over it 429 VOICE_DAILY_LIMIT; the AI
//      writing help's count (assist) is untouched
//   4. nothing kept: no collection holds the audio or the text, the logs never hold the text (errors: name only)
//   5. the chat: an Urdu-script, a Sindhi-script and a Roman Urdu answer each go to the right section and end as English lines
//   node tests/resume-coach-input/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
delete process.env.OPENAI_MODEL_COACH;
delete process.env.OPENAI_MODEL;
delete process.env.OPENAI_TRANSCRIBE_MODEL;
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const HEAD = "coach-v3, coach-v4, coach-sort";
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": HEAD, ...(o.headers || {}) } });
const V = reqS("./utils/voiceScript");
const ARABIC = /[\u0600-\u06FF]/;
const DEVA = /[\u0900-\u097F]/;

// ---------- 1. the script helpers ----------
check("the chip's languages only: en, ur, sd (hi, auto and junk → none)", V.langOf("ur") === "ur" && V.langOf("SD") === "sd" && V.langOf("en") === "en" && V.langOf("hi") === null && V.langOf("") === null && V.langOf("auto") === null);
check("a prompt in each script: Urdu letters for ur, Sindhi letters (ڪ, ٺ) for sd, English for en", ARABIC.test(V.PROMPTS.ur) && /[ڪٺ]/.test(V.PROMPTS.sd) && !ARABIC.test(V.PROMPTS.en));
const urFromHindi = V.toArabicScript("मेरा नाम हमज़ा है। मैंने एक वेबसाइट बनाई", "ur");
check("Devanagari → Urdu letters (\"मेरा नाम हमज़ा है\" → \"میرا نام ہمزا ہے۔\", \"वेबसाइट बनाई\" → \"ویبسائٹ بنائی\")", !DEVA.test(urFromHindi) && /^میرا نام ہمزا ہے۔/.test(urFromHindi) && /ویبسائٹ بنائی$/.test(urFromHindi), urFromHindi);
const sdFromHindi = V.toArabicScript("मेरा नाम", "sd");
check("Devanagari → Sindhi letters (ي, ڪ; no Hindi left)", !DEVA.test(sdFromHindi) && sdFromHindi === "ميرا نام" && /ڪ/.test(V.toArabicScript("एक", "sd")), sdFromHindi);
check("digits and English words are kept", V.toArabicScript("मैंने 3 React ऐप", "ur").includes("3 React"));

// ---------- the fake AI ----------
let heard = "i built a website";
let transcribeFails = false;
const audioCalls = [];
let triageSeen = [];
const SAY = {}; const PULL = {};
let rewriteLines = [];
reqS("./services/resumeCoach")._setClient({
  audio: { transcriptions: { create: async (params, opts) => {
    audioCalls.push({ language: params.language, prompt: params.prompt, model: params.model, size: params.file && params.file.size, opts });
    if (transcribeFails) throw Object.assign(new Error("upstream said: " + heard), { name: "APIConnectionTimeoutError" });
    return { text: heard };
  } } },
  chat: { completions: { create: async (req) => {
    const sys = req.messages[0].content; const u = JSON.parse(req.messages[1].content || "{}");
    const kind = /Say what kind it is/.test(sys) ? "triage" : /From a student's answer/.test(sys) ? "pull" : /Rewrite one resume entry/.test(sys) ? "rewrite" : /spelling mistakes/.test(sys) ? "spelling" : "other";
    let out = {};
    if (kind === "triage") { triageSeen.push({ answer: u.answer, sys }); const s = SAY[u.answer] || { english: u.answer, sections: [], language: "en" }; out = { kind: "answer", language: s.language, english: s.english, sections: s.sections.map((x) => ({ section: x, text: s.english })) }; }
    else if (kind === "pull") { const p = PULL[u.answer] || {}; out = Object.fromEntries(Object.keys(u.format || {}).filter((f) => p[f] !== undefined).map((f) => [f, p[f]])); }
    else if (kind === "rewrite") out = { bullets: rewriteLines, fixed: [] };
    else if (kind === "spelling") out = { mistakes: [] };
    return { choices: [{ message: { content: JSON.stringify(out) } }] };
  } } },
});

const P = oid();
fake.seed(coll("User"), [user(P, "student", "Hamza Example", { phone: "0300 0000000", city: "Karachi" })]);
const T = token(P, "student");
const PA = oid(); fake.seed(coll("User"), [user(PA, "admin", "Admin Example")]); const TA = token(PA, "admin"); // feat/coach-limits
const upload = (fields, bytes = 300, tok = T) => {
  const b = "----tdc" + Math.random().toString(16).slice(2);
  const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  const raw = Buffer.concat([...parts, Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="answer.m4a"\r\nContent-Type: audio/m4a\r\n\r\n`), Buffer.alloc(bytes, 7), Buffer.from(`\r\n--${b}--\r\n`)]);
  return call("POST", "/api/resume/ai/transcribe", { tok, raw, headers: { "content-type": `multipart/form-data; boundary=${b}` } });
};

// logs: everything written while the voice route runs
const logged = [];
const keepLogs = () => { const was = {}; for (const k of ["log", "warn", "error", "info"]) { const o = console[k]; was[k] = o; console[k] = (...a) => { logged.push(a.map(String).join(" ")); if (process.env.DBG) o(...a); }; } return () => Object.assign(console, was); };

(async () => {
  const server = h.start();
  process.env.FLAG_RESUME_V2 = "on"; process.env.FLAG_RESUME_SPEAK = "on"; process.env.FLAG_RESUME_COACH = "on"; process.env.FLAG_RESUME_COACH_V3 = "on";
  process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX = "40";
  let r;

  console.log("-- 2. the language and the script");
  heard = "میں نے ایک ویب سائٹ بنائی";
  r = await upload({ seconds: 5, lang: "ur" });
  let a = audioCalls[audioCalls.length - 1];
  check("ur: the model gets language \"ur\" and a prompt in Urdu script", r.status === 200 && a.language === "ur" && a.prompt === V.PROMPTS.ur, JSON.stringify(a));
  check("…the Urdu text comes back as it is, with lang", r.json.data.text === heard && r.json.data.lang === "ur" && !r.json.data.converted);
  check("…20 s timeout, no retry (a slow model never holds the student)", a.opts && a.opts.timeout === 20000 && a.opts.maxRetries === 0, JSON.stringify(a.opts));
  heard = "मेरा नाम हमज़ा है";
  r = await upload({ seconds: 5, lang: "ur" });
  check("ur but Hindi letters back → turned into Urdu letters (the safety net), marked converted", r.status === 200 && !DEVA.test(r.json.data.text) && r.json.data.text === "میرا نام ہمزا ہے" && r.json.data.converted === true, JSON.stringify(r.json.data));
  heard = "मेरा नाम";
  r = await upload({ seconds: 5, lang: "sd" });
  a = audioCalls[audioCalls.length - 1];
  check("sd: language \"sd\", a Sindhi-script prompt; Hindi letters back → Sindhi letters", a.language === "sd" && a.prompt === V.PROMPTS.sd && r.json.data.text === "ميرا نام" && r.json.data.lang === "sd", JSON.stringify(r.json.data));
  heard = "I built a website for my cousin's shop";
  r = await upload({ seconds: 5, lang: "en" });
  a = audioCalls[audioCalls.length - 1];
  check("en: language \"en\" and an English prompt; the text as heard", a.language === "en" && a.prompt === V.PROMPTS.en && r.json.data.text === heard);
  heard = "मेरा नाम";
  r = await upload({ seconds: 5, lang: "en" });
  check("en: never converted (only ur / sd are)", r.json.data.text === "मेरा नाम" && !r.json.data.converted);
  heard = "i was the events lead";
  r = await upload({ seconds: 5 });
  a = audioCalls[audioCalls.length - 1];
  check("no lang (an older app): no language and no prompt, as before", r.status === 200 && a.language === undefined && a.prompt === undefined && r.json.data.text === heard);
  const before = audioCalls.length;
  r = await upload({ seconds: 5, lang: "hi" });
  check("lang \"hi\" → 400 BAD_LANG, the model never called (never Hindi)", r.status === 400 && r.json.code === "BAD_LANG" && audioCalls.length === before);
  heard = V.PROMPTS.ur;
  r = await upload({ seconds: 3, lang: "ur" });
  check("the prompt sentence echoed back (silence) → nothing heard", r.status === 200 && r.json.data.text === "");
  r = await upload({ seconds: 75, lang: "ur" });
  check("over 60 s → 413", r.status === 413);

  console.log("-- 3. voice: no daily cap for students (feat/coach-limits); admins keep theirs");
  const Usage = reqS("./models/AiDayUsage");
  const day = reqS("./utils/userRateLimit").karachiDay();
  const usedVoice = async () => ((await Usage.findOne({ user: String(P), kind: "transcribe", day }).lean()) || {}).n || 0;
  const usedAssist = async () => ((await Usage.findOne({ user: String(P), kind: "assist", day }).lean()) || {}).n || 0;
  const n0 = await usedVoice();
  check(`a student's voice answers are not on the old daily count (kind "transcribe": ${n0})`, n0 === 0, n0);
  process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX = "1";
  heard = "one more";
  let ok3 = 0;
  for (let i = 0; i < 3; i++) { r = await upload({ seconds: 4, lang: "en" }); if (r.status === 200 && r.json.data.text === "one more") ok3++; }
  check("a student with the old cap at 1: 3 more voice answers all go through (no visible daily cap)", ok3 === 3, String(ok3));
  r = await upload({ seconds: 4, lang: "en" }, 300, TA);
  check("an admin: under the cap, allowed", r.status === 200 && r.json.data.text === "one more", JSON.stringify(r.json));
  r = await upload({ seconds: 4, lang: "en" }, 300, TA);
  check("…over the admin's cap → 429 VOICE_DAILY_LIMIT, as before", r.status === 429 && r.json.code === "VOICE_DAILY_LIMIT" && /still type/.test(r.json.message), JSON.stringify(r.json));
  check("…the AI writing help's daily count is untouched (voice never uses it)", (await usedAssist()) === 0);
  process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX = "40";

  console.log("-- 4. nothing kept");
  const restore = keepLogs();
  heard = "میں نے ایک خفیہ پروجیکٹ بنایا";
  r = await upload({ seconds: 5, lang: "ur" });
  transcribeFails = true;
  r = await upload({ seconds: 5, lang: "ur" });
  transcribeFails = false;
  restore();
  check("the model down → 503, a plain line", r.status === 503 && /type it/.test(r.json.message));
  check("the logs never hold the text (the error by its name only)", !logged.some((l) => l.includes("خفیہ") || l.includes("upstream said")) && logged.some((l) => /\[resume-voice\] failed=1 type=APIConnectionTimeoutError/.test(l)), JSON.stringify(logged));
  const rows = await Usage.find({}).lean();
  check("the daily rows hold counts only (user, kind, day, n)", rows.every((x) => Object.keys(x).every((k) => ["_id", "user", "kind", "day", "n", "expiresAt", "__v", "createdAt", "updatedAt"].includes(k))), JSON.stringify(rows[0]));
  const all = JSON.stringify(fake.dump ? fake.dump() : [coll("Resume"), coll("ResumeCoachSession"), coll("AiDayUsage")].map((c) => (c && c.docs) || []));
  check("no collection holds the heard text", !all.includes("خفیہ"));
  check("the audio was only in memory (the model got the bytes; no file path)", audioCalls.every((x) => x.size > 0));

  console.log("-- 5. Urdu script, Sindhi script and Roman Urdu answers");
  const Resume = reqS("./models/Resume");
  const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
  const base = () => ({ user: P, personalInfo: { firstName: "Hamza", lastName: "Example", email: "hamza@example.org", phone: "0300 0000000", city: "Karachi" }, settings: { track: "fresher" },
    targetJob: { jobTitle: "Web Developer" }, education: [{ _id: oid(), institution: "Sample University", degree: "BS Computer Science", startDate: new Date("2021-09-01"), endDate: new Date("2025-06-01") }],
    projects: [], skills: [{ name: "JavaScript" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [] });
  const say = async (id, text) => call("POST", `/api/resume/ai/chat/${id}`, { tok: T, body: { text } });
  const qs = (x) => (x.json?.data?.messages || []).filter((m) => !m.card).map((m) => m.text);
  const toLines = async (id, x) => { for (let i = 0; i < 6 && x.json?.data && !x.json.data.suggestions && /what came out|result|number|challenge|tools|own part/i.test(qs(x).join(" ")); i++) x = await say(id, /tools/i.test(qs(x).join(" ")) ? "HTML and CSS" : "it is a working demo"); return x; };
  const CASES = [
    { name: "Urdu script", lang: "ur", text: "میں نے اپنے کزن کی دکان کے لیے ایک ویب سائٹ بنائی جس میں آرڈر کا صفحہ ہے", english: "I built a shop website with an order page", pull: { name: "Shop website", did: ["built a shop website with an order page"], tools: [] } },
    { name: "Sindhi script", lang: "sd", text: "مون پنهنجي ڪلاس لاءِ هڪ ويب سائيٽ ٺاهي جنهن ۾ داخلا جو فارم آهي", english: "I made a class website with an admission form", pull: { name: "Admission form website", did: ["made a class website with an admission form"], tools: [] } },
    { name: "Roman Urdu", lang: "roman_ur", text: "maine apni class ke liye ek website banai jis mein result ka page hai", english: "I made a class website with a results page", pull: { name: "Results page website", did: ["made a class website with a results page"], tools: [] } },
  ];
  for (const c of CASES) {
    SAY[c.text] = { english: c.english, sections: ["project"], language: c.lang };
    PULL[c.english] = c.pull; PULL[c.text] = c.pull;
    rewriteLines = [c.pull.did[0].replace(/^./, (x) => x.toUpperCase()), "Tested it with classmates and fixed the layout on phones"];
    const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...base() }]);
    await call("GET", `/api/resume/ai/chat/${id}?topic=projects`, { tok: T });
    triageSeen = [];
    r = await say(id, c.text);
    check(`${c.name}: the classifier reads the answer as written (original sent, not rejected)`, triageSeen.some((t) => t.answer === c.text) && !qs(r).some((q) => /couldn't read that/.test(q)), qs(r).join(" / "));
    r = await toLines(id, r);
    const d = await fresh(id);
    const sug = r.json.data.suggestions;
    check(`${c.name}: a project, in the projects section`, d.projects.length === 1 && d.workExperience.length === 0, JSON.stringify(d.projects.map((p) => p.name)));
    check(`${c.name}: the lines are professional English (no Urdu / Sindhi letters, no Roman Urdu)`, !!sug && sug.items.length >= 2 && sug.items.every((l) => !ARABIC.test(l) && !/\b(maine|banai|liye|mein|hai)\b/i.test(l)), JSON.stringify(sug) + " " + qs(r).join(" / "));
    check(`${c.name}: the entry's name is English`, !ARABIC.test(d.projects[0].name) && !/\bbanai\b/i.test(d.projects[0].name), d.projects[0].name);
  }
  check("the classifier is told Urdu, Sindhi and Roman Urdu answers are normal answers", /"sd" for Sindhi \(Arabic script\)/.test(triageSeen[0] ? triageSeen[0].sys : "") || /Sindhi \(Arabic script\)/.test(require("fs").readFileSync(require("path").join(h.SERVER || process.argv[2] || require("path").resolve(__dirname, "../.."), "services/resumeChat.js"), "utf8")));

  const expected = h.responses.filter((x) => x.status === 503 && /"code":"AI_UNAVAILABLE"/.test(x.text));
  check('the only 5xx reply is the expected "model down" 503', expected.length === 1 && h.responses.filter((x) => x.status >= 500).length === 1);
  for (const x of expected) h.responses.splice(h.responses.indexOf(x), 1);
  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
