// coach chat v2 (flag coachChatV2 on top of coachAgent; default off), with a scripted fake model (free: no network,
// no database: the harness's in-memory models).
//   1. the 6 example chats (presentation, delegation / coordination, 11:58 submit, group project, society event, peer
//      tutoring): the right chips, the reply in the student's language, nothing saved until the student taps
//   2. confirm: only the accepted items are saved, the rejected ones removed; undo works on a confirmed turn
//   3. evidence: Roman Urdu / Urdu / Sindhi words count; a chip the student never said is dropped
//   4. goals: filled sections are never asked again (the server replaces such a question); at most 2 follow-ups;
//      "skip" always works (no AI)
//   5. language: Urdu and Sindhi replies in their script; an English reply to an Urdu message → the Urdu question;
//      Urdu / Sindhi never reaches the resume
//   6. the 15-skill cap: the item carries the replace-weakest suggestion; confirming it → 422
//   7. flag off: the old agent (saves at once, no proposal)
//   8. logs: no student text
//   node tests/coach-chat-v2/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
for (const k of ["OPENAI_MODEL_COACH_AGENT", "OPENAI_MODEL_COACH_AGENT_STRONG", "COACH_AGENT_TIMEOUT_MS"]) delete process.env[k];
process.env.RATE_LIMIT_COACH_AGENT_DAY_MAX = "500";
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"], ["/api/resume", "./routes/resume.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "ResumeCreationLock", "University", "ProfessionalProfile"] });
// the app with the v2 coach UI says so on every resume call (utils/coachV2Client.js); older apps get the old coach
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": "coach-v3, coach-v4, coach-sort, coach-chat-v2", ...(o.headers || {}) } });
const { check, oid, user, token, fake, coll, reqS } = h;

const logs = [];
const transcript = [];
for (const k of ["log", "warn", "error"]) { const o = console[k]; console[k] = (...a) => { logs.push(a.join(" ")); if (!/^\[coach-agent\]|^\[resume-english|^\[resume-standard|^\[resume-coach-v3\]/.test(String(a[0]))) o(...a); }; }

// ---------- the scripted model ----------
const calls = [];
const EN = {};
let script = []; // [{ when: RegExp, plan: [[tool, args]] | (ctx, req) => [...] }]
const tc = (name, args) => ({ id: `t${Math.random().toString(36).slice(2, 8)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const ctxOf = (req) => JSON.parse(req.messages[1].content.replace(/^CONTEXT /, ""));
const lastUser = (req) => [...req.messages].reverse().find((m) => m.role === "user").content;
const fakeAi = { chat: { completions: { create: async (req) => {
  const sys = req.messages[0].content;
  if (/Translate the student's message into plain English/.test(sys)) {
    const u = req.messages[1].content;
    calls.push({ kind: "translate" });
    return { choices: [{ message: { content: JSON.stringify({ english: EN[u] || u }) } }] };
  }
  if (/Translate each text into professional resume English/.test(sys)) return { choices: [{ message: { content: JSON.stringify({ english: JSON.parse(req.messages[1].content).texts }) } }] };
  const u = lastUser(req);
  const tail = req.messages[req.messages.length - 1];
  calls.push({ kind: "agent", v2: /COACH CHAT V2 RULES/.test(sys), user: u, ctx: ctxOf(req), tools: req.tools.map((t) => t.function.name) });
  if (tail.role === "tool") return { choices: [{ message: { tool_calls: [tc("reply", { reply: "Theek hai 👍", reply_language: "roman_ur", next_goal: "done" })] } }] };
  const s = script.find((x) => x.when.test(u));
  let plan = s ? s.plan : [["reply", { reply: "Aur batao?", reply_language: "roman_ur", next_goal: "done" }]];
  if (typeof plan === "function") plan = plan(ctxOf(req), req);
  return { choices: [{ message: { tool_calls: plan.map(([n, a]) => tc(n, a)) } }], usage: { prompt_tokens: 1000, completion_tokens: 60 } };
} } } };
reqS("./services/coachAgent")._setClient(fakeAi);
reqS("./services/resumeCoach")._setClient(fakeAi);
const R = (reply, lang, goal, chips) => ["reply", { reply, reply_language: lang, next_goal: goal, ...(chips ? { chips } : {}) }];
const chip = (label, evidence) => ({ label, section: "skills", evidence });

const P = oid();
fake.seed(coll("User"), [user(P, "student", "Sana Example", { city: "Karachi" })]);
const T = token(P, "student");
const SCRIPT_RE = /[\u0600-\u06FF]/;

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_COACH", "COACH_AGENT", "COACH_CHAT_V2"]) process.env["FLAG_" + f] = "on";
  const Resume = reqS("./models/Resume");
  const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
  const base = (extra = {}) => ({ user: P, personalInfo: { firstName: "Sana", lastName: "Example", email: "sana@example.org", city: "Karachi" }, settings: { track: "fresher" }, targetJob: { jobTitle: "Marketing Intern" },
    education: [{ _id: oid(), institution: "Indus University", degree: "BBA", startDate: new Date("2022-09-01"), endDate: new Date("2026-06-01") }],
    projects: [{ _id: oid(), name: "Society Instagram Page", bullets: ["Designed posts in Canva for the society page", "Planned a weekly posting calendar for the page"] }],
    skills: [{ name: "Canva", group: "tools" }, { name: "Microsoft Excel", group: "tools" }, { name: "Figma", group: "tools" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [], ...extra });
  const seed = (extra) => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...base(extra) }]); return id; };
  const say = async (id, text, label) => {
    const r = await call("POST", `/api/resume/ai/agent/${id}`, { tok: T, body: { text } });
    const d = r.json && r.json.data;
    transcript.push(`[${label}] Student: ${text}`);
    if (d) transcript.push(`[${label}] Coach (${d.reply_language}): ${d.reply}${d.chips && d.chips.length ? `   chips: ${d.chips.map((c) => `[${c.label}]`).join(" ")}` : ""}`);
    return r;
  };
  const confirm = async (id, accept, reject = [], label) => {
    const r = await call("POST", `/api/resume/ai/agent/${id}/confirm`, { tok: T, body: { accept, reject } });
    if (label) transcript.push(`[${label}] (taps: ${accept.length} yes, ${reject.length} no) Coach: ${r.json && r.json.data ? r.json.data.messages[0].text : r.status}`);
    return r;
  };
  const skillNames = async (id) => (await fresh(id)).skills.map((s) => s.name);
  const labels = (d) => (d.chips || []).map((c) => c.label).join(",");

  // ---------- 1. the 6 example chats ----------
  // 1) presentation
  script = [
    { when: /^Mai CV bana rhi hoon/, plan: [R("Class mein presentation kon deta hai? 🙂", "roman_ur", "soft_skills")] },
    { when: /^mai hi deti hoon/, plan: [R("Wah! Ye dono skills add kar dein? 👇", "roman_ur", "soft_skills", [chip("Presentation skills", "mai hi deti hoon"), chip("Verbal communication", "mai hi deti hoon")])] },
  ];
  const c1 = seed();
  const before1 = await skillNames(c1);
  let r = await say(c1, "Mai CV bana rhi hoon skills mein kya likhun?", "1 presentation");
  check("1a. Roman Urdu in → Roman Urdu out, about real life (\"class mein presentation kon deta hai?\"), goal soft skills", r.status === 200 && r.json.data.reply_language === "roman_ur" && /presentation kon deta hai/.test(r.json.data.reply) && r.json.data.next_goal === "soft_skills", JSON.stringify(r.json));
  r = await say(c1, "mai hi deti hoon", "1 presentation");
  const d1 = r.json.data;
  check("1b. chips: [Presentation Skills] [Verbal Communication], each with the student's words as evidence", labels(d1) === "Presentation Skills,Verbal Communication" && d1.chips.every((c) => c.section === "skills" && c.evidence === "mai hi deti hoon"), JSON.stringify(d1.chips));
  check("1c. nothing saved before the tap (the resume's skills unchanged; the preview shows them)", JSON.stringify(await skillNames(c1)) === JSON.stringify(before1) && d1.saved === false && d1.preview.skills.length === before1.length + 2);
  const ids1 = d1.proposal.items.map((x) => x.id);
  r = await confirm(c1, [ids1[0]], [ids1[1]], "1 presentation");
  const after1 = await fresh(c1);
  check("2a. confirm: only the accepted chip is saved (Presentation Skills, soft); the rejected one is gone", r.status === 200 && r.json.data.saved === 1 && r.json.data.rejected === 1 && after1.skills.some((s) => s.name === "Presentation Skills" && s.group === "soft") && !after1.skills.some((s) => s.name === "Verbal Communication") && r.json.data.proposal.items.length === 0, JSON.stringify(r.json.data && r.json.data.proposal));
  check("2b. the confirm message is in the student's language", r.json.data.messages[0].text === "Resume mein save ho gaya ✅");
  const u1 = await call("POST", `/api/resume/ai/agent/${c1}/undo`, { tok: T, body: { turn: r.json.data.turn } });
  check("2c. a confirmed turn can be undone like any agent turn", u1.status === 200 && JSON.stringify(await skillNames(c1)) === JSON.stringify(before1), `${u1.status} ${JSON.stringify(await skillNames(c1))}`);
  const again = await confirm(c1, [ids1[0]]);
  check("2d. confirming an item that's already gone → 409 NOTHING_PENDING", again.status === 409 && again.json.code === "NOTHING_PENDING");

  // 2) delegation / coordination (+ an invented chip the student never said)
  script = [{ when: /baant/, plan: [R("Zabardast, aap ne team sambhali! Ye add karein?", "roman_ur", "activities", [chip("Delegation", "sbko kaam baant ke diya"), chip("Coordination", "meetings k liye sbke peeche bhaga"), chip("Leadership", "I led the whole society")])] }];
  const c2 = seed();
  r = await say(c2, "sbko kaam baant ke diya, meetings k liye sbke peeche bhaga", "2 delegation");
  check("1d. [Delegation] [Coordination] from Roman Urdu evidence; the invented [Leadership] (never said) dropped", labels(r.json.data) === "Delegation,Coordination", labels(r.json.data));
  check("3a. dropped by rule name in the log (no text)", logs.some((l) => /v2 turn .*rules=.*chip_evidence_not_said:1/.test(l)));

  // 3) 11:58 submit
  script = [{ when: /11:58/, plan: [R("Last minute hero 😄 ye dono lagayein?", "roman_ur", "soft_skills", [chip("Time management", "11:58 pe submit hote thay"), chip("Working under pressure", "11:58 pe submit hote thay")])] }];
  const c3 = seed();
  r = await say(c3, "11:58 pe submit hote thay", "3 deadline");
  check("1e. \"11:58 pe submit\" → [Time Management] [Working Under Pressure]", labels(r.json.data) === "Time Management,Working Under Pressure", labels(r.json.data));

  // 4) group project: chips + an English project entry, both pending
  EN["sbka part mene jora, spelling b theek ki"] = "I joined everyone's part of the group assignment and fixed the spelling";
  script = [{ when: /sbka part/, plan: [
    ["add_entry", { section: "projects", fields: { name: "Group assignment" }, bullets: ["Combined every member's part into the final group assignment", "Fixed the spelling across the group assignment"] }],
    R("Nice! Project aur 2 skills suggest kiye hain 👇", "roman_ur", "activities", [chip("Teamwork", "sbka part mene jora"), chip("Attention to detail", "spelling b theek ki")]),
  ] }];
  const c4 = seed();
  const p4 = (await fresh(c4)).projects.length;
  r = await say(c4, "sbka part mene jora, spelling b theek ki", "4 group project");
  const d4 = r.json.data;
  check("1f. [Teamwork] [Attention to Detail] + a project suggestion; nothing on the resume yet", labels(d4) === "Teamwork,Attention to Detail" && d4.proposal.items.some((x) => x.kind === "entry" && x.section === "projects") && (await fresh(c4)).projects.length === p4, JSON.stringify(d4.proposal));
  const projItem = d4.proposal.items.find((x) => x.kind === "entry");
  check("2f. (Batch 4) an entry item carries its field, name and lines for the app's card (Add / Edit / Skip), new: true", projItem.field === "projects" && /Group Assignment/i.test(projItem.title) && projItem.lines.length === 2 && /Combined every member/.test(projItem.lines[0]) && projItem.isNew === true, JSON.stringify(projItem));
  r = await confirm(c4, [projItem.id]);
  const a4 = await fresh(c4);
  const gp = a4.projects.find((p) => /Group Assignment/i.test(p.name));
  check("2e. the project saved on its own tap (English bullets); the two chips still pending", r.status === 200 && gp && gp.bullets.length === 2 && !SCRIPT_RE.test(JSON.stringify(gp)) && r.json.data.proposal.items.length === 2, JSON.stringify(gp));

  // 5) society event (guests / uncle)
  script = [{ when: /guests ko/, plan: [R("Event ka mahaul sambhal liya 👏 ye add karein?", "roman_ur", "activities", [chip("Interpersonal skills", "guests ko bithaya"), chip("Problem solving", "uncle ko sort kia")])] }];
  const c5 = seed();
  r = await say(c5, "guests ko bithaya, uncle ko sort kia", "5 society event");
  check("1g. [Interpersonal Skills] [Problem Solving]", labels(r.json.data) === "Interpersonal Skills,Problem Solving", labels(r.json.data));

  // 6) peer tutoring
  script = [{ when: /samjhata/, plan: [R("Matlab aap class ke tutor ho 😄 ye add karein?", "roman_ur", "activities", [chip("Peer tutoring", "sbko mai hi samjhata hoon")])] }];
  const c6 = seed();
  r = await say(c6, "sbko mai hi samjhata hoon", "6 peer tutoring");
  check("1h. [Peer Tutoring]", labels(r.json.data) === "Peer Tutoring", labels(r.json.data));
  check("1i. the six chats: the model got the v2 prompt and tools (no skill-adding tool, a structured reply)", calls.filter((c) => c.kind === "agent").every((c) => c.v2 && !c.tools.includes("undo_last") && c.tools.includes("reply")));

  // ---------- 3. evidence in Urdu and Sindhi; Urdu never reaches the resume ----------
  script = [
    { when: /مہمانوں/, plan: [R("مہمانوں کو سنبھالنا بڑی بات ہے 👏 یہ شامل کریں؟", "ur", "activities", [chip("Interpersonal skills", "مہمانوں کو بٹھایا"), chip("Problem solving", "انکل کا مسئلہ حل کیا"), chip("پریزنٹیشن", "مہمانوں کو بٹھایا")])] },
    { when: /سڀني/, plan: [R("واهه! توهان ته ڪلاس جا استاد آهيو 😄 هي شامل ڪريون؟", "sd", "activities", [chip("Peer tutoring", "سڀني کي مان ئي سمجهائيندو آهيان")])] },
    { when: /ویب سائٹ/, plan: [["add_entry", { section: "projects", fields: { name: "ویب سائٹ" }, bullets: ["میں نے ویب سائٹ بنائی"] }], R("Nice website!", "en", "activities")] },
  ];
  const c7 = seed();
  r = await say(c7, "مہمانوں کو بٹھایا، انکل کا مسئلہ حل کیا", "Urdu");
  check("3b. Urdu evidence counts: [Interpersonal Skills] [Problem Solving]; the Urdu-label chip dropped", labels(r.json.data) === "Interpersonal Skills,Problem Solving", labels(r.json.data));
  check("5a. Urdu in → the reply in Urdu script (reply_language ur)", r.json.data.reply_language === "ur" && SCRIPT_RE.test(r.json.data.reply));
  const c8 = seed();
  r = await say(c8, "سڀني کي مان ئي سمجهائيندو آهيان", "Sindhi");
  check("3c. Sindhi evidence counts: [Peer Tutoring]; Sindhi detected by its own letters, the reply in Sindhi", labels(r.json.data) === "Peer Tutoring" && r.json.data.reply_language === "sd" && /[ڪڳڱڻٿٻڄڀڦڍڊڏڌٺٽڇڃ]/.test(r.json.data.reply), JSON.stringify(r.json.data.reply));
  const c9 = seed();
  r = await say(c9, "میں نے ویب سائٹ بنائی", "Urdu");
  check("5b. an English reply to an Urdu message → replaced by the Urdu question; the Urdu entry never became a suggestion", r.json.data.reply_language === "ur" && SCRIPT_RE.test(r.json.data.reply) && !r.json.data.proposal.items.length, JSON.stringify(r.json.data));
  for (const id of [c7, c8]) { const d = (await call("GET", `/api/resume/ai/agent/${id}`, { tok: T })).json.data; await confirm(id, d.proposal.items.map((x) => x.id)); }
  const all = [await fresh(c7), await fresh(c8), await fresh(c9), await fresh(c1), await fresh(c4)];
  check("5c. after every confirm: no Urdu or Sindhi anywhere on the resumes", all.every((x) => !SCRIPT_RE.test(JSON.stringify({ skills: x.skills, projects: x.projects, activities: x.activities, workExperience: x.workExperience, summary: x.professionalSummary }))));

  // ---------- 4. goals ----------
  script = [{ when: /^kya likhun/, plan: (ctx) => { calls.push({ kind: "ctx", ctx }); return [R("Apne projects ke baare mein batao?", "roman_ur", "projects")]; } }];
  const c10 = seed();
  r = await say(c10, "kya likhun", "filled");
  const sent = calls.filter((c) => c.kind === "agent").pop().ctx;
  check("4a. the context's goals: filled sections (target role, education, projects, skills) not in the open list", ["target_role", "education", "projects", "skills"].every((g) => sent.goals.filled.includes(g) && !sent.goals.open.includes(g)) && sent.goals.open.includes("soft_skills"), JSON.stringify(sent.goals));
  check("4b. the model asked about a filled section (projects) → replaced by the first open goal's question", r.json.data.next_goal === "activities" && /society, club ya event/.test(r.json.data.reply), JSON.stringify(r.json.data));
  script = [{ when: /^(acha|hmm|ok ji|theek)/, plan: [R("Aur koi presentation ya speech?", "roman_ur", "soft_skills")] }];
  const c11 = seed();
  const goalsSeen = [];
  for (const t of ["acha", "hmm", "ok ji", "theek"]) { r = await say(c11, t, "follow-ups"); goalsSeen.push(r.json.data.next_goal); }
  check("4c. at most 2 follow-ups on one goal: the 4th question moves on", JSON.stringify(goalsSeen.slice(0, 3)) === JSON.stringify(["soft_skills", "soft_skills", "soft_skills"]) && goalsSeen[3] !== "soft_skills", JSON.stringify(goalsSeen));
  const before = calls.filter((c) => c.kind === "agent").length;
  r = await say(c11, "skip", "skip");
  check("4d. \"skip\" always works: no AI call, a new goal, the question in the student's language", calls.filter((c) => c.kind === "agent").length === before && r.status === 200 && r.json.data.next_goal !== goalsSeen[3] && r.json.data.reply_language === "roman_ur" && /^Sahi/.test(r.json.data.reply), JSON.stringify(r.json.data));
  r = await say(c11, "chhoro", "skip");
  check("4e. \"chhoro\" works the same", r.status === 200 && calls.filter((c) => c.kind === "agent").length === before);

  // ---------- 6. the 15-skill cap ----------
  const fifteen = ["Canva", "Figma", "Microsoft Excel", "Google Sheets", "Teamwork", "Leadership", "Communication", "Time Management", "Problem Solving", "Critical Thinking", "Adaptability", "Public Speaking", "Creativity", "Negotiation", "Empathy"];
  script = [{ when: /baant/, plan: [R("Ye add karein?", "roman_ur", "activities", [chip("Delegation", "sbko kaam baant ke diya")])] }];
  const c12 = seed({ skills: fifteen.map((name) => ({ name })) });
  r = await say(c12, "sbko kaam baant ke diya", "cap");
  const capItem = r.json.data.proposal.items[0];
  check("6a. the 16th skill is still suggested, with the replace-weakest suggestion (never dropped silently)", capItem && capItem.label === "Delegation" && capItem.suggestion && capItem.suggestion.action === "replace_weakest", JSON.stringify(capItem));
  r = await confirm(c12, [capItem.id]);
  check("6b. confirming it → 422 RESUME_STANDARD with the suggestion; the 15 stay", r.status === 422 && r.json.code === "RESUME_STANDARD" && r.json.suggestion && (await fresh(c12)).skills.length === 15, JSON.stringify(r.json));
  // Batch 4: the student picks "replace weakest" → confirm { accept, replace: { id: weakest } }
  const weakest = capItem.suggestion.remove;
  r = await call("POST", `/api/resume/ai/agent/${c12}/confirm`, { tok: T, body: { accept: [capItem.id], replace: { [capItem.id]: "Not On The Resume" } } });
  check("6c. replace with a skill that isn't on the resume → 409 NOT_ON_RESUME, nothing saved", r.status === 409 && r.json.code === "NOT_ON_RESUME" && (await fresh(c12)).skills.length === 15, JSON.stringify(r.json));
  r = await call("POST", `/api/resume/ai/agent/${c12}/confirm`, { tok: T, body: { accept: [capItem.id], replace: { [capItem.id]: weakest } } });
  const a12 = await fresh(c12);
  check(`6d. replace weakest ("${weakest}") → saved: still 15, Delegation in, "${weakest}" out`, r.status === 200 && r.json.data.saved === 1 && r.json.data.replaced === 1 && a12.skills.length === 15 && a12.skills.some((s) => s.name === "Delegation") && !a12.skills.some((s) => s.name === weakest), `${r.status} ${JSON.stringify(a12.skills.map((s) => s.name))}`);
  const u12 = await call("POST", `/api/resume/ai/agent/${c12}/undo`, { tok: T, body: { turn: r.json.data.turn } });
  const b12 = await fresh(c12);
  check("6e. undo puts it back the way it was: the replaced skill back, Delegation gone", u12.status === 200 && JSON.stringify(b12.skills.map((s) => s.name)) === JSON.stringify(fifteen), JSON.stringify(b12.skills.map((s) => s.name)));
  r = await call("POST", `/api/resume/ai/agent/${c12}/confirm`, { tok: T, body: { accept: [], reject: ["zz"], replace: { zz: "Canva" } } });
  check("6f. replace without accepting the item: ignored (nothing taken off)", (await fresh(c12)).skills.length === 15 && r.status === 409);
  r = await call("POST", `/api/resume/ai/agent/${c12}/confirm`, { tok: T, body: { accept: ["i9"], replace: "Canva" } });
  check("6g. a bad replace (not an object) is ignored", r.status === 409 && (await fresh(c12)).skills.length === 15);

  // ---------- 7. flag off: the old agent ----------
  delete process.env.FLAG_COACH_CHAT_V2;
  script = [{ when: /I know Excel and Canva/, plan: [["set_skills", { add: ["Google Sheets"] }], ["reply", { message: "Added Google Sheets to your skills." }]] }];
  const c13 = seed();
  r = await call("POST", `/api/resume/ai/agent/${c13}`, { tok: T, body: { text: "I know Excel and Canva and Google Sheets" } });
  const last = calls.filter((c) => c.kind === "agent").pop();
  check("7a. flag off: the old prompt and tools, saved at once, no proposal", r.status === 200 && !last.v2 && last.tools.includes("undo_last") && r.json.data.proposal === undefined && (await skillNames(c13)).includes("Google Sheets"), JSON.stringify(r.json.data && Object.keys(r.json.data)));
  const cf = await call("POST", `/api/resume/ai/agent/${c13}/confirm`, { tok: T, body: { accept: ["i1"] } });
  check("7b. flag off: the confirm route is not there (404)", cf.status === 404);
  process.env.FLAG_COACH_CHAT_V2 = "on";

  // ---------- 8. logs ----------
  const said = ["baant", "samjhata", "mai hi deti", "11:58", "guests", "مہمان", "سڀني", "spelling"];
  const agentLogs = logs.filter((l) => /^\[coach-agent\]/.test(l));
  check("8. the coach's logs carry counts and rule names only, no student text", agentLogs.length > 5 && agentLogs.every((l) => !said.some((w) => l.includes(w))));

  // ---------- 9. casual, peer-style fixed questions; the tone rule ----------
  const V = reqS("./services/coachAgent/chatV2");
  const goalsAll = ["target_role", "education", "projects", "experience", "activities", "soft_skills", "skills", "summary", "done", "chips"];
  const POLITE = { roman_ur: /\baap\b/i, ur: /آپ/, sd: /توهان/ };
  const rowOf = (g) => V.Q[g];
  check("9a. every fixed question exists in all 4 languages, casual and formal", goalsAll.every((g) => ["en", "roman_ur", "ur", "sd"].every((l) => rowOf(g)[l] && rowOf(g).formal[l])));
  check("9b. casual questions never use aap / آپ / توهان (peer style: tum / تم / تون)", goalsAll.every((g) => ["roman_ur", "ur", "sd"].every((l) => !POLITE[l].test(rowOf(g)[l]))), goalsAll.flatMap((g) => ["roman_ur", "ur", "sd"].filter((l) => POLITE[l].test(rowOf(g)[l])).map((l) => g + ":" + l)).join(","));
  check("9c. each fixed question is in its own language and passes the reply rules (casual and formal)", goalsAll.every((g) => ["en", "roman_ur", "ur", "sd"].every((l) => V.replyOk(V.question(g, l, {}), l) && V.replyOk(V.question(g, l, {}, { formal: true }), l, { formal: true }))), goalsAll.flatMap((g) => ["en", "roman_ur", "ur", "sd"].filter((l) => !V.replyOk(V.question(g, l, {}), l)).map((l) => g + ":" + l + ":" + V.replyIssues(V.question(g, l, {}), l))).join(" | "));
  check("9d. the peer-style lines: \"class mein presentation kon deta hai?\", \"to yehi likho na\"", /Class mein presentation kon deta hai\?/.test(V.question("soft_skills", "roman_ur", {})) && /To yehi likho na/.test(V.chipsLine("roman_ur")));
  check("9e. formal: no emoji, the polite form", !/\p{Extended_Pictographic}/u.test(V.question("projects", "roman_ur", {}, { formal: true })) && /\bAap\b|\baap\b/.test(V.question("projects", "roman_ur", {}, { formal: true })) && /آپ/.test(V.question("projects", "ur", {}, { formal: true })));
  check("9f. tone rule: a casual student gets no \"aap\" (reply_tone_aap); a formal one may", V.replyIssues("Zabardast, aap ne team sambhali!", "roman_ur").includes("reply_tone_aap") && !V.replyIssues("Aap ne team sambhali, zabardast.", "roman_ur", { formal: true }).includes("reply_tone_aap") && V.replyIssues("آپ نے ٹیم سنبھالی!", "ur").includes("reply_tone_aap"));
  script = [{ when: /baant/, plan: [R("Zabardast, aap ne team sambhali! Ye add karein?", "roman_ur", "activities", [chip("Delegation", "sbko kaam baant ke diya")])] }];
  const c14 = seed();
  r = await say(c14, "sbko kaam baant ke diya", "tone");
  check("9g. a casual student's \"aap\" reply is replaced by the casual chips line; the chip stays", r.json.data.reply === V.chipsLine("roman_ur") && labels(r.json.data) === "Delegation" && logs.some((l) => /v2 turn .*reply_tone_aap:1.*fallback=1/.test(l)), r.json.data.reply);
  script = [{ when: /^I would like/, plan: [R("Thank you. Could you tell me about a society or club you were part of?", "en", "activities")] }];
  const c15 = seed();
  r = await say(c15, "I would like to add my university activities to my resume.", "formal");
  check("9h. a formal English student: detected as formal, the polite reply kept as written", r.json.data.reply === "Thank you. Could you tell me about a society or club you were part of?", r.json.data.reply);

  console.log("\n-- sample transcripts (fake data)");
  for (const l of transcript) console.log(`   ${l}`);
  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
