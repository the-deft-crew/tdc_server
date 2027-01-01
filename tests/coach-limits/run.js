// feat/coach-limits (owner, 1 Jan): the resume coach has no visible daily limit for students; a hidden abuse guard
// stays (utils/coachLimits.js). Admins get the same rules (owner, 1 Jan: no old hourly / daily caps for anyone).
//   1. the settings: defaults (30 a minute, 500 a day safety cap, no daily limit) and how env values are read
//   2. no visible limit: a student goes far past the old caps (text 30 / voice 40 a day) and is never stopped
//   3. the abuse guard: over COACH_RATE_PER_MIN → 429 SLOW_DOWN, text and voice counted together, Retry-After
//   4. the hidden safety cap: over COACH_SAFETY_DAY_MAX → 429 SLOW_DOWN; another student not affected
//   5. env overrides: COACH_DAILY_LIMIT / COACH_VOICE_DAILY_LIMIT set → the same friendly answer (never "daily limit"),
//      each for its own kind only
//   6. the friendly message in the student's language (en / roman_ur / ur / sd): the app's hint, else what they wrote
//   7. admins: the same rules as students (the guard, the friendly line); the old caps (hourly resume_ai, the daily
//      budgets) apply to nobody
//   8. a count that can't be read lets the call through; logs name no user and no text
// Fake model only (no network), the harness's in-memory models (no database).
//   node tests/coach-limits/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
for (const k of ["COACH_RATE_PER_MIN", "COACH_SAFETY_DAY_MAX", "COACH_DAILY_LIMIT", "COACH_VOICE_DAILY_LIMIT", "RATE_LIMIT_TRANSCRIBE_DAY_MAX", "RATE_LIMIT_RESUME_AI_MAX", "OPENAI_TRANSCRIBE_MODEL"]) delete process.env[k];
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const logged = [];
for (const k of ["log", "warn"]) { const o = console[k]; console[k] = (...a) => { const s = a.map(String).join(" "); if (/^\[coach-guard\]/.test(s)) { logged.push(s); return; } if (!/^\[resume-/.test(s)) o(...a); }; }

reqS("./services/resumeCoach")._setClient({
  audio: { transcriptions: { create: async () => ({ text: "I organised the career fair" }) } },
  chat: { completions: { create: async () => ({ choices: [{ message: { content: "{}" } }] }) } },
});

const people = {};
const person = (name, role = "student") => { const id = oid(); fake.seed(coll("User"), [user(id, role, name)]); people[name] = id; return { id, tok: token(id, role) }; };
const text = (who, o = {}) => h.call("POST", "/api/resume/ai/coach", { tok: who.tok, body: { action: "none", facts: {}, ...(o.body || {}) }, headers: o.headers || {} }); // passes the guard, then 400 BAD_ACTION (no AI)
const voice = (who, headers = {}) => {
  const b = "----tdc" + Math.random().toString(16).slice(2);
  const raw = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="seconds"\r\n\r\n4\r\n--${b}\r\nContent-Disposition: form-data; name="lang"\r\n\r\nen\r\n`), Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="a.m4a"\r\nContent-Type: audio/m4a\r\n\r\n`), Buffer.alloc(300, 7), Buffer.from(`\r\n--${b}--\r\n`)]);
  return h.call("POST", "/api/resume/ai/transcribe", { tok: who.tok, raw, headers: { "content-type": `multipart/form-data; boundary=${b}`, ...headers } });
};
const slowed = (r) => r.status === 429 && r.json && r.json.code === "SLOW_DOWN";
const NEVER = /daily|limit|tomorrow|today|used up|left/i;
const many = async (n, fn) => { const out = []; for (let i = 0; i < n; i++) out.push(await fn(i)); return out; };

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_COACH", "RESUME_SPEAK"]) process.env["FLAG_" + f] = "on";
  const CL = reqS("./utils/coachLimits");

  console.log("-- 1. the settings");
  const s0 = CL.settings();
  check("defaults: 30 a minute, a 500 a day hidden safety cap, no daily limit for text or voice", s0.perMin === 30 && s0.safetyDay === 500 && s0.textDay === Infinity && s0.voiceDay === Infinity, JSON.stringify(s0));
  check("a daily limit: unset, empty, 0, off, unlimited, none or nonsense → unlimited; a number → that number", [undefined, "", "0", "off", "Unlimited", "none", "abc", "-5"].every((v) => CL.dayLimit(v) === Infinity) && CL.dayLimit("25") === 25 && CL.dayLimit(" 7 ") === 7);
  process.env.COACH_RATE_PER_MIN = "12"; process.env.COACH_SAFETY_DAY_MAX = "900"; process.env.COACH_DAILY_LIMIT = "60"; process.env.COACH_VOICE_DAILY_LIMIT = "unlimited";
  const s1 = CL.settings();
  check("env values are read on every request", s1.perMin === 12 && s1.safetyDay === 900 && s1.textDay === 60 && s1.voiceDay === Infinity, JSON.stringify(s1));
  process.env.COACH_RATE_PER_MIN = "nope"; process.env.COACH_SAFETY_DAY_MAX = "0";
  check("…an unreadable guard value falls back to its default (the guard is never switched off by a typo)", CL.settings().perMin === 30 && CL.settings().safetyDay === 500);
  for (const k of ["COACH_RATE_PER_MIN", "COACH_SAFETY_DAY_MAX", "COACH_DAILY_LIMIT", "COACH_VOICE_DAILY_LIMIT"]) delete process.env[k];

  console.log("-- 2. no visible limit for students");
  process.env.COACH_RATE_PER_MIN = "1000"; // this part is about the day, not the minute
  const sana = person("Sana Example");
  const t = await many(45, () => text(sana));
  check("45 coach calls in a day (the old cap was 30): none refused", t.every((r) => r.status === 400 && r.json.code === "BAD_ACTION"), t.map((r) => r.status).filter((x) => x !== 400).join(","));
  const v = await many(45, () => voice(sana));
  check("45 voice answers (the old cap was 40): all turned into text", v.every((r) => r.status === 200 && r.json.data.text === "I organised the career fair"), v.map((r) => r.status).filter((x) => x !== 200).join(","));
  const Usage = reqS("./models/AiDayUsage");
  const day = CL.karachiDay();
  const n = async (id, kind) => ((await Usage.findOne({ user: String(id), kind, day }).lean()) || {}).n || 0;
  check("…the old counts (transcribe, assist, agent) are not used for students; only the hidden guard counts (90)", (await n(sana.id, "transcribe")) === 0 && (await n(sana.id, "assist")) === 0 && (await n(sana.id, "coach_guard")) === 90, `${await n(sana.id, "transcribe")} ${await n(sana.id, "coach_guard")}`);
  check("…no daily count is kept when no daily limit is set", (await n(sana.id, "coach_text")) === 0 && (await n(sana.id, "coach_voice")) === 0);

  console.log("-- 3. the abuse guard: per minute");
  process.env.COACH_RATE_PER_MIN = "5";
  const omar = person("Omar Example");
  const a = await many(4, () => text(omar));
  const b1 = await voice(omar);
  const b2 = await text(omar, { headers: { "x-coach-lang": "roman_ur" } });
  check("5 a minute: 4 text + 1 voice answer, the 6th call is stopped (text and voice counted together)", a.every((r) => r.status === 400) && b1.status === 200 && slowed(b2), `${b1.status} ${b2.status} ${b2.text.slice(0, 120)}`);
  check("…429 SLOW_DOWN with Retry-After (≤ 60 s) and the friendly Roman Urdu line", b2.headers["retry-after"] && Number(b2.headers["retry-after"]) <= 60 && b2.json.message === CL.SLOW_DOWN.roman_ur && /thora ruk ke try karein/.test(b2.json.message) && b2.json.lang === "roman_ur", JSON.stringify({ ra: b2.headers["retry-after"], m: b2.json.message }));
  check("…never says \"daily limit\" (or today / tomorrow / left)", !NEVER.test(b2.json.message) && !NEVER.test(b2.json.error) && Object.values(b2.json.messages).every((m) => !NEVER.test(m)), b2.text);
  const b3 = await voice(omar);
  check("…voice is stopped the same way in that minute", slowed(b3));
  check("…another student is not affected", (await text(person("Fresh Example"))).status === 400);
  CL._resetMinute(omar.id);
  check("the next minute: allowed again", (await text(omar)).status === 400);
  delete process.env.COACH_RATE_PER_MIN;

  console.log("-- 4. the hidden daily safety cap");
  process.env.COACH_RATE_PER_MIN = "1000"; process.env.COACH_SAFETY_DAY_MAX = "3";
  const hina = person("Hina Example");
  const c = await many(3, () => text(hina));
  const c4 = await voice(hina, { "x-coach-lang": "ur" });
  check("3 a day: 3 calls answer, the 4th (voice) → 429 SLOW_DOWN in Urdu", c.every((r) => r.status === 400) && slowed(c4) && c4.json.message === CL.SLOW_DOWN.ur, `${c4.status} ${c4.text.slice(0, 120)}`);
  check("…Retry-After runs to the Karachi midnight (over a minute), the wording is still not a \"daily limit\"", Number(c4.headers["retry-after"]) >= 60 && !NEVER.test(c4.json.message));
  check("…a student under the cap is not affected", (await text(person("Bilal Example"))).status === 400);
  delete process.env.COACH_SAFETY_DAY_MAX;

  console.log("-- 5. env overrides: a daily limit per kind (the same friendly answer)");
  process.env.COACH_DAILY_LIMIT = "2";
  const zara = person("Zara Example");
  const d = await many(3, () => text(zara, { headers: { "x-coach-lang": "sd" } }));
  check("COACH_DAILY_LIMIT=2: the 3rd coach call → 429 SLOW_DOWN, in Sindhi, no \"daily limit\" wording", d[0].status === 400 && d[1].status === 400 && slowed(d[2]) && d[2].json.message === CL.SLOW_DOWN.sd && !NEVER.test(d[2].json.message), d[2].text.slice(0, 160));
  check("…voice is its own kind: still allowed", (await voice(zara)).status === 200);
  delete process.env.COACH_DAILY_LIMIT;
  process.env.COACH_VOICE_DAILY_LIMIT = "1";
  const ali = person("Ali Example");
  const e1 = await voice(ali); const e2 = await voice(ali);
  check("COACH_VOICE_DAILY_LIMIT=1: the 2nd voice answer → 429 SLOW_DOWN; text still allowed", e1.status === 200 && slowed(e2) && (await text(ali)).status === 400, `${e1.status} ${e2.status}`);
  delete process.env.COACH_VOICE_DAILY_LIMIT;
  check("unset again: unlimited again (the next voice answer goes through)", (await voice(ali)).status === 200);

  console.log("-- 6. the friendly line in the student's language");
  check("all four are there, casual, and none says \"limit\"", ["en", "roman_ur", "ur", "sd"].every((k) => typeof CL.SLOW_DOWN[k] === "string" && CL.SLOW_DOWN[k].length > 10 && !NEVER.test(CL.SLOW_DOWN[k])) && /thora ruk ke try karein/.test(CL.SLOW_DOWN.roman_ur) && /[\u0600-\u06FF]/.test(CL.SLOW_DOWN.ur) && /[ٿڪ]/.test(CL.SLOW_DOWN.sd), JSON.stringify(CL.SLOW_DOWN));
  const rq = (hdr, body) => ({ get: (k) => (k.toLowerCase() === "x-coach-lang" ? hdr : undefined), body });
  check("the app's hint wins (X-Coach-Lang: en / roman_ur / ur / sd)", ["en", "roman_ur", "ur", "sd"].every((l) => CL.langOf(rq(l, { text: "میں نے کام کیا" })) === l));
  check("no hint: what they wrote (Roman Urdu / Urdu / Sindhi / English)", CL.langOf(rq(undefined, { text: "mai ne class mein presentation di aur sab ko samjhaya" })) === "roman_ur" && CL.langOf(rq(undefined, { text: "میں نے کلاس میں پریزنٹیشن دی" })) === "ur" && CL.langOf(rq(undefined, { notes: "مون ڪلاس ۾ پريزنٽيشن ڏني" })) === "sd" && CL.langOf(rq(undefined, { text: "I led the team" })) === "en");
  check("…a bad hint or nothing at all: English", CL.langOf(rq("xx", {})) === "en" && CL.langOf(null) === "en");
  process.env.COACH_RATE_PER_MIN = "1";
  const urdu = person("Urdu Example");
  await text(urdu);
  const u2 = await text(urdu, { body: { text: "میں نے کلاس میں پریزنٹیشن دی" } });
  check("on the wire: the message in the language they wrote in, and all four for the app", slowed(u2) && u2.json.message === CL.SLOW_DOWN.ur && JSON.stringify(u2.json.messages) === JSON.stringify(CL.SLOW_DOWN), u2.text.slice(0, 200));
  delete process.env.COACH_RATE_PER_MIN;

  console.log("-- 7. admins: the same rules as students");
  process.env.COACH_RATE_PER_MIN = "2";
  const admin = person("Admin Example", "admin");
  const f = await many(3, () => text(admin));
  check("an admin: the same per-minute guard (at 2: the 3rd → 429 SLOW_DOWN, the friendly line)", f[0].status === 400 && f[1].status === 400 && f[2].status === 429 && f[2].json.code === "SLOW_DOWN" && !/daily|limit|tomorrow|today/i.test(f[2].json.message), f.map((r) => r.status).join(","));
  delete process.env.COACH_RATE_PER_MIN;
  process.env.COACH_SAFETY_DAY_MAX = "2";
  const adminS = person("Admin Safety", "admin");
  const fs2 = await many(3, () => voice(adminS));
  check("…the same hidden safety cap (at 2: the 3rd → 429 SLOW_DOWN)", fs2[0].status === 200 && fs2[1].status === 200 && fs2[2].status === 429 && fs2[2].json.code === "SLOW_DOWN", fs2.map((r) => r.status).join(","));
  delete process.env.COACH_SAFETY_DAY_MAX;
  process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX = "1"; process.env.RATE_LIMIT_RESUME_AI_MAX = "3";
  const admin2 = person("Admin Two", "admin");
  const g = await many(3, () => voice(admin2));
  check("…no old daily voice cap (RATE_LIMIT_TRANSCRIBE_DAY_MAX=1: 3 voice answers go through)", g.every((r) => r.status === 200), g.map((r) => r.status).join(","));
  CL._resetMinute(admin2.id);
  const k = await many(6, () => text(admin2));
  check("…no old hourly resume_ai limit (RATE_LIMIT_RESUME_AI_MAX=3: 6 calls, none stopped)", k.every((r) => r.status === 400), k.map((r) => r.status).join(","));
  delete process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX; delete process.env.RATE_LIMIT_RESUME_AI_MAX;
  check("the admin-only helpers are gone (forAdmin, adminOr)", !("forAdmin" in CL) && !("adminOr" in CL));

  console.log("-- 8. the database down, the logs");
  process.env.COACH_SAFETY_DAY_MAX = "1";
  const real = Usage.updateOne;
  Usage.updateOne = async () => { throw Object.assign(new Error("connection reset"), { name: "MongoNetworkError" }); };
  const nadia = person("Nadia Example");
  const dn = await many(3, () => text(nadia));
  Usage.updateOne = real;
  check("the day's count can't be read: the calls go through (the guard never blocks on the database)", dn.every((r) => r.status === 400), dn.map((r) => r.status).join(","));
  delete process.env.COACH_SAFETY_DAY_MAX;
  const ids = Object.values(people).map(String);
  check("the guard's logs name no user and no text", logged.length > 0 && logged.every((l) => !ids.some((id) => l.includes(id)) && !/presentation|career fair|میں/.test(l)), logged.slice(0, 3).join(" | "));

  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
