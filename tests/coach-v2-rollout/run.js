// feat/coach-v2-rollout: the new CV Coach can be switched on for every student with one change, and only an app that
// shows coach chat v2 gets v2 behaviour (utils/coachV2Client.js: X-Resume-Client: … coach-chat-v2).
//   1. defaults unchanged: coachAgent and coachChatV2 off for a student; the portal "all students" switch (opt-in,
//      no row = off) or one Railway value turns each on
//   2. flag on + new app (coach-chat-v2): v2 everywhere (proposal, v2 replies, confirm, voice auto-detect, the resume
//      standard on builder and coach saves, coachChatV2 reported on)
//   3. flag on + old app (1.3.6 / 1.3.7 header, or no header): the old coach (saves at once, no proposal), confirm 404,
//      the old voice, builder and coach saves never refused (observed only), coachChatV2 reported off, coachAgent on
//   4. flag off + new app: the old coach everywhere
// Fake model only (no network), the harness's in-memory models (no database).
//   node tests/coach-v2-rollout/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
for (const k of ["OPENAI_MODEL_COACH_AGENT", "OPENAI_MODEL_COACH_AGENT_STRONG", "COACH_AGENT_TIMEOUT_MS", "OPENAI_TRANSCRIBE_MODEL", "FLAG_COACH_AGENT", "FLAG_COACH_CHAT_V2"]) delete process.env[k];
process.env.RATE_LIMIT_COACH_AGENT_DAY_MAX = "500";
process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX = "500";
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"], ["/api/resume", "./routes/resume.routes"], ["/api/app", "./routes/appFlags.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "ResumeCreationLock", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
for (const k of ["log", "warn"]) { const o = console[k]; console[k] = (...a) => { if (!/^\[coach-agent\]|^\[resume-english|^\[resume-standard|^\[resume-coach|^\[resume-voice/.test(String(a[0]))) o(...a); }; }

const NEW_APP = "coach-v3, coach-v4, coach-sort, coach-chat-v2";
const OLD_APP = "coach-v3, coach-v4, coach-sort"; // 1.3.6 / 1.3.7 / today's main before the app sends the token
// ---------- the scripted model ----------
const tc = (name, args) => ({ id: `t${Math.random().toString(36).slice(2, 8)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const lastUser = (req) => [...req.messages].reverse().find((m) => m.role === "user").content;
const agentCalls = [];
const audioCalls = [];
const fakeAi = {
  audio: { transcriptions: { create: async (params) => { audioCalls.push({ language: params.language, format: params.response_format }); return { text: "mai hi presentation deti hoon class mein", language: "english", segments: [{ no_speech_prob: 0.02, avg_logprob: -0.2 }] }; } } },
  chat: { completions: { create: async (req) => {
    const sys = req.messages[0].content;
    if (/Translate the student's message into plain English/.test(sys)) return { choices: [{ message: { content: JSON.stringify({ english: "I give the presentation in class myself" }) } }] };
    if (/Translate each text into professional resume English/.test(sys)) return { choices: [{ message: { content: JSON.stringify({ english: JSON.parse(req.messages[1].content).texts }) } }] };
    const v2 = /COACH CHAT V2 RULES/.test(sys);
    agentCalls.push({ v2 });
    const tail = req.messages[req.messages.length - 1];
    if (tail.role === "tool") return { choices: [{ message: { tool_calls: [tc("reply", { reply: "Theek hai 👍", reply_language: "roman_ur", next_goal: "done", message: "Done." })] } }] };
    const u = lastUser(req);
    if (v2) return { choices: [{ message: { tool_calls: [tc("reply", { reply: "Sahi 👍 add kar doon?", reply_language: "roman_ur", next_goal: "activities", chips: [{ label: "Presentation skills", section: "skills", evidence: "presentation deti hoon" }] })] } }], usage: { prompt_tokens: 100, completion_tokens: 20 } };
    // the old agent: adds the skill at once
    return { choices: [{ message: { tool_calls: [tc("set_skills", { add: ["Google Sheets"] }), tc("reply", { message: "Added Google Sheets.", next_step: "" })] } }], usage: { prompt_tokens: 100, completion_tokens: 20 } };
  } } },
};
reqS("./services/coachAgent")._setClient(fakeAi);
reqS("./services/resumeCoach")._setClient(fakeAi);

const P = oid();
fake.seed(coll("User"), [user(P, "student", "Sana Example", { city: "Karachi" })]);
const T = token(P, "student");
const F = reqS("./config/featureFlags");

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_COACH", "RESUME_SPEAK"]) process.env["FLAG_" + f] = "on";
  const Resume = reqS("./models/Resume");
  const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
  const seed = () => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, user: P, personalInfo: { firstName: "Sana", lastName: "Example", email: "sana@example.org", city: "Karachi" }, settings: { track: "fresher" }, targetJob: { jobTitle: "Marketing Intern" }, education: [{ _id: oid(), institution: "Indus University", degree: "BBA", startDate: new Date("2022-09-01"), endDate: new Date("2026-06-01") }], projects: [], skills: [{ name: "Canva", group: "tools" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [] }]); return id; };
  const as = (client) => (method, url, body) => h.call(method, url, { tok: T, body, headers: client ? { "x-resume-client": client } : {} });
  const upload = (client) => {
    const b = "----tdc" + Math.random().toString(16).slice(2);
    const raw = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="seconds"\r\n\r\n4\r\n`), Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="a.m4a"\r\nContent-Type: audio/m4a\r\n\r\n`), Buffer.alloc(300, 7), Buffer.from(`\r\n--${b}--\r\n`)]);
    return h.call("POST", "/api/resume/ai/transcribe", { tok: T, raw, headers: { "content-type": `multipart/form-data; boundary=${b}`, ...(client ? { "x-resume-client": client } : {}) } });
  };
  // one pass through everything the coach does, from one app
  async function tour(client) {
    const c = as(client);
    const id = seed();
    const flags = (await c("GET", "/api/app/flags/me")).json || {};
    const start = (await c("GET", `/api/resume/ai/agent/${id}`)).json;
    const n0 = agentCalls.length;
    const say = (await c("POST", `/api/resume/ai/agent/${id}`, { text: "I know Google Sheets, aur mai hi presentation deti hoon class mein" })).json;
    const v2Prompt = agentCalls.slice(n0).some((x) => x.v2);
    const afterSay = (await fresh(id)).skills.map((s) => s.name);
    const items = (say && say.data && say.data.proposal && say.data.proposal.items) || [];
    const conf = await c("POST", `/api/resume/ai/agent/${id}/confirm`, { accept: items.map((x) => x.id) });
    const a0 = audioCalls.length;
    const voice = (await upload(client)).json;
    const voiceAuto = audioCalls.slice(a0).some((x) => x.format === "verbose_json");
    const bad = await c("PUT", `/api/resume/${id}`, { skills: [{ name: "Canva", group: "tools" }, { name: "lol skills 😀" }] });
    return { flags, start: start && start.data, say: say && say.data, v2Prompt, afterSay, items, conf, voice: voice && voice.data, voiceAuto, bad };
  }

  console.log("-- 1. defaults unchanged; one switch turns each on");
  F.setAccountRoles([]);
  const stu = { id: String(P), role: "student" };
  check("today: coachAgent and coachChatV2 off for a student (no Railway value, no portal row)", F.isEnabled("coachAgent", stu) === false && F.isEnabled("coachChatV2", stu) === false && F.FLAGS.coachAgent.default === false && F.FLAGS.coachChatV2.default === false);
  check("both have an \"all students\" switch on the portal (role defaults), opt-in: no row = not set", F.defaultable("coachAgent", "student") && F.defaultable("coachChatV2", "student") && F.roleDefaultOf("coachAgent", "student") === null && F.roleDefaultOf("coachChatV2", "student") === null);
  F.setDefaults([{ role: "student", flag: "coachAgent", enabled: true }, { role: "student", flag: "coachChatV2", enabled: true }]);
  check("the portal switch on → both on for every student (one change each)", F.isEnabled("coachAgent", stu) && F.isEnabled("coachChatV2", stu));
  F.setAccountRoles([["b1", "brand"], ["e1", "employee"]]);
  check("…not for a brand or an employer (a student default only)", !F.isEnabled("coachChatV2", { id: "b1", role: "brand" }) && !F.isEnabled("coachAgent", { id: "e1", role: "employee" }) && F.isEnabled("coachChatV2", stu));
  F.setDefaults([]);
  process.env.FLAG_COACH_AGENT = "on"; process.env.FLAG_COACH_CHAT_V2 = "on";
  check("or one Railway value each (FLAG_COACH_AGENT=on, FLAG_COACH_CHAT_V2=on)", F.isEnabled("coachAgent", stu) && F.isEnabled("coachChatV2", stu));
  check("the kill switch still wins (FLAG_COACH_CHAT_V2=off with the portal switch on)", (() => { F.setDefaults([{ role: "student", flag: "coachChatV2", enabled: true }]); process.env.FLAG_COACH_CHAT_V2 = "off"; const v = F.isEnabled("coachChatV2", stu); F.setDefaults([]); process.env.FLAG_COACH_CHAT_V2 = "on"; return v === false; })());

  console.log("-- 2. flag on + new app (coach-chat-v2): v2");
  let t = await tour(NEW_APP);
  check("flags/me: coachAgent and coachChatV2 on", t.flags.coachAgent === true && t.flags.coachChatV2 === true, JSON.stringify({ a: t.flags.coachAgent, b: t.flags.coachChatV2 }));
  check("start: the v2 proposal is there", !!(t.start && t.start.proposal));
  check("say: the v2 prompt, a v2 reply (language, chips), nothing saved by the turn", t.v2Prompt && t.say.reply_language === "roman_ur" && t.say.saved === false && t.items.some((x) => x.label === "Presentation Skills") && !t.afterSay.includes("Presentation Skills") && !t.afterSay.includes("Google Sheets"), JSON.stringify({ say: t.say && t.say.reply, items: t.items, skills: t.afterSay }));
  check("confirm: 200, the tapped chip saved", t.conf.status === 200 && t.conf.json.data.saved === 1, `${t.conf.status}`);
  check("voice without a language: detected (verbose_json), { text, language, confident }", t.voiceAuto && t.voice.language === "roman_ur" && "confident" in t.voice, JSON.stringify(t.voice));
  check("builder save with slang / emoji in a skill: refused, 422 RESUME_STANDARD (the new app shows the line)", t.bad.status === 422 && t.bad.json && (t.bad.json.code === "RESUME_STANDARD" || /RESUME_STANDARD/.test(t.bad.text)), `${t.bad.status} ${t.bad.text.slice(0, 160)}`);

  for (const [label, client] of [["old app (1.3.6 / 1.3.7 header)", OLD_APP], ["no header at all", null]]) {
    console.log(`-- 3. flag on + ${label}: the old coach`);
    t = await tour(client);
    check(`${label}: flags/me: coachAgent on, coachChatV2 reported OFF`, t.flags.coachAgent === true && t.flags.coachChatV2 === false, JSON.stringify({ a: t.flags.coachAgent, b: t.flags.coachChatV2 }));
    check(`${label}: start has no v2 proposal`, t.start && !t.start.proposal);
    check(`${label}: say: the old agent (old prompt), the skill the student named saved at once (as today)`, !t.v2Prompt && !t.say.reply_language && t.afterSay.includes("Google Sheets") && t.items.length === 0, JSON.stringify({ skills: t.afterSay, say: t.say && Object.keys(t.say) }));
    check(`${label}: confirm → 404 (the old app never calls it; it doesn't exist for it)`, t.conf.status === 404, `${t.conf.status}`);
    check(`${label}: voice without a language: the old call (no detection), the old fields`, !t.voiceAuto && t.voice && typeof t.voice.text === "string" && !("confident" in t.voice), JSON.stringify(t.voice));
    check(`${label}: builder save with slang / emoji: never refused (observed only, as today)`, t.bad.status === 200, `${t.bad.status} ${t.bad.text.slice(0, 160)}`);
  }

  console.log("-- 4. flag off + new app: the old coach");
  delete process.env.FLAG_COACH_CHAT_V2;
  t = await tour(NEW_APP);
  check("flags/me: coachChatV2 off (coachAgent on)", t.flags.coachChatV2 === false && t.flags.coachAgent === true);
  check("say: the old agent, saved at once; no proposal", !t.v2Prompt && t.afterSay.includes("Google Sheets") && t.start && !t.start.proposal);
  check("confirm → 404; voice: the old call; builder save: not refused", t.conf.status === 404 && !t.voiceAuto && t.bad.status === 200, `${t.conf.status} ${t.bad.status}`);
  delete process.env.FLAG_COACH_AGENT;
  const off = await as(NEW_APP)("GET", `/api/resume/ai/agent/${seed()}`);
  check("coachAgent off too: the agent routes are not there (404), the classic coach stays", off.status === 404);

  console.log("-- 5. the helper");
  const C = reqS("./utils/coachV2Client");
  const req = (v) => ({ get: (k) => (k.toLowerCase() === "x-resume-client" ? v : undefined) });
  check("coach-chat-v2 among the tokens (any order, case, commas or spaces); absent or empty → false", C.v2Client(req("coach-v3,COACH-CHAT-V2")) && C.v2Client(req("coach-chat-v2 coach-v4")) && !C.v2Client(req(OLD_APP)) && !C.v2Client(req("")) && !C.v2Client(req(undefined)) && !C.v2Client({}) && !C.v2Client(null));
  check("coachV2For: the token AND the flag", (() => { process.env.FLAG_COACH_CHAT_V2 = "on"; const a = C.coachV2For(req(NEW_APP), stu) && !C.coachV2For(req(OLD_APP), stu); delete process.env.FLAG_COACH_CHAT_V2; return a && !C.coachV2For(req(NEW_APP), stu); })());

  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });

