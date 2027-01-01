// feat/coach-agent (flag coachAgent): the AI coach that edits the resume with tools, with a scripted fake model (no
// network, no database: the harness's in-memory models).
//   1. the flag: off → 404; admins on by code while Railway has no value; a Railway value decides; students by grant
//   2. requirement C: agent mode never runs the old "current step" paths (triage / pull / classify / quickSave)
//   3. meaning, not the current step: Urdu voice about a job while a project was being discussed → experience;
//      Roman Urdu voice project → project with English bullets; Sindhi voice volunteering → volunteering
//   4. the working entry: a job told across 4 messages → ONE job (dates, 2 bullets), the card "updated tdc (2 more
//      details)"; a project across 3 messages + "also add a link"; "it had 200 users" → that project only; "another
//      project" after a job → a new project, the job untouched
//   5. ambiguous "I made a dashboard at tdc" → the job / project buttons; the tap saves it (no AI, no cap)
//   6. the real resume: the duplicate Legalsahulat merged, the Raftar one-liner rebuilt, the tdc start date added
//   7. the rules: an invented number is rejected and the turn moves to the strong model; 3+ changes → strong; an add of
//      an entry already there updates it; more than 4 bullets refused; a grade only when given; "remove grade";
//      deleting 2+ / everything asks first; undo (and the 409 when edited since); the card's edit; AI down → nothing
//      saved (two in a row: fallback); the daily cap; voice fillers out, names kept; the prompt prefix is fixed (cache);
//      the last 8 messages + a summary; nothing of the student's text in the logs
//   node tests/coach-agent/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
for (const k of ["OPENAI_MODEL_COACH_AGENT", "OPENAI_MODEL_COACH_AGENT_STRONG", "COACH_AGENT_TIMEOUT_MS", "FLAG_COACH_AGENT"]) delete process.env[k];
process.env.COACH_RATE_PER_MIN = "1000"; // feat/coach-limits: many turns in a minute here; the guard: tests/coach-limits
process.env.RATE_LIMIT_COACH_AGENT_DAY_MAX = "200";
const fs = require("fs");
const path = require("path");
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"], ["/api/resume", "./routes/resume.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "ResumeCreationLock", "University", "ProfessionalProfile"] });
// feat/coach-v2-rollout: students get the agent only from an app that says coach-chat-v2 (utils/coachV2Client.js); this suite
// models that app (coachChatV2 stays off here, so the agent without v2). Without the marker: tests/coach-v2-rollout
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": "coach-v3, coach-v4, coach-sort, coach-chat-v2", ...(o.headers || {}) } });
const { check, oid, user, token, fake, coll, reqS } = h;
const SERVER = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));

// ---------- logs: kept, so we can check no student text is in them ----------
const logs = [];
for (const k of ["log", "warn", "error"]) { const o = console[k]; console[k] = (...a) => { logs.push(a.join(" ")); if (!/^\[coach-agent\]|^\[resume-english|^\[resume-coach-v3\]/.test(String(a[0]))) o(...a); }; }

// ---------- the scripted model ----------
const calls = []; // { model, kind, user, req }
let aiDown = false;
const EN = {}; // translations
let script = []; // [{ when: RegExp, mini?: fn|[], strong?: fn|[], all?: fn|[], then?: fn }]
const tc = (name, args) => ({ id: `t${Math.random().toString(36).slice(2, 8)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const ctxOf = (req) => JSON.parse(req.messages[1].content.replace(/^CONTEXT /, "")).resume;
const lastUser = (req) => [...req.messages].reverse().find((m) => m.role === "user").content;
const fakeAi = { chat: { completions: { create: async (req) => {
  if (aiDown) throw Object.assign(new Error("down"), { name: "APIConnectionError" });
  const sys = req.messages[0].content;
  if (/Translate the student's message into plain English/.test(sys)) {
    const u = req.messages[1].content;
    calls.push({ model: req.model, kind: "translate", user: u });
    return { choices: [{ message: { content: JSON.stringify({ english: EN[u] || u }) } }], usage: { prompt_tokens: 60, completion_tokens: 20 } };
  }
  if (/Translate each text into professional resume English/.test(sys)) { // the save guard
    const u = JSON.parse(req.messages[1].content);
    return { choices: [{ message: { content: JSON.stringify({ english: u.texts }) } }] };
  }
  if (/Say what kind it is|From a student's answer|Rewrite one resume entry/.test(sys)) { calls.push({ kind: "old-coach" }); return { choices: [{ message: { content: "{}" } }] }; }
  const u = lastUser(req);
  const tail = req.messages[req.messages.length - 1];
  calls.push({ model: req.model, kind: "agent", user: u, req: { ...req, messages: [...req.messages] }, afterTool: tail.role === "tool" });
  const s = script.find((x) => x.when.test(u));
  const mini = req.model === "gpt-4o-mini";
  if (tail.role === "tool") {
    const res = req.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content));
    if (process.env.DEBUG_AGENT) process.stdout.write(`TOOLS ${u.slice(0, 40)} :: ${JSON.stringify(res.filter((x) => !x.ok))}\n`);
    const out = s && s.then ? s.then(res, ctxOf(req), req) : [["reply", { message: "Done." }]];
    return { choices: [{ message: { tool_calls: out.map(([n, a]) => tc(n, a)) } }], usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 700 } } };
  }
  let plan = s ? (s.all || (mini ? s.mini : s.strong) || s.mini || s.strong) : null;
  if (typeof plan === "function") plan = plan(ctxOf(req), req);
  plan = plan || [["reply", { message: "Tell me more." }]];
  return { choices: [{ message: { tool_calls: plan.map(([n, a]) => tc(n, a)) } }], usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 900 } } };
} } } };
reqS("./services/coachAgent")._setClient(fakeAi);
reqS("./services/resumeCoach")._setClient(fakeAi);

const P = oid(); const A = oid(); const S2 = oid();
fake.seed(coll("User"), [user(P, "student", "Sana Example", { city: "Karachi" }), user(A, "admin", "Ayesha Admin"), user(S2, "student", "Bilal Example")]);
const T = token(P, "student"); const TA = token(A, "admin"); const T2 = token(S2, "student");
const refOf = (ctx, re) => Object.keys(ctx.entries).find((r) => re.test(ctx.entries[r].title));
const lines = (e) => (e.bullets && e.bullets.length ? e.bullets : e.achievements && e.achievements.length ? e.achievements : String(e.description || "").split("\n").filter(Boolean));

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_COACH"]) process.env["FLAG_" + f] = "on";
  const Resume = reqS("./models/Resume");
  const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
  const base = (who = P) => ({ user: who, personalInfo: { firstName: "Sana", lastName: "Example", email: "sana@example.org", city: "Karachi" }, settings: { track: "fresher" }, targetJob: { jobTitle: "Software Engineer" },
    education: [{ _id: oid(), institution: "Mehran University", degree: "BE Software Engineering", startDate: new Date("2021-09-01"), endDate: new Date("2025-06-01") }],
    projects: [], skills: [{ name: "JavaScript" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [] });
  const seed = (extra = {}, who = P) => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...base(who), ...extra }]); return id; };
  const say = (id, text, o = {}) => call("POST", `/api/resume/ai/agent/${id}`, { tok: o.tok || T, body: { text, input: o.voice ? "voice" : "text" } });
  const tap = (id, choice, tok = T) => call("POST", `/api/resume/ai/agent/${id}`, { tok, body: { choice } });
  const agentCalls = () => calls.filter((c) => c.kind === "agent");

  // ---------- 1. the flag ----------
  let id = seed();
  let r = await call("GET", `/api/resume/ai/agent/${id}`, { tok: T });
  check("flag off for a student → 404 (the current coach stays)", r.status === 404);
  const adminId = seed({}, A);
  r = await call("GET", `/api/resume/ai/agent/${adminId}`, { tok: TA });
  check("admins: on by default (no Railway value) → the greeting", r.status === 200 && /Tell me about anything/.test(r.json.data.messages[0].text));
  const flags = reqS("./config/featureFlags");
  check("the flag: off by default, client-visible, students by grant, admins by code", flags.FLAGS.coachAgent.default === false && flags.FLAGS.coachAgent.client === true && flags.isEnabled("coachAgent", { id: String(A), role: "admin" }) && !flags.isEnabled("coachAgent", { id: String(P), role: "student" }));
  process.env.FLAG_COACH_AGENT = "off";
  check("a Railway value decides for admins too (off)", !flags.isEnabled("coachAgent", { id: String(A), role: "admin" }));
  process.env.FLAG_COACH_AGENT = "on";
  check("…and on for students when Railway says on", flags.isEnabled("coachAgent", { id: String(P), role: "student" }));

  // ---------- 2. requirement C ----------
  const dir = path.join(SERVER, "services", "coachAgent");
  // the code only (comments name the old functions on purpose)
  const src = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  check("agent code never loads the old step-based coach (resumeChat, resumeClassify, quickSave, handleAnswer)", !/require\([^)]*(resumeChat|resumeClassify|resumeChatV3)/.test(src) && !/quickSave|handleAnswer|sayTurn|sortable\(/.test(src));

  // ---------- 3. meaning, not the current step ----------
  id = seed({ projects: [{ _id: oid(), name: "Raftar", bullets: ["Built a delivery app with React Native"], technologies: ["React Native"] }] });
  script = [{ when: /Raftar mein/, all: (c) => [["update_entry", { id: refOf(c, /Raftar/), add_bullets: ["Added live order tracking with Firebase"] }], ["reply", { message: "Added live tracking to Raftar." }]] }];
  EN["Raftar mein firebase se live tracking lagayi"] = "In Raftar I added live tracking with Firebase";
  r = await say(id, "Raftar mein firebase se live tracking lagayi");
  check("Roman Urdu follow-up on a project → that project (working entry now Raftar)", r.status === 200 && r.json.data.working && r.json.data.working.title === "Raftar");
  const urduJob = "میں نے ٹی ڈی سی میں انٹرن کے طور پر کام کیا اور اے پی آئیز بنائیں";
  EN[urduJob] = "I worked at tdc as an intern and built APIs";
  calls.length = 0;
  script = [{ when: /worked at tdc as an intern/, all: (c) => [["add_entry", { section: "experience", fields: { name: "tdc", role: "Intern" }, bullets: ["Built APIs as an intern"] }], ["reply", { message: "Saved your internship at tdc under experience." }]] }];
  r = await say(id, urduJob, { voice: true });
  let d = await fresh(id);
  check("Urdu voice about a JOB while a project was being discussed → saved as experience, not into Raftar", r.status === 200 && d.workExperience.length === 1 && d.workExperience[0].company === "tdc" && d.projects.length === 1 && lines(d.projects[0]).length === 2);
  check("…in English", !/[\u0600-\u06FF]/.test(JSON.stringify(d.workExperience)) && lines(d.workExperience[0])[0] === "Built APIs as an intern");
  const turn = agentCalls()[0];
  check("…the agent got the original AND the English, and it was voice", turn && turn.user.includes(urduJob) && turn.user.includes("(English: I worked at tdc as an intern and built APIs)") && /\[spoken\]/.test(turn.user));
  check("…a translation call first (mini), then the strong model (voice)", calls[0].kind === "translate" && calls[0].model === "gpt-4o-mini" && turn.model === "gpt-4o");
  check("…the card: added tdc (job)", r.json.data.changes.length === 1 && r.json.data.changes[0].label === "added tdc (job)" && r.json.data.changes[0].section === "experience");
  check("old coach prompts never called in agent mode", !calls.some((c) => c.kind === "old-coach"));

  id = seed();
  const roman = "umm maine ek shopify store banaya matlab apne uncle ki dukaan ke liye, 50 products dale";
  EN["maine ek shopify store banaya apne uncle ki dukaan ke liye, 50 products dale"] = "I built a Shopify store for my uncle's shop and added 50 products";
  calls.length = 0;
  script = [{ when: /Shopify store/, all: [["add_entry", { section: "projects", fields: { name: "Shopify Store", tech: ["Shopify"] }, bullets: ["Built a Shopify store for a family shop", "Added 50 products to the store catalogue"] }], ["reply", { message: "Added your Shopify store project." }]] }];
  r = await say(id, roman, { voice: true });
  d = await fresh(id);
  check("Roman Urdu voice about a project → a project with English bullets", r.status === 200 && d.projects.length === 1 && lines(d.projects[0]).length === 2 && lines(d.projects[0]).every((l) => !reqS("./utils/resumeEnglish").romanUrdu(l)));
  check("voice fillers (umm, matlab) removed before the agent; the shop and the 50 kept", calls[0].user === "maine ek shopify store banaya apne uncle ki dukaan ke liye, 50 products dale");
  const sindhi = "مون سيلاب ۾ ماڻهن کي کاڌو ورهايو ايڌي فائونڊيشن سان";
  EN[sindhi] = "I distributed food to people in the flood with Edhi Foundation";
  script = [{ when: /Edhi Foundation/, all: [["add_entry", { section: "volunteering", fields: { name: "Edhi Foundation", role: "Volunteer" }, bullets: ["Distributed food to flood victims with Edhi Foundation"] }], ["reply", { message: "Saved under volunteering." }]] }];
  r = await say(id, sindhi, { voice: true });
  d = await fresh(id);
  check("Sindhi voice about volunteering → volunteering, English", r.status === 200 && d.volunteering.length === 1 && d.volunteering[0].organisation === "Edhi Foundation" && !/[\u0600-\u06FF]/.test(JSON.stringify(d.volunteering)));

  // ---------- 4. the working entry ----------
  id = seed();
  script = [
    { when: /^I worked at tdc$/, mini: [["add_entry", { section: "experience", fields: { name: "tdc" } }], ["reply", { message: "Nice, what was your role at tdc?" }]] },
    { when: /^I was a backend intern$/, mini: (c) => [["update_entry", { id: c.working_entry, fields: { role: "Backend Intern" } }], ["reply", { message: "What did you do there?" }]] },
    { when: /^I handled APIs and also built the admin dashboard$/, mini: (c) => [["update_entry", { id: c.working_entry, add_bullets: ["Handled APIs for the product", "Built the admin dashboard"] }], ["reply", { message: "Added both. When was this?" }]] },
    { when: /^it was from 2024 to 2025$/, mini: (c) => [["update_entry", { id: c.working_entry, fields: { start: "2024", end: "2025" } }], ["reply", { message: "Dates added." }]] },
  ];
  const cards = [];
  const drafts = [];
  for (const m of ["I worked at tdc", "I was a backend intern", "I handled APIs and also built the admin dashboard", "it was from 2024 to 2025"]) { r = await say(id, m); cards.push(r.json.data.changes); drafts.push(!!((await fresh(id)).workExperience[0] || {}).draft); }
  d = await fresh(id);
  const job = d.workExperience[0];
  check("a job told across 4 messages → ONE job", d.workExperience.length === 1 && d.projects.length === 0);
  check("…with its role, dates and 2 bullets", job.position === "Backend Intern" && job.startDate && job.startDate.startsWith("2024") && job.endDate.startsWith("2025") && lines(job).length === 2);
  check("…the cards: added tdc, then updates (never a new entry)", cards[0][0].kind === "added" && cards.slice(1).every((c) => c.length === 1 && c[0].kind === "updated"));
  check("…\"updated tdc (2 more details)\" for the two duties", cards[2][0].label === "updated tdc (2 more details)");
  check("…a job without lines is a draft (off the PDF) until it has one", drafts.join() === "true,true,false,false");
  check("mini model for plain English turns (no escalation)", agentCalls().slice(-4).every((c) => c.model === "gpt-4o-mini"));

  script = [
    { when: /^I built Hisaab, an expense tracker$/, mini: [["add_entry", { section: "projects", fields: { name: "Hisaab" }, bullets: ["Built an expense tracker"] }], ["reply", { message: "Added Hisaab. What did you build it with?" }]] },
    { when: /^I used Flutter$/, mini: (c) => [["update_entry", { id: c.working_entry, fields: { tech: ["Flutter"] }, bullets: ["Built an expense tracker with Flutter"] }], ["reply", { message: "Added Flutter." }]] },
    { when: /^students log daily spending in it$/, mini: (c) => [["update_entry", { id: c.working_entry, add_bullets: ["Enabled students to log daily spending"] }], ["reply", { message: "Added." }]] },
    { when: /^also add a link hisaab\.app$/, mini: (c) => [["update_entry", { id: c.working_entry, fields: { link: "hisaab.app" } }], ["reply", { message: "Link added." }]] },
    { when: /^it had 200 users$/, mini: (c) => [["update_entry", { id: c.working_entry, bullets: ["Built an expense tracker with Flutter used by 200 students", "Enabled students to log daily spending"] }], ["reply", { message: "Added the 200 users." }]] },
    { when: /^another project: Raahi, a bus timing app$/, mini: [["add_entry", { section: "projects", fields: { name: "Raahi" }, bullets: ["Built a bus timing app"] }], ["reply", { message: "Added Raahi." }]] },
  ];
  for (const m of ["I built Hisaab, an expense tracker", "I used Flutter", "students log daily spending in it", "also add a link hisaab.app"]) r = await say(id, m);
  d = await fresh(id);
  let hisaab = d.projects.find((p) => p.name === "Hisaab");
  check("a project across 3 messages + \"also add a link\" → one project, the link added", d.projects.length === 1 && hisaab.url === "https://hisaab.app" && hisaab.technologies.includes("Flutter") && lines(hisaab).length === 2);
  const jobBefore = JSON.stringify((await fresh(id)).workExperience);
  r = await say(id, "it had 200 users");
  d = await fresh(id);
  hisaab = d.projects.find((p) => p.name === "Hisaab");
  check("\"it had 200 users\" → the number in that project only", lines(hisaab).some((l) => /200/.test(l)) && !/200/.test(JSON.stringify(d.workExperience)) && JSON.stringify(d.workExperience) === jobBefore);
  r = await say(id, "another project: Raahi, a bus timing app");
  d = await fresh(id);
  check("\"another project\" → a new project; the job and Hisaab untouched", d.projects.length === 2 && JSON.stringify(d.workExperience) === jobBefore && lines(d.projects.find((p) => p.name === "Hisaab")).some((l) => /200/.test(l)) && r.json.data.working.title === "Raahi");

  // ---------- 5. ambiguous: job or project? ----------
  id = seed();
  script = [{ when: /dashboard at tdc/, mini: [["ask_section", { question: "Was the dashboard part of a job at tdc, or your own project?", options: ["experience", "projects"], draft: { fields: { name: "tdc" }, bullets: ["Built a dashboard"] } }], ["reply", { message: "Was the dashboard part of a job at tdc, or your own project?" }]] }];
  r = await say(id, "I made a dashboard at tdc");
  d = await fresh(id);
  const btns = r.json.data.buttons;
  check("ambiguous \"I made a dashboard at tdc\" → asks job or project with 2 buttons, nothing saved", btns.length === 2 && btns[0].label === "a job" && btns[1].label === "a project" && d.workExperience.length === 0 && d.projects.length === 0);
  const before = agentCalls().length;
  r = await tap(id, { id: btns[0].id, value: btns[0].value });
  d = await fresh(id);
  check("…tap \"a job\" → saved in experience; no AI call", r.status === 200 && d.workExperience.length === 1 && d.workExperience[0].company === "tdc" && lines(d.workExperience[0])[0] === "Built a dashboard" && agentCalls().length === before);
  r = await tap(id, { id: btns[0].id, value: "projects" });
  check("…the same question can't be answered twice", r.status === 409);

  // ---------- 6. the real resume ----------
  const LS1 = oid(); const LS2 = oid(); const RF = oid(); const TDC = oid();
  id = seed({ projects: [
    { _id: LS1, name: "Legalsahulat", bullets: ["Built a legal help website for citizens"], technologies: ["React"] },
    { _id: LS2, name: "Legal Sahulat", bullets: ["Added lawyer search by city"], technologies: ["Node.js"] },
    { _id: RF, name: "Raftar", description: "raftar app", technologies: [] },
  ], workExperience: [{ _id: TDC, company: "tdc", position: "Software Intern", endDate: new Date("2024-12-01"), achievements: ["Built APIs for the student app", "Fixed bugs in the admin portal"] }] });
  script = [
    { when: /^fix my resume$/, mini: [["whats_missing", {}], ["reply", { message: "Looking." }]], then: () => [["reply", { message: "Legalsahulat is on your resume twice, Raftar has one line, and your tdc job has no start date. Shall I merge the two Legalsahulat entries?" }]] },
    { when: /^yes merge them$/, mini: (c) => [["merge_entries", { ids: [refOf(c, /^Legalsahulat$/), refOf(c, /^Legal Sahulat$/)], keep: refOf(c, /^Legalsahulat$/) }], ["reply", { message: "Merged. Tell me more about Raftar." }]] },
    { when: /^Raftar is a delivery app/, mini: (c) => [["update_entry", { id: refOf(c, /Raftar/), fields: { tech: ["React Native", "Firebase"] }, bullets: ["Built a delivery app with React Native and Firebase", "Enabled riders to receive orders live"] }], ["reply", { message: "Raftar now has 2 lines." }]] },
    { when: /^I started at tdc in March 2024$/, mini: (c) => [["update_entry", { id: refOf(c, /tdc/), fields: { start: "2024-03" } }], ["reply", { message: "Start date added." }]] },
  ];
  r = await say(id, "fix my resume");
  check("the real resume: names the duplicate, the one-line project and the missing date (no changes)", r.status === 200 && r.json.data.changes.length === 0 && /twice/.test(r.json.data.messages[1].text));
  r = await say(id, "yes merge them");
  r = await say(id, "Raftar is a delivery app I built with React Native and Firebase, riders get orders live");
  r = await say(id, "I started at tdc in March 2024");
  d = await fresh(id);
  const ls = d.projects.filter((p) => /legal/i.test(p.name));
  const raftar = d.projects.find((p) => p.name === "Raftar");
  check("…the duplicate Legalsahulat → one entry with both lines and both tools", ls.length === 1 && lines(ls[0]).length === 2 && ls[0].technologies.includes("React") && ls[0].technologies.includes("Node.js"));
  check("…the Raftar one-liner → 2 real bullets and its tools", lines(raftar).length === 2 && raftar.technologies.includes("Firebase") && !lines(raftar).includes("raftar app"));
  check("…the tdc job → start date March 2024, the rest kept", d.workExperience.length === 1 && d.workExperience[0].startDate.startsWith("2024-03") && lines(d.workExperience[0]).length === 2);
  check("…the score has no duplicate any more", reqS("./utils/resumeScoreV4").scoreV4(d).duplicates.length === 0);

  // ---------- 7. the rules ----------
  id = seed({ projects: [{ _id: oid(), name: "Bazaar", bullets: ["Built a marketplace app with React"], technologies: ["React"] }] });
  calls.length = 0;
  script = [{ when: /^make Bazaar stronger$/, mini: (c) => [["rewrite_entry", { id: refOf(c, /Bazaar/), style: "stronger", bullets: ["Built a marketplace app with React used by 300 sellers"] }], ["reply", { message: "Stronger now." }]],
    strong: (c) => [["rewrite_entry", { id: refOf(c, /Bazaar/), style: "stronger", bullets: ["Developed a React marketplace app for local sellers"] }], ["reply", { message: "Made it stronger. How many sellers used it?" }]] }];
  r = await say(id, "make Bazaar stronger");
  d = await fresh(id);
  check("an invented number (300) is rejected on mini → the turn is redone on the strong model, saved without it", r.status === 200 && agentCalls()[0].model === "gpt-4o-mini" && agentCalls()[1].model === "gpt-4o" && lines(d.projects[0])[0] === "Developed a React marketplace app for local sellers" && !/300/.test(JSON.stringify(d)));
  check("…nothing of the mini attempt saved; logs say the reason only", logs.some((l) => /\[coach-agent\] escalated reason=rejected/.test(l)));

  calls.length = 0;
  script = [{ when: /^add React, Node and Express to skills and set my target role to Web Developer and write a summary$/,
    all: [["set_skills", { add: ["React", "Node", "Express"] }], ["set_target_role", { role: "Web Developer" }], ["write_summary", { text: "Software engineering student who builds web apps with React." }], ["reply", { message: "Done: skills, target role and summary." }]] }];
  r = await say(id, "add React, Node and Express to skills and set my target role to Web Developer and write a summary");
  d = await fresh(id);
  check("3+ changes in one mini turn → redone on the strong model; all saved once", agentCalls().map((c) => c.model).join(",") === "gpt-4o-mini,gpt-4o" && d.targetJob.jobTitle === "Web Developer" && d.skills.length === 4 && /React/.test(d.professionalSummary.summary));
  check("…the card lists each change", r.json.data.changes.map((c) => c.kind).sort().join(",") === "skills,summary,target");
  check("…React not added twice", d.skills.filter((s) => /^react$/i.test(s.name)).length === 1);

  script = [{ when: /^I built Bazaar with Firebase too$/, mini: [["add_entry", { section: "projects", fields: { name: "Bazaar", tech: ["Firebase"] }, bullets: ["Stored orders in Firebase"] }], ["reply", { message: "Added to Bazaar." }]] }];
  r = await say(id, "I built Bazaar with Firebase too");
  d = await fresh(id);
  check("add_entry of an entry already there → it is updated, never a duplicate", d.projects.length === 1 && d.projects[0].technologies.includes("Firebase") && lines(d.projects[0]).length === 2 && r.json.data.changes[0].kind === "updated");

  script = [{ when: /^add these: one two three$/, all: (c) => [["update_entry", { id: refOf(c, /Bazaar/), add_bullets: ["Designed the seller page", "Tested the checkout"] }], ["reply", { message: "Added." }]],
    then: () => [["reply", { message: "Bazaar already has 2 lines, so I merged them." }]] }];
  const n0 = lines((await fresh(id)).projects[0]).length;
  r = await say(id, "add these: one two three");
  d = await fresh(id);
  check("bullets never pass 4", lines(d.projects[0]).length <= 4 && lines(d.projects[0]).length >= n0);
  id = seed({ projects: [{ _id: oid(), name: "Bazaar", bullets: ["Built a marketplace app", "Designed the seller page", "Tested the checkout", "Wrote the docs"] }] });
  script = [{ when: /^it also had a chat$/, strong: (c) => [["update_entry", { id: refOf(c, /Bazaar/), add_bullets: ["Built a chat for buyers"] }], ["reply", { message: "Added." }]], mini: (c) => [["update_entry", { id: refOf(c, /Bazaar/), add_bullets: ["Built a chat for buyers"] }], ["reply", { message: "Added." }]] }];
  r = await say(id, "it also had a chat");
  d = await fresh(id);
  check("a 5th bullet is refused (the model must merge into 4)", lines(d.projects[0]).length === 4 && !lines(d.projects[0]).includes("Built a chat for buyers"));

  id = seed();
  script = [{ when: /^my degree is BE Software Engineering at Mehran$/, all: (c) => [["update_entry", { id: "e1", fields: { grade: "3.6" } }], ["reply", { message: "Saved." }]] },
    { when: /^add my CGPA 3\.4$/, all: [["update_entry", { id: "e1", fields: { grade: "3.4" } }], ["reply", { message: "CGPA added." }]] },
    { when: /^remove grade$/, all: [["remove_field", { path: "e1.grade" }], ["reply", { message: "Grade removed." }]] }];
  await say(id, "my degree is BE Software Engineering at Mehran");
  d = await fresh(id);
  check("a grade the student didn't give is refused", !d.education[0].grade);
  await say(id, "add my CGPA 3.4");
  d = await fresh(id);
  check("\"add my CGPA 3.4\" → the grade added", d.education[0].grade === "3.4");
  r = await say(id, "remove grade");
  d = await fresh(id);
  check("\"remove grade\" → removed, nothing else changed", !d.education[0].grade && d.education[0].institution === "Mehran University" && r.json.data.changes[0].label === "removed the grade from Mehran University");

  // delete: one at once; two or more / everything asks first
  id = seed({ projects: [{ _id: oid(), name: "Alpha", bullets: ["Built Alpha"] }, { _id: oid(), name: "Beta", bullets: ["Built Beta"] }, { _id: oid(), name: "Gamma", bullets: ["Built Gamma"] }] });
  script = [{ when: /^delete Alpha and Beta$/, all: [["delete_entries", { ids: ["p1", "p2"] }], ["reply", { message: "Delete Alpha and Beta? Tap to confirm." }]] },
    { when: /^delete everything$/, all: [["delete_entries", { all: true }], ["reply", { message: "Are you sure you want to clear your whole resume?" }]] },
    { when: /^delete Gamma$/, all: [["delete_entries", { ids: ["p3"] }], ["reply", { message: "Deleted Gamma." }]] }];
  r = await say(id, "delete Alpha and Beta");
  d = await fresh(id);
  const conf = r.json.data.buttons;
  check("deleting 2 entries asks first (yes / no), nothing deleted yet", d.projects.length === 3 && conf.map((b) => b.label).join("|") === "yes, delete|no, keep");
  r = await tap(id, { id: conf[0].id, value: "yes" });
  d = await fresh(id);
  check("…yes → both deleted, Gamma kept", r.status === 200 && d.projects.length === 1 && d.projects[0].name === "Gamma");
  const delTurn = r.json.data.turn;
  r = await call("POST", `/api/resume/ai/agent/${id}/undo`, { tok: T, body: { turn: delTurn } });
  d = await fresh(id);
  check("undo → Alpha and Beta back, in their places", r.status === 200 && d.projects.map((p) => p.name).join(",") === "Alpha,Beta,Gamma");
  r = await say(id, "delete everything");
  d = await fresh(id);
  check("\"delete everything\" → asks to confirm; nothing deleted", d.projects.length === 3 && r.json.data.buttons[0].label === "yes, delete");
  r = await tap(id, { id: r.json.data.buttons[1].id, value: "no" });
  d = await fresh(id);
  check("…no → nothing deleted", d.projects.length === 3 && /nothing was deleted/.test(r.json.data.messages[1].text));
  r = await say(id, "delete Gamma");
  d = await fresh(id);
  check("one named entry → deleted at once", d.projects.length === 2);
  const gTurn = r.json.data.turn;

  // undo after the student edited it in the builder: 409 unless force
  script = [{ when: /^rename Alpha to Alpha App$/, all: [["update_entry", { id: "p1", fields: { name: "Alpha App" } }], ["reply", { message: "Renamed." }]] }];
  r = await say(id, "rename Alpha to Alpha App");
  const renTurn = r.json.data.turn;
  const e1 = (await fresh(id)).projects[0];
  r = await call("POST", `/api/resume/ai/agent/${id}/edit`, { tok: T, body: { field: "projects", entryId: e1._id, bullets: ["Built Alpha with care"] } });
  check("the card's edit → the lines saved", r.status === 200 && lines(r.json.data.resume.projects[0])[0] === "Built Alpha with care");
  r = await call("POST", `/api/resume/ai/agent/${id}/undo`, { tok: T, body: { turn: renTurn } });
  check("undo after an edit since → 409 CHANGED \"undo anyway?\"", r.status === 409 && r.json.code === "CHANGED");
  r = await call("POST", `/api/resume/ai/agent/${id}/undo`, { tok: T, body: { turn: renTurn, force: true } });
  check("…force → undone", r.status === 200 && (await fresh(id)).projects[0].name === "Alpha");
  r = await call("POST", `/api/resume/ai/agent/${id}/undo`, { tok: T, body: { turn: gTurn } });
  check("an older turn can still be undone (Gamma back)", r.status === 200 && (await fresh(id)).projects.some((p) => p.name === "Gamma"));
  r = await call("POST", `/api/resume/ai/agent/${id}/edit`, { tok: T, body: { field: "projects", entryId: e1._id, bullets: ["a", "b", "c", "d", "e"] } });
  check("the card's edit: more than 4 lines refused", r.status === 400);
  script = [{ when: /^add a project Kitab$/, all: [["add_entry", { section: "projects", fields: { name: "Kitab" }, bullets: ["Built a book exchange app"] }], ["reply", { message: "Added Kitab." }]] },
    { when: /^undo that$/, all: [["undo_last", {}], ["reply", { message: "Undone." }]] }];
  await say(id, "add a project Kitab");
  const nK = (await fresh(id)).projects.length;
  r = await say(id, "undo that");
  d = await fresh(id);
  check("\"undo that\" typed → the last turn put back (Kitab gone), its card has no second undo", d.projects.length === nK - 1 && !d.projects.some((p) => p.name === "Kitab") && r.json.data.changes[0].kind === "undone" && r.json.data.turn === null);

  // AI down
  id = seed();
  aiDown = true;
  const snap = JSON.stringify(await fresh(id));
  script = [];
  r = await say(id, "I built a library app");
  check("AI down → 503 friendly message, nothing saved", r.status === 503 && r.json.code === "AI_UNAVAILABLE" && JSON.stringify(await fresh(id)) === snap && !r.json.fallback);
  r = await say(id, "I built a library app");
  check("…twice in a row → the guided coach is offered (fallback)", r.status === 503 && r.json.fallback === true);
  aiDown = false;
  for (let i = h.responses.length - 1; i >= 0; i -= 1) if (h.responses[i].status === 503 && /AI_UNAVAILABLE/.test(h.responses[i].text)) h.responses.splice(i, 1); // expected here

  // the daily cap
  const sid = seed({}, S2);
  process.env.RATE_LIMIT_COACH_AGENT_DAY_MAX = "1";
  script = [{ when: /hello/, all: [["reply", { message: "Hi! Tell me about a project." }]] }];
  r = await say(sid, "hello", { tok: T2 });
  const r2 = await say(sid, "hello again", { tok: T2 });
  check("feat/coach-limits: a student has no turn cap (the old cap at 1: both turns answer)", r.status === 200 && r2.status === 200, `${r.status} ${r2.status}`);
  const aid = seed({}, A);
  const a1 = await say(aid, "hello", { tok: TA });
  const a2 = await say(aid, "hello again", { tok: TA });
  check("…an admin keeps it: the daily cap → 429 AGENT_DAILY_LIMIT with the builder message", a1.status === 200 && a2.status === 429 && a2.json.code === "AGENT_DAILY_LIMIT", `${a1.status} ${a2.status}`);
  r = await tap(sid, { id: "x", value: "y" }, T2);
  check("…taps aren't counted (409 for a stale choice, not 429)", r.status === 409);
  process.env.RATE_LIMIT_COACH_AGENT_DAY_MAX = "200";

  // vague, off-topic: no change
  id = seed();
  script = [{ when: /^what's the weather$/, all: [["reply", { message: "I can't check the weather, but I can help with your resume. What have you built?" }]] }];
  r = await say(id, "what's the weather");
  check("off-topic → a friendly line, no change", r.status === 200 && r.json.data.changes.length === 0 && r.json.data.turn === null);
  script = [{ when: /^نام$/, all: [["reply", { message: "یہ اردو ہے" }]] }];
  EN["نام"] = "name";
  r = await say(id, "نام");
  check("a reply not in English is never shown (a safe English line instead)", r.status === 200 && !/[\u0600-\u06FF]/.test(r.json.data.messages[1].text));

  // cache, history, summary
  const ag = agentCalls();
  const sys0 = ag[0].req.messages[0].content; const tools0 = JSON.stringify(ag[0].req.tools);
  check("the prompt prefix is fixed: the same system prompt and tool schemas in every call (prompt cache)", ag.every((c) => c.req.messages[0].content === sys0 && JSON.stringify(c.req.tools) === tools0) && !/Sana|Karachi|sana@/.test(sys0));
  id = seed();
  script = [{ when: /^note \d+$/, all: [["reply", { message: "Okay." }]] }];
  for (let i = 1; i <= 6; i += 1) await say(id, `note ${i}`);
  const last = agentCalls().slice(-1)[0].req;
  const hist = last.messages.slice(2, -1);
  if (process.env.DEBUG_AGENT) console.log("HIST", hist.length, JSON.stringify(hist.map((m) => m.content.slice(0, 20))), last.messages[last.messages.length - 1].content);
  check("the context: the last 8 messages only, then the new one", hist.length === 8 && last.messages[last.messages.length - 1].content === "note 6");
  check("the compact resume: contact as set / missing, never the email", /"email":"set"/.test(last.messages[1].content) && !/sana@example/.test(last.messages[1].content));

  // logs
  const studentWords = ["Shopify", "Hisaab", "Legalsahulat", "Raftar", "Bazaar", "dashboard", "sana@example", "uncle", "Edhi"];
  check("logs: counts and reason names only, never the student's words", !logs.filter((l) => /coach-agent/.test(l)).some((l) => studentWords.some((w) => l.includes(w))));

  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
