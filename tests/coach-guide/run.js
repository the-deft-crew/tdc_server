// feat/coach-guide (coach v3 + X-Resume-Client: coach-v3), on fake-mongo with a fake OpenAI (no network, no key):
//   - a question in the chat: a short answer (AI within the daily cap; the stored mini-guide on cap / AI failure / an
//     invented number), then the same question again
//   - "how to write this": a guide card (what good looks like, a weak and a strong example)
//   - "what i improved" on every rewrite (max 3 reasons)
//   - checks: informal email (keep it if they insist), phone → +92, name capitals, city aliases, a vague target → 3 role
//     chips, a misfit target → keep or switch, degree names, years, CGPA ("add it if it's 3.0 or above")
//   - an entry with only a name: a warning with "add now" / "later"; "later" = a draft (not on the PDF)
//   - 2 unclear answers: what's missing and how to add it later
//   - skills as a chip step inside the budget; the why line before a section's first question; one inline tip
//   - the finish card: a real before/after diff (edits after the chat update it), "worth adding"
//   - the AI failing: logged (type, model, route; no text), retried once, the plain "busy" message, the answer kept for
//     "try again", admins alerted past a threshold
//   - the admin page: counts only
//   - the old app (no header): the V2 chat, unchanged
//   node tests/coach-guide/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
delete process.env.OPENAI_MODEL_COACH;
delete process.env.OPENAI_MODEL;
process.env.COACH_AI_ALERT_THRESHOLD = "3";
const h = require("../hiring-fixes/harness")(process.argv[2], {
  extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"], ["/api/analytics", "./routes/analytics.routes"]],
  models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "University", "ProfessionalProfile", "CoachEvent", "Notification"],
});
const { check, oid, user, token, fake, coll, reqS } = h;
const fs = require("fs");
const V3 = { "x-resume-client": "coach-v3" };

const P = {}; const T = {}; const R = {};
const blank = { personalInfo: {}, education: [], projects: [], skills: [], workExperience: [], activities: [], certifications: [], awards: [], languages: [] };
const people = [
  // the two sample chats
  ["ayesha", "Ayesha Fresher", { phone: "0300 2220001", city: "Lahore" }, { settings: { track: "fresher" } }],
  ["bilal", "bilal ahmed", { email: "", phone: "", city: "" }, { settings: { track: "fresher" } }],
  // the other checks
  ["misfit", "Mona Misfit", { phone: "0300 2220003", city: "Karachi" }, { settings: { track: "fresher" },
    education: [{ institution: "FAST Karachi", degree: "BS Computer Science", startDate: new Date("2022-09-01"), endDate: new Date("2026-06-01") }] }],
  ["years", "Yasir Years", { phone: "0300 2220004", city: "Karachi" }, { settings: { track: "fresher" }, targetJob: { jobTitle: "hr intern" } }],
  ["busy", "Bushra Busy", { phone: "0300 2220005", city: "Karachi" }, { settings: { track: "fresher" } }],
  ["capq", "Kashif Cap", { phone: "0300 2220006", city: "Karachi" }, { settings: { track: "fresher" } }],
  ["old", "Omar Old", { phone: "0300 2220007", city: "Karachi" }, { settings: { track: "fresher" } }],
];
for (const [k, name, extra, resume] of people) {
  P[k] = oid(); R[k] = oid();
  fake.seed(coll("User"), [user(P[k], "student", name, extra)]);
  const r = { ...blank, ...JSON.parse(JSON.stringify(resume)) };
  for (const f of ["education", "projects"]) r[f] = (r[f] || []).map((e) => ({ _id: oid(), ...e }));
  fake.seed(coll("Resume"), [{ _id: R[k], user: P[k], ...r }]);
  T[k] = token(P[k], "student");
}
const ADMIN = oid();
fake.seed(coll("User"), [user(ADMIN, "admin", "Ada Admin")]);
T.admin = token(ADMIN, "admin");

// ---------- the fake OpenAI ----------
const PULL = {
  "data analyst intern": { targetRole: "data analyst intern" },
  "bscs at FAST Karachi, 2022 – 2026": { programme: "bscs", university: "FAST Karachi" },
  "Library app": { name: "Library app" },
  "I built a budget tracker in Python for my programming class": { name: "Budget tracker", did: ["built a budget tracker in Python for my programming class"], tools: ["Python"] },
  "15 classmates use it to track their spending": { result: "15 classmates use it to track their spending" },
  "Bilal": { firstName: "bilal", lastName: "ahmed" },
  "khi": { city: "khi" },
  "any job": {},
  "bba from iobm, 2023 – 2027": { programme: "bba", university: "IoBM" },
  "accounts intern": { targetRole: "accounts intern" },
  "BBA at IBA Karachi, 2026 – 2022": { programme: "BBA", university: "IBA Karachi" },
  "BBA at IBA Karachi, 2022 – 2026": { programme: "BBA", university: "IBA Karachi" },
  "marketing intern": { targetRole: "marketing intern" },
};
const calls = []; let aiDown = false; let answerMode = "ok";
reqS("./services/resumeCoach")._setClient({
  chat: { completions: { create: async (req) => {
    const sys = req.messages[0].content; const u = JSON.parse(req.messages[1].content || "{}");
    const kind = /Say what kind it is/.test(sys) ? "triage" : /From a student's answer/.test(sys) ? "pull" : /Rewrite one resume entry as 2 or 3 bullets/.test(sys) ? "rewrite"
      : /Write 2 resume summaries/.test(sys) ? "summaryV3" : /Ask the student one short/.test(sys) ? "probe" : /spelling mistakes/.test(sys) ? "spelling"
      : /Answer the student's question/.test(sys) ? "answer" : "other";
    calls.push(kind);
    if (aiDown) { const e = new Error("upstream said: secret details about the student's answer"); e.name = "APIError"; e.status = 503; throw e; }
    let out = {};
    if (kind === "triage") out = { kind: /\?\s*$/.test(u.answer) ? "question" : "answer", language: "en", english: u.answer };
    else if (kind === "pull") out = PULL[u.answer] || {};
    else if (kind === "rewrite") { const d = (u.facts && u.facts.did) || []; const res = u.facts && u.facts.result; out = { bullets: d.slice(0, 1).map((x) => { const t = x.replace(/\bmy\b/gi, "a"); return `${t.charAt(0).toUpperCase()}${t.slice(1)}${res ? `; ${res}` : ""}`; }), fixed: [] }; }
    else if (kind === "summaryV3") out = { summaries: [`${u.programme || "Degree"} student at ${u.university || "university"} aiming for a ${u.targetRole || "role"} role. ${(u.kept || []).slice(0, 2).join(". ")}.`] };
    else if (kind === "probe") out = null;
    else if (kind === "spelling") out = { mistakes: [] };
    else if (kind === "answer") {
      out = answerMode === "invent"
        ? { answer: "You led a team of 25 people. Say so.", example: "Led 25 people" }
        : { answer: "Write projects from your classes: what you built, the tool, and what came out of it. Excel or Java both count. Your target is " + (u.targetRole || "a role") + ".", example: "Built a library app in Java for 30 students" };
    }
    return { choices: [{ message: { content: JSON.stringify(out || {}) } }] };
  } } },
});

const Resume = reqS("./models/Resume");
const CoachEvent = reqS("./models/CoachEvent");
const events = reqS("./services/coachEvents");
const guide = reqS("./services/coachGuide");
const render = reqS("./utils/resumeRender");
const fresh = async (k) => JSON.parse(JSON.stringify(await Resume.findById(R[k]).lean()));
const msgs = (r) => r.json?.data?.messages || [];
const texts = (r) => msgs(r).filter((m) => !m.card).map((m) => m.text);
const last = (r) => texts(r).pop() || "";
const all = (r) => texts(r).join(" | ");
const chips = (r) => r.json?.data?.chips || [];
const transcripts = {};
const tipsOf = {}; const tipsPerReply = [];
const log = (k, who, t) => { (transcripts[k] = transcripts[k] || []).push(`${who}: ${t}`); };
const show = (k, r) => {
  const tp = msgs(r).filter((m) => m.tip); tipsPerReply.push(tp.length); tipsOf[k] = [...(tipsOf[k] || []), ...tp.map((m) => `${m.tip.key}:${m.tip.entryId || ""}`)];
  for (const m of msgs(r)) log(k, "coach", m.card ? `[added] ${m.card.title}${(m.card.improved || []).length ? ` (improved: ${m.card.improved.join(" · ")})` : ""}` : m.guide ? `[guide card] ${m.text}` : m.answer ? `[answer, ${m.answer.source}] ${m.text}` : m.tip ? `[tip] ${m.text}` : m.text);
  const s = r.json?.data?.suggestions; if (s && s.items) log(k, "coach", `[preview] ${s.items.join(" / ")}`);
  if (chips(r).length) log(k, "coach", `[chips] ${chips(r).join(" · ")}`);
  const f = r.json?.data?.finish; if (f) log(k, "coach", `[finish] score ${f.before} → ${f.after}; added: ${f.added.map((a) => `${a.n} ${a.section}`).join(", ") || "nothing"}; worth adding: ${(f.worthAdding || []).map((w) => w.label).join(", ")}`);
};
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { ...(o.v2 ? {} : V3), ...(o.headers || {}) } });
const open = async (k, o = {}) => { const r = await call("GET", `/api/resume/ai/chat/${R[k]}`, { tok: T[k], ...o }); show(k, r); return r; };
const say = async (k, text, o = {}) => { log(k, "student", text); const r = await call("POST", `/api/resume/ai/chat/${R[k]}`, { tok: T[k], body: { text }, ...o }); show(k, r); return r; };
const keep = async (k, r) => { const s = r.json.data.suggestions; log(k, "student", "[✓ keep]"); const x = await call("POST", `/api/resume/ai/chat/${R[k]}/keep`, { tok: T[k], body: { entryId: s.entryId, lines: s.items, kind: s.kind === "summary" ? "summary" : undefined } }); show(k, x); return x; };
const settle = () => new Promise((res) => setTimeout(res, 30));

(async () => {
  const server = h.start();
  process.env.FLAG_RESUME_COACH_V3 = "on"; process.env.FLAG_RESUME_COACH = "on"; process.env.FLAG_RESUME_V2 = "on";
  let r; let d;

  console.log("-- unit: questions, guide cards, what i improved, checks");
  check("a question is a question", ["what should i write if i have no experience?", "should i add my matric marks", "how do i write a project", "is my cgpa needed"].every(guide.isQuestion));
  check("…an answer is not", !["I built a library app in Java", "BBA at IBA", "what?", "how to write this", "data analyst intern"].some(guide.isQuestion));
  check("question topics (counted, never the text)", guide.questionTopic("is my CGPA needed?") === "cgpa" && guide.questionTopic("how do I write a project?") === "projects" && guide.questionTopic("why?") === "other");
  const card = guide.guideCard("projects", {});
  check("guide card: what good looks like, a weak and a strong example", card.good && card.weak && card.strong && card.weak !== card.strong && /weak example: ".+". strong example: ".+"/.test(guide.cardText(card)), JSON.stringify(card));
  check("guide card for each section", ["target", "education", "projects", "experience", "activities", "skills", "summary", "contact"].every((t) => { const c = guide.guideCard(t, {}); return c && c.title && c.weak && c.strong; }));
  check("the tdc voice: every guide card's title, why and \"what good looks like\" never start with a capital (a number is fine)", Object.keys(guide.GUIDES).every((k) => { const c = guide.guideCard(k, {}); return [c.title, c.why, c.good].every((x) => x && !/^[A-Z]/.test(x)); }));
  check("voice: sentence starts lower case, \"I\" → \"i\"; tools, places and acronyms keep their capitals", guide.voice("Write it in Excel. I built it. BBA students: Canva works. CGPA helps. Karachi jobs count. The rest: Python.") === "write it in Excel. i built it. BBA students: Canva works. CGPA helps. Karachi jobs count. the rest: Python.", guide.voice("Write it in Excel. I built it. BBA students: Canva works. CGPA helps. Karachi jobs count. The rest: Python."));
  check("voice: a name from the student's own resume keeps its capital", guide.voice("Sukoon helps here.", ["Volunteer at Sukoon Foundation"]) === "Sukoon helps here.");
  check("email suggestion from the student's own name (generic only without one)", guide.emailSuggestion("Bilal", "Ahmed") === "bilal.ahmed@gmail.com" && guide.emailSuggestion("Zoë", "") === "zoe@gmail.com" && guide.emailSuggestion("", "") === "ali.raza@gmail.com");
  check("why it matters: one line per section", /^why it matters: /.test(guide.whyLine("projects")) && guide.whyLine("finish") === "");
  const imp = guide.improvedReasons("i made a website for my uni society using wordpress and we got many visitors on it", "Built the society website in WordPress", [], ["WordPress"]);
  check("what i improved: max 3 plain reasons", imp.length >= 1 && imp.length <= 3 && imp.includes("started with an action word") && imp.includes('removed "I"'), JSON.stringify(imp));
  check("…a spelling fix is named", guide.improvedReasons("Managed the stall", "Managed the stall", [{ from: "managment", to: "management" }]).some((x) => /managment → management/.test(x)));
  check("informal email", guide.emailCheck("coolbilal786@gmail.com").informal && guide.emailCheck("cutie.pie@yahoo.com").informal && !guide.emailCheck("bilal.ahmed@gmail.com").informal);
  check("phone → +92", guide.phoneNormal("0300 1234567") === "+92 300 1234567" && guide.phoneNormal("+923001234567") === "+92 300 1234567" && guide.phoneNormal("92-300-1234567") === "+92 300 1234567" && guide.phoneNormal("3001234567") === "+92 300 1234567");
  check("name capitals (own capitals kept)", guide.nameCase("bilal ahmed") === "Bilal Ahmed" && guide.nameCase("AYESHA KHAN") === "Ayesha Khan" && guide.nameCase("Sara McDonald") === "Sara McDonald");
  check("city aliases", guide.cityOf("khi") === "Karachi" && guide.cityOf("lhr") === "Lahore" && guide.cityOf("pindi") === "Rawalpindi" && guide.cityOf("isb") === "Islamabad" && guide.cityOf("gilgit") === "Gilgit");
  check("vague targets", ["any job", "something in marketing", "koi bhi job", "not sure", "internship"].every(guide.vagueTarget) && !["hr intern", "data analyst intern", "software engineer"].some(guide.vagueTarget));
  const sug = guide.roleSuggestions({ education: [{ degree: "BBA" }] }, "", "something in marketing");
  check("3 role chips, each with one line; the named field first", sug.length === 3 && sug.every((x) => x.title && x.line) && sug[0].title === "social media marketing intern", JSON.stringify(sug));
  check("misfit: a CS degree aiming at accounts (a role we know, a degree we know)", guide.targetMisfit("accounts intern", { education: [{ degree: "BS Computer Science" }] }) && !guide.targetMisfit("data analyst intern", { education: [{ degree: "BS Computer Science" }] }) && !guide.targetMisfit("accounts intern", {}));
  check("degree names", guide.degreeNormal("bscs") === "BS Computer Science" && guide.degreeNormal("bba") === "BBA" && guide.degreeNormal("b.com") === "B.Com" && guide.degreeNormal("bs se") === "BS Software Engineering" && guide.degreeNormal("mbbs") === "MBBS");
  check("years sanity", guide.yearsCheck({ startDate: new Date("2026-01-01"), endDate: new Date("2022-01-01") }) && guide.yearsCheck({ startDate: new Date("1975-01-01") }) && guide.yearsCheck({ endDate: new Date("2045-01-01") }) && !guide.yearsCheck({ startDate: new Date("2022-01-01"), endDate: new Date("2026-01-01") }));
  check("CGPA: list 3.0+/4, 70%+, A/B; leave off below", ["3.4/4", "3.0", "75%", "A", "first division"].every((g) => guide.gradeCheck(g) === "list") && ["2.7/4", "2.9", "60%", "C", "second division"].every((g) => guide.gradeCheck(g) === "low"));

  console.log("-- unit: the answer (AI within the cap, else the stored mini-guide)");
  const capHits = []; const fbs = [];
  let a = await guide.answer("how do i write a project?", { topic: "projects", resume: { targetJob: { jobTitle: "data analyst intern" } }, userId: String(P.capq), onCap: () => capHits.push(1), onFallback: () => fbs.push(1) });
  check("AI answer in the tdc voice: starts lower case, keeps Excel / Java", /^[a-z]/.test(a.text) && /Excel or Java/.test(a.text) && /^Built/.test(a.example), JSON.stringify(a));
  check("…the prompt asks for it", /starts with a lower-case letter/.test(fs.readFileSync(require("path").join(h.SERVER || process.argv[2] || require("path").join(__dirname, "..", ".."), "services", "coachGuide.js"), "utf8")));
  check("AI answer: max 3 lines + 1 example, about their target", a.source === "ai" && a.text.split(/(?<=[.!?])\s+/).length <= 3 && /data analyst intern/.test(a.text) && a.example, JSON.stringify(a));
  answerMode = "invent";
  a = await guide.answer("how do i write a project?", { topic: "projects", resume: {}, userId: String(P.capq), onFallback: () => fbs.push(1) });
  check("an invented number about the student → the stored mini-guide instead", a.source === "guide" && !/25/.test(a.text) && fbs.length === 1, JSON.stringify(a));
  answerMode = "ok";
  a = await guide.answer("is my cgpa needed?", { topic: "education", resume: {}, onCap: () => capHits.push(1) });
  check("no user (no budget): the mini-guide, counted as a cap hit", a.source === "guide" && /3\.0/.test(a.text) && capHits.length === 1, JSON.stringify(a));
  aiDown = true;
  const w0 = console.warn; const ww = []; console.warn = (...x) => ww.push(x.join(" "));
  a = await guide.answer("how do i write a project?", { topic: "projects", resume: {}, userId: String(P.capq), onFallback: () => fbs.push(1) });
  console.warn = w0; aiDown = false;
  check("AI down: the mini-guide, retried once, logged without any text", a.source === "guide" && fbs.length === 2 && ww.length === 1 && /^\[ai\] failure type=APIError_503 model=\S+ route=guide_answer$/.test(ww[0]), JSON.stringify(ww));

  console.log("-- sample 1: a fresher who asks questions");
  r = await open("ayesha");
  check("the why line before the section's first question", /why it matters: /.test(all(r)) && /what job or internship/.test(last(r)), all(r));
  check("chips include \"how to write this\"", chips(r).includes("how to write this"), JSON.stringify(chips(r)));
  r = await say("ayesha", "what should i write if i have no experience?");
  const ans = msgs(r).find((m) => m.answer);
  check("…in the chat too: the answer starts lower case", ans && /^[a-z]/.test(ans.answer.text) && /^[a-z]/.test(ans.text), ans && ans.text);
  check("a question gets an answer (marked, with an example)", ans && ans.answer.source === "ai" && ans.answer.example && /example: "/.test(ans.text), JSON.stringify(msgs(r)));
  check("…then back to the same question", /^back to your resume: .*what job or internship/.test(last(r)), last(r));
  check("…nothing saved, no question counted", !(await fresh("ayesha")).targetJob?.jobTitle && r.json.data.progress.question.n === 1, `${r.json.data.progress.question.n}`);
  r = await say("ayesha", "data analyst intern");
  check("education: why line + the question", /why it matters: /.test(all(r)) && /what are you studying/.test(last(r)), all(r));
  r = await say("ayesha", "bscs at FAST Karachi, 2022 – 2026");
  check("degree name normalised (bscs → BS Computer Science)", (await fresh("ayesha")).education[0].degree === "BS Computer Science", JSON.stringify((await fresh("ayesha")).education));
  if (/cgpa/i.test(last(r))) { check("the CGPA question: optional, 3.0 or above", /optional: .*add it if it's 3\.0 or above/.test(last(r)), last(r)); r = await say("ayesha", "3.5/4"); }
  r = await say("ayesha", "how to write this");
  const g = msgs(r).find((m) => m.guide);
  check("\"how to write this\": a guide card with a weak and a strong example", g && g.guide.weak && g.guide.strong && g.guide.good, JSON.stringify(msgs(r)));
  check("…then the same question", /project/.test(last(r)), last(r));
  r = await say("ayesha", "Library app");
  check("a name only: the warning with \"add now\" / \"later\"", /recruiter will skip an entry with just a name/.test(all(r)) && chips(r).join() === "add now,later", all(r) + JSON.stringify(chips(r)));
  r = await say("ayesha", "later");
  check("\"later\": kept as a draft, said plainly", /saved as a draft/.test(all(r)) && (await fresh("ayesha")).projects.some((p) => p.name === "Library app" && p.draft === true), all(r));
  check("…a draft is not on the PDF / the rendered resume", !render.withoutDrafts(await fresh("ayesha")).projects.some((p) => p.name === "Library app"));
  r = await say("ayesha", "I built a budget tracker in Python for my programming class");
  if (/what came out/.test(last(r))) r = await say("ayesha", "15 classmates use it to track their spending");
  const sg = r.json.data.suggestions || {};
  check("the rewrite: \"what i improved\" (max 3 reasons)", Array.isArray(sg.improved) && sg.improved.length >= 1 && sg.improved.length <= 3 && /what i improved: /.test(all(r)), JSON.stringify(sg) + all(r));
  r = await keep("ayesha", r);
  check("inline tips after answers: at most one per reply, never the same twice", tipsOf.ayesha.length >= 2 && Math.max(...tipsPerReply) === 1 && new Set(tipsOf.ayesha).size === tipsOf.ayesha.length, JSON.stringify(tipsOf.ayesha));
  for (let i = 0; i < 4 && !/skills/.test(last(r)) && !r.json.data.done; i++) r = await say("ayesha", "skip");
  check("skills: a chip step", /skills/.test(last(r)) && chips(r).includes("skip"), last(r) + JSON.stringify(chips(r)));
  const nBefore = r.json.data.progress.question.n;
  for (let i = 0; i < 3 && /skills/.test(last(r)); i++) r = await say("ayesha", "skip");
  check("…counted once, inside the budget", r.json.data.progress.question.n <= nBefore + 1 && r.json.data.progress.question.n <= 8, `${nBefore} → ${r.json.data.progress.question.n}`);
  if ((r.json.data.suggestions || {}).kind === "summary") r = await keep("ayesha", r);
  for (let i = 0; i < 4 && !/want to finish now/.test(last(r)) && !r.json.data.done; i++) r = await say("ayesha", "skip");
  r = await say("ayesha", "finish");
  d = r.json.data;
  const addedOf = (f, s) => (f.added.find((x) => x.section === s) || {}).n || 0;
  check("finish: a real diff (1 education, 1 project; the draft not counted)", d.done && addedOf(d.finish, "education") === 1 && addedOf(d.finish, "projects") === 1, JSON.stringify(d.finish.added));
  check("finish: \"worth adding\" lists languages, certificates, awards", ["languages", "certifications", "awards"].every((k) => (d.finish.worthAdding || []).some((w) => w.key === k && w.label && w.why)), JSON.stringify(d.finish.worthAdding));
  // an edit after the chat (in the builder): the finish card follows
  await Resume.updateOne({ _id: R.ayesha }, { $push: { projects: { _id: oid(), name: "Weather app", description: "Built a weather app in Flutter", technologies: ["Flutter"] }, languages: { name: "Urdu", proficiency: "Native" } } });
  r = await open("ayesha");
  check("an edit after the chat updates \"what was added\"", addedOf(r.json.data.finish, "projects") === 2 && addedOf(r.json.data.finish, "languages") === 1 && !(r.json.data.finish.worthAdding || []).some((w) => w.key === "languages"), JSON.stringify(r.json.data.finish));

  console.log("-- sample 2: a vague target and an informal email");
  r = await open("bilal");
  check("a lower-case account name gets capitals on the resume (bilal ahmed → Bilal Ahmed)", (await fresh("bilal")).personalInfo.firstName === "Bilal" && (await fresh("bilal")).personalInfo.lastName === "Ahmed", JSON.stringify((await fresh("bilal")).personalInfo));
  let guard = 0;
  while (guard++ < 6 && !/what job or internship/.test(last(r))) {
    const q = last(r);
    if (/email/i.test(q)) {
      r = await say("bilal", "coolbilal786@gmail.com");
      check("informal email: a name-based one suggested, \"keep this one\" offered", /looks informal/.test(last(r)) && /like bilal\.ahmed@gmail\.com\./.test(last(r)) && !/ali\.raza/.test(last(r)) && chips(r).includes("keep this one"), last(r));
      check("…not saved yet", !(await fresh("bilal")).personalInfo?.email);
      r = await say("bilal", "bilal.ahmed@gmail.com");
      check("…the new one is saved", (await fresh("bilal")).personalInfo.email === "bilal.ahmed@gmail.com");
    } else if (/phone|number/i.test(q)) { r = await say("bilal", "0300 1234567"); check("phone saved as +92", (await fresh("bilal")).personalInfo.phone === "+92 300 1234567", JSON.stringify((await fresh("bilal")).personalInfo)); }
    else if (/city/i.test(q)) { r = await say("bilal", "khi"); check("city alias → Karachi", (await fresh("bilal")).personalInfo.city === "Karachi"); }
    else if (/name/i.test(q)) { r = await say("bilal", "Bilal"); check("name capitals", (await fresh("bilal")).personalInfo.firstName === "Bilal"); }
    else r = await say("bilal", "skip");
  }
  r = await say("bilal", "any job");
  check("a vague target: 3 role chips, one line each", chips(r).length === 3 && /too wide/.test(last(r)) && (last(r).match(/\(/g) || []).length >= 3, last(r) + JSON.stringify(chips(r)));
  const pick = chips(r)[1];
  r = await say("bilal", pick);
  check("…a tapped chip is the target", (await fresh("bilal")).targetJob.jobTitle === pick, JSON.stringify((await fresh("bilal")).targetJob));
  r = await say("bilal", "bba from iobm, 2023 – 2027");
  check("bba → BBA", (await fresh("bilal")).education[0].degree === "BBA");
  if (/cgpa/i.test(last(r))) { r = await say("bilal", "2.6"); check("a CGPA below 3.0: left off, said kindly", /below 3\.0/.test(all(r)) && !(await fresh("bilal")).education[0].grade, all(r)); }
  r = await say("bilal", "hmm");
  r = await say("bilal", "idk really");
  r = /let's leave that/.test(all(r)) ? r : await say("bilal", "umm");
  check("2 unclear answers: what's missing and how to add it later", /let's leave that for now/.test(all(r)) && /(still missing|open the builder|later)/.test(all(r)), all(r));

  console.log("-- a misfit target, years, CGPA");
  r = await open("misfit");
  r = await say("misfit", "accounts intern");
  check("a target that doesn't fit the degree: keep or switch", /your degree reads closer to/.test(last(r)) && chips(r)[0] === "keep accounts intern" && chips(r).length === 4, last(r) + JSON.stringify(chips(r)));
  r = await say("misfit", "keep accounts intern");
  check("…\"keep\" keeps theirs", (await fresh("misfit")).targetJob.jobTitle === "accounts intern" && !/reads closer/.test(last(r)));
  r = await open("years");
  r = await say("years", "BBA at IBA Karachi, 2026 – 2022");
  check("years the wrong way round: asked again", /start year should come before the end year/.test(last(r)) && !(await fresh("years")).education.length, last(r));
  r = await say("years", "BBA at IBA Karachi, 2022 – 2026");
  check("…then saved", (await fresh("years")).education.length === 1);

  console.log("-- the cap: questions over the daily AI cap get the mini-guide");
  process.env.RATE_LIMIT_RESUME_AI_COACH_DAY_MAX = "1"; // capq used its one call above
  r = await open("capq");
  r = await say("capq", "should i add my matric marks?");
  const capAns = msgs(r).find((m) => m.answer);
  check("over the cap: the stored mini-guide, then back to the question", capAns && capAns.answer.source === "guide" && /^back to your resume: /.test(last(r)), JSON.stringify(msgs(r).map((m) => m.text)));
  delete process.env.RATE_LIMIT_RESUME_AI_COACH_DAY_MAX;
  answerMode = "invent";
  r = await say("capq", "what do recruiters look for?");
  answerMode = "ok";
  check("an AI answer with an invented number: the mini-guide instead (a fallback)", msgs(r).find((m) => m.answer)?.answer.source === "guide" && !/25/.test(all(r)), all(r));

  console.log("-- the AI failing: logged, the answer kept, admins alerted");
  const alerts = []; events._setNotify(async (p) => { alerts.push(p); return 1; });
  r = await open("busy");
  const n0 = calls.length;
  aiDown = true;
  const w1 = console.warn; const e1 = console.error; const logs = []; console.warn = (...x) => logs.push(x.join(" ")); console.error = (...x) => logs.push(x.join(" "));
  r = await say("busy", "marketing intern");
  console.warn = w1; console.error = e1; aiDown = false;
  await settle();
  check("the plain message, a \"try again\" chip", /our AI is busy right now\. i saved your answer/.test(last(r)) && chips(r).join() === "try again" && r.json.data.busy === true, last(r) + JSON.stringify(chips(r)));
  check("…retried once per call (2 calls, then the failure)", calls.length - n0 >= 2 && (calls.length - n0) % 2 === 0, `${calls.length - n0}`);
  check("…logged by type, model and route only: no student text, no upstream text", logs.some((l) => /^\[ai\] failure type=APIError_503 model=\S+ route=(triage|extract)$/.test(l)) && !logs.some((l) => /marketing intern|secret|upstream/.test(l)), JSON.stringify(logs));
  check("…nothing saved to the resume", !(await fresh("busy")).targetJob?.jobTitle);
  const fails = await CoachEvent.find({ kind: "ai_failure" }).lean();
  check("…recorded as ai_failure (type, model, route)", fails.length >= 2 && fails.every((e) => e.errType && e.model && e.route), JSON.stringify(fails.map((e) => [e.errType, e.model, e.route])));
  check("…admins alerted past the threshold (3 in 10 minutes), once", alerts.length === 1 && /AI calls failed/.test(alerts[0].description) && !/marketing intern/.test(JSON.stringify(alerts[0])), JSON.stringify(alerts));
  r = await say("busy", "try again");
  check("\"try again\": the kept answer is used", (await fresh("busy")).targetJob?.jobTitle === "marketing intern" && !/busy/.test(last(r)), last(r));
  const admins = await reqS("./models/Notification").find({}).lean();
  check("(the real alert goes to admins as an Alert notification; swapped in this test)", admins.length === 0);
  events._reset();

  console.log("-- the admin page: counts only");
  await settle();
  r = await call("GET", "/api/analytics/admin/coach", { tok: T.admin });
  d = r.json && r.json.data;
  check("admin: 200 with the counts", r.status === 200 && d && d.chats.started >= 5 && d.chats.finished >= 1 && typeof d.score.before === "number" && d.score.after >= d.score.before && typeof d.medianQuestions === "number", JSON.stringify(d));
  check("…most-skipped questions and question topics", d.mostSkipped.length >= 1 && d.askedTopics.some((x) => x.key === "experience" || x.key === "projects") && d.askedTopics.every((x) => /^[a-z_:]+$/.test(x.key)), JSON.stringify([d.mostSkipped, d.askedTopics]));
  check("…AI failures, fallbacks and cap hits per day", d.perDay.length >= 1 && d.perDay.some((x) => x.aiFailures >= 2 && x.capHits >= 1 && x.fallbacks >= 1 && x.busy >= 1 && x.alerts === 1), JSON.stringify(d.perDay));
  const body = JSON.stringify(r.json);
  const secrets = [...Object.values(P).map(String), "Ayesha", "bilal", "coolbilal786", "marketing intern\"", "budget tracker", "what should i write", "matric marks", "0300", "@test.local"];
  check("…no ids, names, emails, phones or student text", !secrets.some((s) => body.toLowerCase().includes(s.toLowerCase())), secrets.filter((s) => body.toLowerCase().includes(s.toLowerCase())).join());
  r = await call("GET", `/api/analytics/admin/coach?university=${encodeURIComponent("FAST Karachi")}`, { tok: T.admin });
  check("filter by university", r.status === 200 && r.json.data.chats.started >= 1 && r.json.data.chats.started < d.chats.started && r.json.data.universities.includes("FAST Karachi"), JSON.stringify(r.json.data.chats));
  r = await call("GET", "/api/analytics/admin/coach?role=data", { tok: T.admin });
  check("filter by role", r.status === 200 && r.json.data.chats.finished >= 1 && r.json.data.chats.started < d.chats.started, JSON.stringify(r.json.data.chats));
  r = await call("GET", "/api/analytics/admin/coach?from=2020-01-01&to=2020-01-31", { tok: T.admin });
  check("filter by date (an empty range)", r.status === 200 && r.json.data.chats.started === 0 && r.json.data.range.from === "2020-01-01");
  r = await call("GET", "/api/analytics/admin/coach", { tok: T.ayesha });
  check("a student: refused", r.status === 403, `${r.status}`);

  console.log("-- the old app (no header): the V2 chat, unchanged");
  const ev0 = (await CoachEvent.find({}).lean()).length;
  r = await open("old", { v2: true });
  check("old app: no why line, no guide chip", !/why it matters/.test(all(r)) && !chips(r).includes("how to write this") && !r.json.data.progress, all(r));
  r = await say("old", "what should i write if i have no experience?", { v2: true });
  check("old app: a question gets the old example reply (no AI answer)", !msgs(r).some((m) => m.answer) && !/back to your resume/.test(all(r)), all(r));
  r = await say("old", "how to write this", { v2: true });
  check("old app: no guide card", !msgs(r).some((m) => m.guide), all(r));
  await settle();
  check("old app: nothing recorded for the admin page", (await CoachEvent.find({ kind: { $in: ["started", "asked", "finished"] } }).lean()).length === (await CoachEvent.find({ kind: { $in: ["started", "asked", "finished"] } }).lean()).length && (await CoachEvent.find({}).lean()).length === ev0, `${ev0}`);

  for (const k of ["ayesha", "bilal"]) console.log(`\n==== sample chat: ${k}\n${transcripts[k].join("\n")}`);
  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
