// fix/coach-classify: every chat answer goes to the section it belongs to (services/resumeClassify.js), on fake-mongo
// with a scripted AI (no network, no key):
//   1. the classification set: 35 real-style answers (11 Roman Urdu / mixed), each with the AI's verdict and, where
//      the word rules alone should be enough, again with the AI down
//   2. the reported case: a project told at the certificate question is saved in projects, NEVER in certificates
//      (whatever the AI says), with a one-line note and the move button on its card; then the certificate question again
//   3. every question × a project / course / job / society answer: always the right section
//   4. mixed answers split, the "here's what i'll add" card (medium), the buttons (unclear), "no" still = not applicable
//   5. no repeats: a section filled out of order isn't asked for again
//   6. move / delete (chat and builder), the V4 score: a wrongly saved entry doesn't count and updates after a move
//   7. skills: 10+ options, no duplicates, from the profile, the web kit, the fallback without AI, "more"
//   node tests/resume-coach-sort/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
// feat/coach-limits: these scripted chats send far more than a student types in a minute; the guard has its own suite.
process.env.COACH_RATE_PER_MIN = process.env.COACH_RATE_PER_MIN || "1000";
delete process.env.OPENAI_MODEL_COACH;
delete process.env.OPENAI_MODEL;
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const HEAD = "coach-v3, coach-v4, coach-sort";
let client = HEAD;
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": client, ...(o.headers || {}) } });
const { classify } = reqS("./services/resumeClassify");

// ---------- 1. the classification set ----------
// [topic, what the student typed, the English, the AI's sections, expected section (null = stays with the question), rules alone too?]
const SHOP = "I built a Shopify store for my cousin's clothing brand, set up the theme, payments and 30 products, and she got her first 12 orders in a week";
const SET = [
  ["certifications", SHOP, SHOP, [["project"]], "projects", true],
  ["certifications", "I completed the Google Data Analytics certificate on Coursera", null, [["certificate"]], null, true],
  ["certifications", "maine apne cousin ke liye ek shopify store banaya aur 30 products dale", "I made a Shopify store for my cousin and added 30 products", [["project"]], "projects", true],
  ["certifications", "Python", null, [["unclear"]], "unclear", true],
  ["certifications", "CS50 from Harvard", null, [["certificate"]], null, true],
  ["certifications", "I did a 3 month internship at Systems Ltd", null, [["internship"]], "experience", true],
  ["certifications", "Udemy React course aur ek portfolio website bhi banai", "A Udemy React course, and I also made a portfolio website", [["certificate", "a Udemy React course"], ["project", "I also made a portfolio website"]], null, false, ["projects"]],
  ["certifications", "kuch nahi, lekin maine ek app banai thi expense track karne ke liye", "Nothing, but I made an app to track expenses", [["project"]], "projects", true],
  ["certifications", "Google ka digital marketing course kiya tha", "I did Google's digital marketing course", [["certificate"]], null, true],
  ["certifications", "I helped my father in his shop, handling stock and customers", null, [["experience"]], "experience", false],
  ["certifications", SHOP, SHOP, [["certificate"]], "projects", true], // the AI gets it wrong: the rules and the check still keep it out
  ["awards", "I won first position in the FAST hackathon", null, [["award"]], null, true],
  ["awards", "I made a budgeting app in Flutter", null, [["project"]], "projects", true],
  ["awards", "dean's list fall 2024", null, [["award"]], null, true],
  ["awards", "maine inter mein board mein third position li", "I got third position in the board in intermediate", [["award"]], null, true],
  ["education", "I worked as a teaching assistant at FAST for one semester", null, [["experience"]], "experience", true],
  ["education", "BS Computer Science at FAST, 2022 to 2026", null, [["education"]], null, true],
  ["education", "BBA at IBA and I interned at Engro for 2 months", null, [["education", "BBA at IBA"], ["internship", "I interned at Engro for 2 months"]], null, false, ["experience"]],
  ["education", "main FAST mein BS CS parh raha hoon", "I am studying BS CS at FAST", [["education"]], null, true],
  ["projects", "I volunteered at the Edhi flood relief camp, packing ration bags", null, [["volunteering"]], "volunteering", true],
  ["projects", "final year project: a crop disease detection model in Python", null, [["project"]], null, true],
  ["projects", "maine Daraz pe 2 mahine internship ki", "I did an internship at Daraz for 2 months", [["internship"]], "experience", true],
  ["experience", "general secretary of the CS society, organised a 200 person hackathon", null, [["activity"]], "activities", true],
  ["experience", "I tutor two O level students in maths", null, [["experience"]], null, true],
  ["experience", "freelance logo design on Fiverr for 5 clients", null, [["experience"]], null, true],
  ["activities", "I completed the Meta social media marketing certificate", null, [["certificate"]], "certifications", true],
  ["activities", "president of the debating society", null, [["activity"]], null, true],
  ["skills", "Excel, Canva, teamwork, SQL", null, [["skill"]], null, true],
  ["skills", "I built a sales dashboard in Power BI for my class", null, [["project"]], "projects", true],
  ["skills", "maine ek website banai thi HTML CSS se", "I made a website with HTML and CSS", [["project"]], "projects", true],
  ["summary", "I interned at Jazz in the marketing team for 6 weeks", null, [["internship"]], "experience", true],
  ["summary", "mujhe logon se baat karna aur problems solve karna acha lagta hai", "I am good at talking to people and solving problems", [["summary"]], null, true],
  ["languages", "English fluent, Urdu native", null, [["language"]], null, true],
  ["languages", "I did an IELTS course from British Council", null, [["certificate"]], "certifications", true],
  ["certifications", "maine society ke liye ek charity drive organize ki", "I organised a charity drive for the society", [["volunteering"]], "volunteering", true],
];
const aiOf = (english, secs) => ({ sections: secs.map(([section, text]) => ({ section, text: text || english })) });
const romanCount = SET.filter((x) => x[2]).length;
let wrongAi = [];
let wrongRules = [];
for (const [topic, original, en, secs, want, rulesToo, partsWant] of SET) {
  const english = en || original;
  const c = classify({ english, original, topic, ai: aiOf(english, secs) });
  const partsOk = !partsWant || JSON.stringify(c.parts.map((p) => p.section)) === JSON.stringify(partsWant);
  if (c.section !== want || !partsOk) wrongAi.push(`${topic}: "${original.slice(0, 50)}" → ${c.section} (${c.confidence}) parts ${c.parts.map((p) => p.section)} (want ${want}${partsWant ? ` + ${partsWant}` : ""})`);
  if (rulesToo) {
    const r = classify({ english, original, topic, ai: null });
    if (r.section !== want) wrongRules.push(`${topic}: "${original.slice(0, 50)}" → ${r.section} (want ${want})`);
  }
}
check(`the classification set has ${SET.length} answers (≥ 30), ${romanCount} of them Roman Urdu / mixed (≥ 8)`, SET.length >= 30 && romanCount >= 8);
check("every answer is sorted to the right section with the AI's verdict (mixed answers split into their parts)", wrongAi.length === 0, wrongAi.join(" | "));
check(`with the AI down the word rules alone sort ${SET.filter((x) => x[5]).length} of them right`, wrongRules.length === 0, wrongRules.join(" | "));
check("a project at the certificate question is never 'stays a certificate', whatever the AI says (project / certificate / unclear / nothing)",
  [[["project"]], [["certificate"]], [["unclear"]], []].every((secs) => classify({ english: SHOP, original: SHOP, topic: "certifications", ai: secs.length ? aiOf(SHOP, secs) : null }).section === "projects"));

// ---------- the chat ----------
const P = oid();
fake.seed(coll("User"), [user(P, "student", "Sana Example", { phone: "0300 1112223", city: "Karachi" })]);
const T = token(P, "student");
const baseResume = (o = {}) => ({ user: P, personalInfo: { firstName: "Sana", lastName: "Example", email: "sana@example.org", phone: "0300 1112223", city: "Karachi" }, settings: { track: "fresher" },
  targetJob: { jobTitle: "Web developer intern" }, education: [{ _id: oid(), institution: "Sample University", degree: "BS CS", startDate: new Date("2022-09-01"), endDate: new Date("2026-06-01") }],
  projects: [{ _id: oid(), name: "Quiz app", description: "Built a quiz app in React Native used by 40 classmates", technologies: ["React Native"] }], skills: [{ name: "JavaScript" }, { name: "React" }],
  workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [], ...o });
const newResume = (o) => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...baseResume(o) }]); return id; };

// the scripted AI: the triage verdict and the pulled fields per answer (what a real model returns)
const SAY = {};
const tell = (original, english, sections, pulls = {}) => { SAY[original] = { english: english || original, sections }; for (const [k, v] of Object.entries(pulls)) PULL[k] = v; };
const PULL = {};
let aiMode = "normal"; // "normal" | "wrong" (calls the project a certificate) | "down" (every AI call fails)
const calls = [];
reqS("./services/resumeCoach")._setClient({ chat: { completions: { create: async (req) => {
  const sys = req.messages[0].content; const u = JSON.parse(req.messages[1].content || "{}");
  const kind = /Say what kind it is/.test(sys) ? "triage" : /From a student's answer/.test(sys) ? "pull" : /Rewrite one resume entry/.test(sys) ? "rewrite" : /spelling mistakes/.test(sys) ? "spelling" : "other";
  calls.push({ kind, sys: sys.slice(0, 160), answer: u.answer });
  if (aiMode === "down" && kind !== "spelling") throw new Error("ai down");
  let out = {};
  if (kind === "triage") {
    const s = SAY[u.answer] || { english: u.answer, sections: [] };
    const sections = aiMode === "wrong" ? s.sections.map((x) => ({ ...x, section: "certificate" })) : s.sections;
    out = { kind: "answer", language: "en", english: s.english, sections: sections.map(({ section, text }) => ({ section, text: text || s.english })) };
  } else if (kind === "pull") {
    const p = PULL[u.answer] || {};
    out = Object.fromEntries(Object.keys(u.format || {}).filter((f) => p[f] !== undefined).map((f) => [f, p[f]]));
  } else if (kind === "rewrite") out = { bullets: [], fixed: [] };
  else if (kind === "spelling") out = { mistakes: [] };
  return { choices: [{ message: { content: JSON.stringify(out) } }] };
} } } });
// the bug's pull: asked for "certificate names", a model copies the nearest phrase
tell(SHOP, SHOP, [{ section: "project" }], { [SHOP]: { names: ["Shopify store for my cousin's clothing brand"], issuers: ["Shopify"], name: "Shopify store for my cousin's clothing brand", did: ["set up the theme, payments and 30 products"], tools: ["Shopify"], result: "she got her first 12 orders in a week" } });
const CERT = "I completed the Google Data Analytics certificate on Coursera";
tell(CERT, CERT, [{ section: "certificate" }], { [CERT]: { names: ["Google Data Analytics certificate"], issuers: ["Coursera"] } });
const JOB = "I worked as a teaching assistant at FAST for one semester, grading 120 quizzes";
tell(JOB, JOB, [{ section: "experience" }], { [JOB]: { organisation: "FAST", role: "teaching assistant", did: ["grading 120 quizzes"], names: ["teaching assistant at FAST"], issuers: ["FAST"] } });
const ACT = "I was general secretary of the CS society and organised a 200 person hackathon";
tell(ACT, ACT, [{ section: "activity" }], { [ACT]: { organisation: "CS society", role: "general secretary", did: ["organised a 200 person hackathon"], names: ["general secretary of the CS society"] } });
const RU = "maine apne cousin ke liye ek shopify store banaya, 30 products dale";
const RU_EN = "I made a Shopify store for my cousin and added 30 products";
tell(RU, RU_EN, [{ section: "project" }], { [RU_EN]: { name: "Shopify store for my cousin", did: ["added 30 products"], tools: ["Shopify"], names: ["Shopify store for my cousin"] } });
const MIX = "BBA at IBA and I interned at Engro for 2 months in the finance team";
tell(MIX, MIX, [{ section: "education", text: "BBA at IBA" }, { section: "internship", text: "I interned at Engro for 2 months in the finance team" }], { "BBA at IBA": { programme: "BBA", university: "IBA" }, "I interned at Engro for 2 months in the finance team": { organisation: "Engro", role: "finance intern", did: ["worked in the finance team"] } });
const MED = "I designed the posters and the menu for my aunt's cafe opening";
tell(MED, MED, [{ section: "project" }], { [MED]: { name: "cafe opening posters and menu", did: ["designed the posters and the menu"], tools: [], organisation: "aunt's cafe", role: "designer" } });
tell("Python", "Python", [{ section: "unclear" }], { Python: { names: ["Python"] } });
const AWD = "I made a budgeting app in Flutter";
tell(AWD, AWD, [{ section: "project" }], { [AWD]: { name: "budgeting app", did: ["made a budgeting app in Flutter"], tools: ["Flutter"], names: ["budgeting app"] } });
const AWD_OK = "I won first position in the FAST hackathon 2024";
tell(AWD_OK, AWD_OK, [{ section: "award" }], { [AWD_OK]: { names: ["First position, FAST hackathon 2024"], issuers: ["FAST"] } });

const Resume = reqS("./models/Resume");
const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
const open = (id, topic) => call("GET", `/api/resume/ai/chat/${id}${topic ? `?topic=${topic}` : ""}`, { tok: T });
const say = (id, text) => call("POST", `/api/resume/ai/chat/${id}`, { tok: T, body: { text } });
const msgs = (r) => r.json?.data?.messages || [];
const qs = (r) => msgs(r).filter((m) => !m.card).map((m) => m.text);
const cards = (r) => msgs(r).filter((m) => m.card).map((m) => m.card);
const TOPIC = { education: "education", experience: "experience", projects: "projects", activities: "activities", certifications: "extras", skills: "skills", summary: "summary" };

(async () => {
  const server = h.start();
  process.env.FLAG_RESUME_COACH_V3 = "on";
  process.env.FLAG_RESUME_COACH = "on";
  process.env.FLAG_RESUME_V2 = "on";
  process.env.FLAG_RESUME_COACH_V4 = "on";
  let r; let d; let id;

  console.log("-- 2. the reported case: a project at the certificate question");
  for (const mode of ["normal", "wrong", "down"]) {
    aiMode = mode;
    id = newResume();
    r = await open(id, "extras");
    check(`[AI ${mode}] the certificate question is asked`, /certificates?, workshops or online courses/.test(qs(r).join(" ")), qs(r).join(" / "));
    r = await say(id, SHOP);
    d = await fresh(id);
    check(`[AI ${mode}] the project is NOT saved as a certificate`, d.certifications.length === 0, JSON.stringify(d.certifications));
    check(`[AI ${mode}] it is saved in projects`, mode === "down" ? d.projects.length === 2 : d.projects.some((p) => /Shopify store/i.test(p.name)), d.projects.map((p) => p.name).join(" | "));
    if (mode !== "down") {
      const c = cards(r).find((x) => x.field === "projects");
      check(`[AI ${mode}] its card has an entry id (edit / move / delete) and says where it went`, !!(c && c.entryId && c.moved && c.moved.from === "certifications" && /saved in projects/.test(c.note)), JSON.stringify(c));
      check(`[AI ${mode}] one line says so`, qs(r).some((t) => /^that sounds like a project, so i saved it in projects\.$/.test(t)), qs(r).join(" / "));
    }
  }
  aiMode = "normal";
  // after the project's follow-ups the certificate question comes back (not the project question)
  id = newResume();
  await open(id, "extras");
  r = await say(id, SHOP);
  let guard = 0;
  while (!/certificates?, workshops or online courses/.test(qs(r).join(" ")) && guard++ < 6) {
    const sug = r.json?.data?.suggestions;
    r = sug && sug.items && sug.items.length ? await call("POST", `/api/resume/ai/chat/${id}/next`, { tok: T }) : await say(id, "skip");
  }
  check("after the project, the certificate question comes back", /certificates?, workshops or online courses/.test(qs(r).join(" ")), qs(r).join(" / "));
  r = await say(id, "no");
  d = await fresh(id);
  check("\"no\" to the certificate question: nothing saved", d.certifications.length === 0);
  check("no repeat: the project question isn't asked again right after (projects was just filled)", !qs(r).some((t) => /tell me about (?:your next |a )?project/i.test(t)), qs(r).join(" / "));
  // a real certificate at the certificate question is still a certificate
  id = newResume();
  await open(id, "extras");
  r = await say(id, CERT);
  d = await fresh(id);
  check("a real certificate is saved as a certificate (with its own card and entry id)", d.certifications.length === 1 && /Google Data Analytics/.test(d.certifications[0].name) && cards(r).some((c) => c.field === "certifications" && c.entryId));

  console.log("-- 3. every question × project / course / job / society");
  const A = { project: [SHOP, "projects"], cert: [CERT, "certifications"], job: [JOB, "workExperience"], activity: [ACT, "activities"] };
  const SEC = ["education", "workExperience", "projects", "activities", "certifications", "awards", "languages", "volunteering"];
  const table = [];
  const bad = [];
  for (const [q, topic] of Object.entries(TOPIC)) {
    const row = [];
    for (const [kind, [text, field]] of Object.entries(A)) {
      id = newResume(q === "education" ? { education: [] } : {});
      const before = await fresh(id);
      await open(id, topic);
      r = await say(id, text);
      const after = await fresh(id);
      const grew = SEC.filter((s) => (after[s] || []).length > (before[s] || []).length);
      const ok = grew.length === 1 && grew[0] === field;
      const asksWhat = qs(r).some((t) => /what is "/.test(t));
      row.push(ok && !asksWhat ? "✓" : "✗");
      if (!ok || asksWhat) bad.push(`${q} × ${kind} → ${grew.join("+") || "nothing"}${asksWhat ? " (asked 'what is …?')" : ""}`);
    }
    table.push(`${q.padEnd(15)} ${row.join("  ")}`);
  }
  console.log(`                project cert job society\n${table.join("\n")}`);
  check("every question × every answer kind: saved in the right section, never \"what is …?\"", bad.length === 0, bad.join(" | "));
  // skills and summary: the original question continues after the answer is saved elsewhere
  id = newResume();
  await open(id, "skills");
  r = await say(id, SHOP);
  for (let i = 0; i < 6 && r.json?.data?.state?.topic !== "skills"; i++) r = r.json?.data?.suggestions?.items?.length ? await call("POST", `/api/resume/ai/chat/${id}/next`, { tok: T }) : await say(id, "skip");
  check("skills question + a project → saved in projects, then the skills question continues", r.json?.data?.state?.topic === "skills", JSON.stringify(r.json?.data?.state));
  // awards: the same checks as certificates (the awards question, reached directly)
  const atAwards = async () => {
    // seeded like the other cases (this user already has many test resumes: the model's 2-resume check would stop a create)
    const doc = { _id: newResume() };
    await call("GET", `/api/resume/ai/chat/${doc._id}`, { tok: T });
    const S = await reqS("./models/ResumeCoachSession").findOne({ resume: doc._id });
    S.state = { ...S.state, topic: "awards", phase: "ask", focus: true }; S.markModified("state"); await S.save();
    return String(doc._id);
  };
  id = await atAwards();
  r = await say(id, AWD);
  d = await fresh(id);
  check("awards question + a project → projects, not awards", d.awards.length === 0 && d.projects.some((p) => /budgeting app/i.test(p.name)), JSON.stringify({ a: d.awards, p: d.projects.map((p) => p.name) }));
  id = await atAwards();
  r = await say(id, AWD_OK);
  d = await fresh(id);
  check("a real award at the awards question is saved as an award", d.awards.length === 1 && /FAST hackathon/.test(d.awards[0].title), JSON.stringify(d.awards));

  console.log("-- 4. Roman Urdu, mixed answers, medium and unclear");
  id = newResume();
  await open(id, "extras");
  r = await say(id, RU);
  d = await fresh(id);
  check("Roman Urdu: \"maine … shopify store banaya\" at the certificate question → projects", d.certifications.length === 0 && d.projects.some((p) => /Shopify store/i.test(p.name)));
  id = newResume({ education: [] });
  await open(id, "education");
  r = await say(id, MIX);
  d = await fresh(id);
  check("mixed: \"BBA at IBA and I interned at Engro\" → education AND experience", d.education.some((e) => /IBA/.test(e.institution)) && d.workExperience.some((w) => /Engro/.test(w.company)), JSON.stringify({ e: d.education, w: d.workExperience }));
  check("mixed: the second part's card says it was also saved", cards(r).some((c) => c.field === "workExperience" && /also saved in experience/.test(c.note || "")));
  // medium: the AI alone says project (no rule agrees, and it could be a society role) → "here's what i'll add"
  id = newResume();
  await open(id, "activities");
  r = await say(id, MED);
  d = await fresh(id);
  const conf = cards(r).find((c) => c.confirm);
  check("medium confidence: the \"here's what i'll add\" card (nothing saved yet)", !!conf && conf.title === "here's what i'll add" && d.projects.length === 1 && d.certifications.length === 0, JSON.stringify(cards(r)));
  r = await say(id, "save");
  d = await fresh(id);
  check("…\"save\" → saved in projects", d.projects.some((p) => /cafe/i.test(p.name)) && d.certifications.length === 0);
  id = newResume();
  await open(id, "activities");
  await say(id, MED);
  r = await say(id, "not projects");
  check("…\"not projects\" → which section? (buttons)", /which section/.test(qs(r).join(" ")) && (r.json?.data?.chips || []).includes("a job or internship"), JSON.stringify(r.json?.data?.chips));
  r = await say(id, "a job or internship");
  d = await fresh(id);
  check("…a job → saved in experience", d.workExperience.length === 1 && d.projects.length === 1, JSON.stringify(d.workExperience));
  // older app (no coach-sort): no confirm card, saved straight away with the note
  client = "coach-v3, coach-v4";
  id = newResume();
  await open(id, "activities");
  r = await say(id, MED);
  d = await fresh(id);
  check("an older app gets no confirm card: saved in projects with the one-line note", !cards(r).some((c) => c.confirm) && d.projects.some((p) => /cafe/i.test(p.name)));
  client = HEAD;
  // unclear: "Python" at the certificate question → one short question with buttons
  id = newResume();
  await open(id, "extras");
  r = await say(id, "Python");
  d = await fresh(id);
  check("unclear: one short question with buttons, nothing saved", /is this/.test(qs(r).join(" ")) && (r.json?.data?.chips || []).includes("a course or certificate") && d.certifications.length === 0, `${qs(r).join(" / ")} ${JSON.stringify(r.json?.data?.chips)}`);
  r = await say(id, "a course or certificate");
  d = await fresh(id);
  check("…the student says it's a course → saved as they say", d.certifications.length === 1 && d.certifications[0].name === "Python");

  console.log("-- 6. move / delete and the score");
  id = newResume({ certifications: [{ _id: oid(), name: "Shopify store for my cousin's clothing brand", organization: "Shopify" }, { _id: oid(), name: "Google Data Analytics", organization: "Coursera" }] });
  const { scoreV4, pageEstimateV4 } = reqS("./utils/resumeScoreV4");
  const before = await fresh(id);
  const sBefore = scoreV4(before);
  check("an old wrong entry: it doesn't count on the page and \"move … to projects\" is the first fix", sBefore.misplaced.length === 1 && /move "Shopify store/.test(sBefore.top[0].text)
    && pageEstimateV4(before).lines === pageEstimateV4({ ...before, certifications: before.certifications.slice(1) }).lines, JSON.stringify(sBefore.top[0]));
  check("nothing is moved automatically", before.certifications.length === 2);
  const wrongId = String(before.certifications[0]._id);
  r = await call("POST", `/api/resume/ai/move/${id}`, { tok: T, body: { field: "certifications", entryId: wrongId, to: "projects" } });
  d = await fresh(id);
  check("builder: move to projects → in projects (name and Shopify kept), gone from certificates", r.status === 200 && d.certifications.length === 1 && d.projects.some((p) => /Shopify store/.test(p.name) && (p.technologies || []).includes("Shopify")), JSON.stringify(r.json));
  check("…the V4 score comes back updated (no misplaced entry, no move fix)", r.json?.data?.v4 && r.json.data.v4.misplaced.length === 0 && !/^move /.test((r.json.data.v4.top[0] || {}).text || ""));
  r = await call("POST", `/api/resume/ai/move/${id}`, { tok: T, body: { field: "projects", entryId: r.json.data.moved.entryId, to: "delete" } });
  d = await fresh(id);
  check("builder: delete", r.status === 200 && !d.projects.some((p) => /Shopify/.test(p.name)));
  r = await call("POST", `/api/resume/ai/move/${id}`, { tok: T, body: { field: "certifications", entryId: oid(), to: "projects" } });
  check("an entry that isn't there → 404", r.status === 404);
  r = await call("POST", `/api/resume/ai/move/${id}`, { tok: T, body: { field: "skills", entryId: oid(), to: "projects" } });
  check("a section that can't move → 400", r.status === 400);
  const other = oid();
  fake.seed(coll("User"), [user(other, "student", "Other Student", {})]);
  r = await call("POST", `/api/resume/ai/move/${id}`, { tok: token(other, "student"), body: { field: "certifications", entryId: String(d.certifications[0]._id), to: "projects" } });
  check("someone else's resume → 404", r.status === 404);
  // chat: the card's move button while the coach is asking about that entry
  id = newResume();
  await open(id, "extras");
  r = await say(id, SHOP);
  const pc = cards(r).find((c) => c.field === "projects");
  r = await call("POST", `/api/resume/ai/chat/${id}/move`, { tok: T, body: { field: "projects", entryId: pc.entryId, to: "experience" } });
  d = await fresh(id);
  check("chat: move to experience → in experience, the chat goes on (V4 score in the reply)", r.status === 200 && d.workExperience.length === 1 && !d.projects.some((p) => /Shopify/.test(p.name)) && typeof r.json?.data?.v4?.score === "number", JSON.stringify(r.json?.data?.messages?.map((m) => m.text)));
  r = await call("POST", `/api/resume/ai/chat/${id}/move`, { tok: T, body: { field: "experience", entryId: String(d.workExperience[0]._id), to: "delete" } });
  d = await fresh(id);
  check("chat: undo (delete) → gone, the chat goes on", r.status === 200 && d.workExperience.length === 0 && qs(r).length > 0, qs(r).join(" / "));

  console.log("-- 7. skills");
  const assist = reqS("./services/resumeAssist");
  const rs = await fresh(newResume({ projects: [{ _id: oid(), name: "Quiz app", description: "Built a quiz app", technologies: ["React Native", "Firebase"] }], certifications: [{ name: "AWS Cloud Practitioner", organization: "AWS" }] }));
  let k = await assist.skills({ resume: rs, role: "Web developer intern", noAi: true });
  const lower = k.suggestions.map((x) => x.toLowerCase());
  check("skills (no AI): 10–15 options, no duplicates, none already on the resume", k.suggestions.length >= 10 && k.suggestions.length <= 15 && new Set(lower).size === lower.length && !lower.includes("javascript") && !lower.includes("react"), k.suggestions.join(", "));
  check("…from the profile first: the project's tools lead, with a why", k.items[0].name === "React Native" && /Quiz app/.test(k.items[0].why), JSON.stringify(k.items.slice(0, 2)));
  check("…the web developer kit: HTML, CSS, Git, Responsive Design", ["HTML", "CSS", "Git", "Responsive Design"].every((x) => k.suggestions.includes(x)), k.suggestions.join(", "));
  check("…grouped into technical / tools / soft", ["technical", "tools", "soft"].every((g) => Array.isArray(k.groups[g])) && k.groups.tools.includes("Git") && k.items.every((x) => x.why));
  const more = await assist.skills({ resume: rs, role: "Web developer intern", noAi: true, exclude: k.suggestions });
  check("…\"more\": 10+ new ones, none repeated", more.suggestions.length >= 10 && !more.suggestions.some((x) => k.suggestions.includes(x)), more.suggestions.join(", "));
  for (const [label, resume] of [["no role", { ...rs, targetJob: {} }], ["no role, no degree, nothing", { skills: [] }], ["no role, BBA", { education: [{ degree: "BBA" }], skills: [] }]]) {
    const x = await assist.skills({ resume, role: "", noAi: true });
    check(`skills with ${label}: still 10+`, x.suggestions.length >= 10, x.suggestions.join(", "));
  }
  for (const [label, out] of [["objects", { skills: [{ name: "Tailwind CSS", group: "tools", why: "fast styling" }, { foo: 1 }, { skill: "Postman" }] }], ["one string", { skills: ["Docker, Jest, Postman"] }], ["groups", { technical: ["Next.js"], tools: ["Postman"], soft: ["Teamwork"] }], ["junk", { skills: [{}, null, 3, "[object Object]"] }]]) {
    assist._setClient({ chat: { completions: { create: async () => ({ choices: [{ message: { content: JSON.stringify(out) } }] }) } } });
    const x = await assist.skills({ resume: rs, role: "Web developer intern" });
    check(`skills, AI says ${label}: 10+ strings, never [object Object]`, x.ai && x.suggestions.length >= 10 && x.suggestions.every((s) => typeof s === "string" && !/object/i.test(s)), x.suggestions.join(", "));
  }
  assist._setClient({ chat: { completions: { create: async () => { throw new Error("down"); } } } });
  const fb = await assist.skills({ resume: rs, role: "Web developer intern" });
  check("skills, AI down: the kit's chips (10+), ai false", !fb.ai && fb.suggestions.length >= 10);
  r = await call("POST", "/api/resume/ai/assist/skills", { tok: T, body: { resumeId: id, role: "Web developer intern", exclude: ["HTML"] } });
  check("the route: 10+ grouped options with whys, \"exclude\" honoured", r.status === 200 && r.json.data.suggestions.length >= 10 && !r.json.data.suggestions.includes("HTML") && Array.isArray(r.json.data.items), JSON.stringify(r.json).slice(0, 300));

  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
