// coach polish (fix/coach-polish), on fake-mongo with a scripted AI (no network, no key):
//   1. utils/entryMatch: the same entry told twice ("Legalsahulat" / "Legal Sahulat"), merge (no exact repeats), names
//      with capitals (tdc / MERN as typed), a project's technologies without its own name
//   2. the real resume (fixture.js, made-up contact): 75 or less with its fixes (merge, start date, make professional,
//      capitals); 85+ "ready to send" once they're done; the renderer prints bullets and hides "raftar application"
//   3. the chat: the same project told twice → asked (update / keep both / cancel), one entry, update merges
//   4. a project in plain words → 2–4 lines, no invented numbers (chat and "make this professional"); the AI down →
//      the student's words saved as a draft marked "needs fix", listed as a fix
//   5. a job with "still working there": "when did you start at tdc Company?"; capitals
//   6. the grade / CGPA is never asked
//   7. the one-tap fixes: merge and capitals (POST /tidy), the score straight after
//   node tests/resume-coach-polish/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
delete process.env.OPENAI_MODEL_COACH;
delete process.env.OPENAI_MODEL;
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const F = require("./fixture");
const HEAD = "coach-v3, coach-v4, coach-sort";
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": HEAD, ...(o.headers || {}) } });
const M = reqS("./utils/entryMatch");
const { scoreV4 } = reqS("./utils/resumeScoreV4");
const { renderResumeHTML } = reqS("./utils/resumeRender");

// ---------- 1. entryMatch ----------
check("the same name: \"Legalsahulat\" = \"Legal Sahulat\" = \"legalsahulat - AI legal help\"; \"Raftar\" = \"raftar application\"", M.sameName("Legalsahulat", "Legal Sahulat") && M.sameName("Legalsahulat", "legalsahulat - AI legal help") && M.sameName("Raftar", "raftar application"));
check("…but not different ones (\"Website\" / \"Website redesign\", \"Food delivery app\" / \"Food ordering app\")", !M.sameName("Website", "Website redesign") && !M.sameName("Food delivery app", "Food ordering app"));
check("a different role at the same company is a different entry", !M.findMatch("workExperience", [{ _id: "a", company: "tdc", position: "Intern" }], { company: "TDC", position: "Developer" }) && !!M.findMatch("workExperience", [{ _id: "a", company: "tdc company", position: "" }], { company: "tdc Company", position: "Intern" }));
check('capitals: "tdc company" → "tdc Company", "software engineer intern" → "Software Engineer Intern"; a name with capitals stays as typed ("Library app", "iPhone repair")',
  M.properCase("tdc company") === "tdc Company" && M.properCase("software engineer intern") === "Software Engineer Intern" && M.properCase("mern stack developer") === "mern Stack Developer" && M.properCase("Library app") === "Library app" && M.properCase("iPhone repair") === "iPhone repair", [M.properCase("tdc company"), M.properCase("software engineer intern")].join(" | "));
check("lowercaseName: \"tdc company\" yes, \"tdc Company\" / \"TDC\" no", M.lowercaseName("tdc company") && !M.lowercaseName("tdc Company") && !M.lowercaseName("TDC"));
check("a project's tools never its own name (\"raftar application\", \"Raftar\" go; \"React Native\" stays, also in \"React Native food app\")",
  JSON.stringify(M.techOf({ name: "Raftar", technologies: ["raftar application", "Raftar", "React Native"] })) === '["React Native"]' && JSON.stringify(M.techOf({ name: "React Native food app", technologies: ["React Native"] })) === '["React Native"]');
{
  const m = M.mergeInto("projects", { _id: "a", name: "Legalsahulat", description: "Build website using mern stack", technologies: ["MERN"] }, { _id: "b", name: "Legal Sahulat", bullets: ["build website using MERN stack.", "Added a RAG chatbot"], technologies: ["mern", "RAG"], url: "legal.example.org" });
  check("merge keeps every line once (an exact repeat, case and full stop aside, goes), the tools once, the missing link", m.bullets.length === 2 && m.technologies.join() === "MERN,RAG" && m.url === "legal.example.org" && m.description === m.bullets.join("\n") && m._id === "a", JSON.stringify(m));
}
check("an old project's description is read as its bullets", JSON.stringify(M.linesOfEntry("projects", { description: "- Built it\n- Tested it" })) === '["Built it","Tested it"]');

// ---------- 2. the real resume ----------
{
  const b = F.before();
  const s = scoreV4(b);
  const texts = s.fixes.map((f) => f.text);
  check(`the real resume scores 75 or less before the fixes (${s.score}, ${s.label})`, s.score <= 75 && s.labelKey !== "ready", JSON.stringify(s.caps));
  const merge = s.fixes.find((f) => f.merge);
  check("fix: \"Legalsahulat appears twice → merge\" (with the two entries)", !!merge && /^Legalsahulat appears twice → merge$/.test(merge.text) && merge.merge.field === "projects" && merge.merge.ids.join() === [F.id(4), F.id(5)].join(), texts.join(" | "));
  check("fix: \"add start date for tdc company\" (opens that job)", s.fixes.some((f) => f.text === "add start date for tdc company" && f.entryId === F.id(3)), texts.join(" | "));
  check("fix: make the one-line projects professional (with the entry)", s.fixes.filter((f) => f.professional && f.professional.field === "projects").length >= 2, texts.join(" | "));
  check("fix: names with capitals", s.fixes.some((f) => f.tidy === "case"), texts.join(" | "));
  check("the duplicate adds nothing: the same resume without the copy scores no lower before the cap", scoreV4({ ...b, projects: [b.projects[0], b.projects[2]] }).parts.find((p) => p.key === "projects").got >= s.parts.find((p) => p.key === "projects").got);
  const a = F.after(b);
  const sa = scoreV4(a);
  check(`after merge + bullets + start date + capitals: 85+ "ready to send" (${sa.score}, ${sa.label})`, sa.score >= 85 && sa.labelKey === "ready", JSON.stringify(sa.caps) + " " + sa.fixes.map((f) => f.text).join(" | "));
  const { recruiterCheck } = reqS("./utils/resumeScoreV4");
  const rcB = recruiterCheck(F.before(), {}); const rcA = recruiterCheck(F.after(), {});
  check("recruiter check: \"maybe\" while the duplicate holds the score, with it as a reason; \"likely shortlisted\" after the fixes", rcB.verdictKey === "maybe" && rcB.reasons[0].text === "the same entry appears twice" && rcA.verdictKey === "shortlisted", rcB.verdict + " | " + rcA.verdict);
  check("…and none of those fixes is left", !sa.fixes.some((f) => f.merge || f.professional || f.tidy || /start date/.test(f.text)));
  // one fix at a time: still below "ready to send" until all are done
  const onlyMerged = { ...b, projects: [a.projects[0], b.projects[2]] };
  check("only merged: still not \"ready to send\" (one-line project, start date, capitals left)", scoreV4(onlyMerged).score < 85);
  const noStart = JSON.parse(JSON.stringify(a)); delete noStart.workExperience[0].startDate;
  check("a job with \"Present\" and no start date caps it (79)", scoreV4(noStart).score <= 79 && scoreV4(noStart).fixes.some((f) => /^add start date for tdc Company$/.test(f.text)));
  const lower = JSON.parse(JSON.stringify(a)); lower.workExperience[0].company = "tdc company";
  check("names in small letters cap it (84)", scoreV4(lower).score <= 84);
  const repeat = JSON.parse(JSON.stringify(a)); repeat.professionalSummary.summary = "Built 6 React Native screens for the student app used by 2,000 students. Fixed 25 bugs reported by the QA team across the booking and events flows.";
  check("a summary that repeats the experience lines caps it (84)", scoreV4(repeat).score <= 84 && scoreV4(repeat).fixes.some((f) => /repeats your experience/.test(f.text)));
  const nf = JSON.parse(JSON.stringify(a)); nf.projects[1].needsFix = true;
  check("a draft marked \"needs fix\" is a fix (make it professional) and caps it", scoreV4(nf).score <= 79 && scoreV4(nf).fixes.some((f) => f.professional && /make Raftar professional/.test(f.text)));
  check("the CGPA is never the education tip", !JSON.stringify(scoreV4({ ...a, education: [{ institution: "Sample University", degree: "BS CS", endDate: "2025-06-01" }] })).match(/CGPA/));
  // the renderer
  const htmlB = renderResumeHTML(b, "modern_ats");
  check("the renderer hides a technology that is the project's own name (\"raftar application\", \"Raftar\")", !/raftar application/i.test(htmlB) && /React Native, Firebase/.test(htmlB));
  const htmlA = renderResumeHTML(a, "modern_ats");
  check("the renderer prints a project's bullets as bullets, once each (description mirrors them for older apps)", /<li dir="auto">Added a RAG chatbot that answers from Pakistani law documents<\/li>/.test(htmlA) && (htmlA.match(/Added a RAG chatbot/g) || []).length === 1);
  const old = { ...b, projects: [{ name: "Old", description: "A paragraph line" }] };
  check("an old project without bullets prints as before (its description)", /<p dir="auto">A paragraph line<\/p>/.test(renderResumeHTML(old, "modern_ats")));
}

// ---------- the chat ----------
const P = oid();
fake.seed(coll("User"), [user(P, "student", "Hamza Example", { phone: "0300 0000000", city: "Karachi" })]);
const T = token(P, "student");
const base = (o = {}) => ({ user: P, personalInfo: { firstName: "Hamza", lastName: "Example", email: "hamza@example.org", phone: "0300 0000000", city: "Karachi" }, settings: { track: "fresher" },
  targetJob: { jobTitle: "MERN Stack Developer" }, education: [{ _id: oid(), institution: "Sample University", degree: "BS Computer Science", startDate: new Date("2021-09-01"), endDate: new Date("2025-06-01") }],
  projects: [{ _id: oid(), name: "Legalsahulat", bullets: ["Built a legal help website on the MERN stack"], description: "Built a legal help website on the MERN stack", technologies: ["MERN"] }],
  skills: [{ name: "JavaScript" }, { name: "React" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [], ...o });
const newResume = (o) => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...base(o) }]); return id; };

const SAY = {}; const PULL = {};
const tell = (original, sections, pulls = {}) => { SAY[original] = { english: original, sections }; Object.assign(PULL, pulls); };
let aiMode = "normal";
let rewriteLines = null;
reqS("./services/resumeCoach")._setClient({ chat: { completions: { create: async (req) => {
  const sys = req.messages[0].content; const u = JSON.parse(req.messages[1].content || "{}");
  const kind = /Say what kind it is/.test(sys) ? "triage" : /From a student's answer/.test(sys) ? "pull" : /Rewrite one resume entry/.test(sys) ? "rewrite" : /spelling mistakes/.test(sys) ? "spelling" : "other";
  if (aiMode === "down" && kind !== "spelling") throw new Error("ai down");
  let out = {};
  if (kind === "triage") { const s = SAY[u.answer] || { english: u.answer, sections: [] }; out = { kind: "answer", language: "en", english: s.english, sections: s.sections.map((x) => ({ section: x, text: s.english })) }; }
  else if (kind === "pull") { const p = PULL[u.answer] || {}; out = Object.fromEntries(Object.keys(u.format || {}).filter((f) => p[f] !== undefined).map((f) => [f, p[f]])); }
  else if (kind === "rewrite") out = { bullets: rewriteLines || [], fixed: [] };
  else if (kind === "spelling") out = { mistakes: [] };
  return { choices: [{ message: { content: JSON.stringify(out) } }] };
} } } });
let assistOut = null;
reqS("./services/resumeAssist")._setClient({ chat: { completions: { create: async () => {
  if (!assistOut) throw new Error("ai down");
  return { choices: [{ message: { content: JSON.stringify(assistOut) } }] };
} } } });

const AGAIN = "I built Legal Sahulat, a legal help website, and added a RAG chatbot that answers legal questions";
tell(AGAIN, ["project"], { [AGAIN]: { name: "Legal Sahulat", did: ["built a RAG chatbot that answers legal questions"], tools: ["MERN", "RAG", "Legal Sahulat"] } });
const PLAIN = "Build website using mern stack and rag based system for my cousin's shop called Dukaan";
tell(PLAIN, ["project"], { [PLAIN]: { name: "Dukaan website", did: ["build website using mern stack and rag based system"], tools: ["MERN", "RAG"] } });
const JOB = "I work at tdc company as a software engineer intern, still working there";
tell(JOB, ["experience"], { [JOB]: { organisation: "tdc company", role: "software engineer intern", did: [] } });
const JOBDID = "I build React Native screens for the student app and fix bugs";
tell(JOBDID, ["experience"], { [JOBDID]: { did: ["build React Native screens for the student app", "fix bugs"], tools: ["React Native"] } });

const Resume = reqS("./models/Resume");
const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
const open = (id, topic) => call("GET", `/api/resume/ai/chat/${id}${topic ? `?topic=${topic}` : ""}`, { tok: T });
const say = async (id, text) => { const x = await call("POST", `/api/resume/ai/chat/${id}`, { tok: T, body: { text } }); if (process.env.DBG) console.log("  >", text, "\n    ", (x.json?.data?.messages || []).map((m) => (m.card ? "[card " + (m.card.title || "") + "]" : m.text)).join(" / "), x.json?.data?.suggestions ? "SUG " + JSON.stringify(x.json.data.suggestions.items) : ""); return x; };
const keep = (id, s) => call("POST", `/api/resume/ai/chat/${id}/keep`, { tok: T, body: { entryId: s.entryId, lines: s.items } });
const msgs = (r) => r.json?.data?.messages || [];
const qs = (r) => msgs(r).filter((m) => !m.card).map((m) => m.text);
const cards = (r) => msgs(r).filter((m) => m.card).map((m) => m.card);
// answer the follow-ups ("what came out of it?") with skip until the coach shows lines (or moves on)
const toLines = async (id, r) => { for (let i = 0; i < 6 && r.json?.data && !r.json.data.suggestions && /what came out|result|number|challenge|tools|own part/i.test(qs(r).join(" ")); i++) r = await say(id, /tools/i.test(qs(r).join(" ")) ? "MERN" : "it is a working demo"); return r; };

(async () => {
  const server = h.start();
  process.env.FLAG_RESUME_COACH_V3 = "on"; process.env.FLAG_RESUME_COACH = "on"; process.env.FLAG_RESUME_V2 = "on"; process.env.FLAG_RESUME_COACH_V4 = "on";
  let r; let d; let id;

  console.log("-- 3. the same project told twice");
  rewriteLines = ["Built a RAG chatbot that answers legal questions", "Built a legal help website on the MERN stack"];
  id = newResume();
  await open(id, "projects");
  r = await say(id, AGAIN);
  d = await fresh(id);
  check("told again: nothing added yet (one Legalsahulat)", d.projects.length === 1, d.projects.map((p) => p.name).join(" | "));
  check("…the coach asks: \"you already added Legalsahulat. should i update it with this new detail?\"", qs(r).includes("you already added Legalsahulat. should i update it with this new detail?"), qs(r).join(" / "));
  check("…with the buttons update / keep both / cancel", JSON.stringify(r.json.data.chips || r.json.data.ux?.chips || []).includes("update") && JSON.stringify(r.json.data.chips || r.json.data.ux?.chips || []).includes("keep both"), JSON.stringify(r.json.data.chips || r.json.data.ux?.chips));
  r = await say(id, "update");
  r = await toLines(id, r);
  check("update: the coach writes lines for that same entry", !!r.json.data.suggestions && r.json.data.suggestions.entryId === String(d.projects[0]._id), JSON.stringify(r.json.data.suggestions) + " " + qs(r).join(" / "));
  if (r.json.data.suggestions) r = await keep(id, r.json.data.suggestions);
  d = await fresh(id);
  check("…still one entry, the new detail merged in, no line twice", d.projects.length === 1 && d.projects[0].bullets.length === 2 && d.projects[0].bullets.some((b) => /RAG chatbot/.test(b)), JSON.stringify(d.projects));
  check("…its tools: the new ones added, never its own name", d.projects[0].technologies.includes("RAG") && !d.projects[0].technologies.some((t) => /sahulat/i.test(t)), JSON.stringify(d.projects[0].technologies));
  check("…its description mirrors the bullets (older apps)", d.projects[0].description === d.projects[0].bullets.join("\n"));
  id = newResume(); await open(id, "projects"); await say(id, AGAIN);
  r = await say(id, "keep both");
  d = await fresh(id);
  check("keep both: a second entry, on purpose", d.projects.length === 2);
  id = newResume(); await open(id, "projects"); await say(id, AGAIN);
  r = await say(id, "cancel");
  d = await fresh(id);
  check("cancel: nothing added, \"ok, i've left Legalsahulat as it is.\"", d.projects.length === 1 && qs(r).includes("ok, i've left Legalsahulat as it is."), qs(r).join(" / "));
  check("…and the coach doesn't ask for another project right away", !qs(r).some((t) => /best project|tell me about a project|another project/i.test(t)), qs(r).join(" / "));

  console.log("-- 4. plain words → professional lines");
  rewriteLines = ["Built the Dukaan website on the MERN stack with a RAG based search", "Designed the site for a family shop", "Grew sales by 300% in a month"];
  id = newResume({ projects: [] });
  await open(id, "projects");
  r = await say(id, PLAIN);
  r = await toLines(id, r);
  const sug = r.json.data.suggestions;
  check("a project in plain words → 2–4 lines in the editable card (keep / edit)", !!sug && sug.items.length >= 2 && sug.items.length <= 4, JSON.stringify(sug) + " " + qs(r).join(" / "));
  check("…no invented number (\"300%\" never said: dropped or [X])", !!sug && !sug.items.some((l) => /300/.test(l)), JSON.stringify(sug && sug.items));
  d = await fresh(id);
  check("…the project name as typed with a capital; its tools are real tools", d.projects[0] && d.projects[0].name === "Dukaan website" && d.projects[0].technologies.join() === "MERN,RAG", JSON.stringify(d.projects[0]));
  // the AI down at the rewrite: the student's words saved as a draft marked "needs fix", listed as a fix
  rewriteLines = [];
  id = newResume({ projects: [] });
  await open(id, "projects");
  r = await say(id, PLAIN);
  r = await toLines(id, r);
  d = await fresh(id);
  const dk = d.projects.find((p) => /dukaan/i.test(p.name));
  check("AI can't rewrite: the student's words saved as a draft bullet marked \"needs fix\" (no keep card as if final)", !!dk && dk.needsFix === true && dk.bullets.length >= 1 && !r.json.data.suggestions, JSON.stringify(dk) + " " + qs(r).join(" / "));
  check("…the coach says so in one line", qs(r).some((t) => /saved your words as a draft marked "needs fix"/.test(t)), qs(r).join(" / "));
  check("…and it shows in the fixes as \"make … professional\"", scoreV4(d).fixes.some((f) => f.professional && f.professional.entryId === String(dk._id)), scoreV4(d).fixes.map((f) => f.text).join(" | "));
  // "make this professional" (the builder, the view, the fixes list): 2–4 lines, nothing invented
  id = newResume({ projects: [{ _id: oid(), name: "Dukaan website", description: "Build website using mern stack and rag based system.", technologies: ["MERN", "RAG"] }] });
  d = await fresh(id);
  assistOut = { lines: ["Built the Dukaan website using the MERN stack", "Added a RAG based system to answer product questions", "Served 500 customers in the first month"] };
  r = await call("POST", "/api/resume/ai/assist/entry", { tok: T, body: { resumeId: id, field: "projects", entryId: d.projects[0]._id } });
  check("make this professional: 2–4 lines from the entry's own words", r.status === 200 && r.json.data.lines.length >= 2 && r.json.data.lines.length <= 4, JSON.stringify(r.json));
  check("…an invented number becomes [X] (or the line goes)", r.status === 200 && !r.json.data.lines.some((l) => /500/.test(l)), JSON.stringify(r.json.data));
  check("…nothing is saved until the student taps save (the card)", !((await fresh(id)).projects[0].bullets || []).length);
  assistOut = null;
  r = await call("POST", "/api/resume/ai/assist/entry", { tok: T, body: { resumeId: id, field: "projects", entryId: d.projects[0]._id } });
  check("…the AI down: a friendly 503, nothing changed", r.status === 503 && /isn't available/.test(r.json.message || r.json.error || JSON.stringify(r.json)), JSON.stringify(r.json));
  r = await call("POST", "/api/resume/ai/assist/entry", { tok: T, body: { resumeId: id, field: "skills", entryId: d.projects[0]._id } });
  check("…only for a project, job or society entry", r.status === 400);

  console.log("-- 5. a job with no start date, capitals");
  rewriteLines = ["Built React Native screens for the student app", "Fixed bugs in the student app"];
  id = newResume({ settings: { track: "experienced" } });
  await open(id, "experience");
  r = await say(id, JOB);
  d = await fresh(id);
  check("the company and title get capitals (\"tdc Company\", \"Software Engineer Intern\")", d.workExperience[0] && d.workExperience[0].company === "tdc Company" && d.workExperience[0].position === "Software Engineer Intern", JSON.stringify(d.workExperience));
  check("\"still working there\" with no start: \"when did you start at tdc Company?\"", qs(r).some((t) => /^when did you start at tdc Company\?/.test(t)), qs(r).join(" / "));
  r = await say(id, "July 2024");
  d = await fresh(id);
  check("…the start date is saved (and it is still current)", !!d.workExperience[0].startDate && new Date(d.workExperience[0].startDate).getUTCMonth() === 6 && d.workExperience[0].current === true, JSON.stringify(d.workExperience[0]));

  console.log("-- 6. the grade is never asked");
  id = newResume({ projects: [], skills: [], education: [{ _id: oid(), institution: "Sample University", degree: "BS Computer Science", startDate: new Date("2021-09-01"), endDate: new Date("2025-06-01") }] });
  const seen = [];
  r = await open(id); seen.push(...qs(r));
  for (let i = 0; i < 30 && !r.json?.data?.done; i++) { r = await say(id, /finish now/.test(qs(r).join(" ")) ? "keep going" : "skip"); seen.push(...qs(r)); }
  check(`the coach never asks for a CGPA, GPA, marks or grade (${seen.length} messages)`, !seen.some((t) => /\b(cgpa|gpa|marks|your grade)\b/i.test(t)), seen.filter((t) => /cgpa|gpa|marks|grade/i.test(t)).join(" / "));
  check("…and the rules no longer list it as missing", !reqS("./utils/resumeRules").resumeStrengthV2(await fresh(id), null).gaps.some((g) => g.key === "education_grade"));

  console.log("-- 7. the one-tap fixes");
  const b = F.before(); const fid = b._id; fake.seed(coll("Resume"), [{ ...b, _id: fid, user: P }]);
  r = await call("POST", `/api/resume/ai/tidy/${fid}`, { tok: T, body: { action: "merge", field: "projects", ids: [F.id(4), F.id(5)] } });
  check("merge: one Legalsahulat, every line once, the second's tools and lines in it", r.status === 200 && r.json.data.resume.projects.length === 2 && r.json.data.resume.projects[0].bullets.length === 2 && r.json.data.resume.projects[0].technologies.includes("MongoDB"), JSON.stringify(r.json.data && r.json.data.resume.projects));
  check("…the score comes back straight away, without the merge fix", r.status === 200 && !r.json.data.v4.fixes.some((f) => f.merge), JSON.stringify(r.json.data && r.json.data.v4.fixes));
  r = await call("POST", `/api/resume/ai/tidy/${fid}`, { tok: T, body: { action: "case" } });
  check("capitals: \"tdc Company\", \"Software Engineer Intern\"", r.status === 200 && r.json.data.resume.workExperience[0].company === "tdc Company" && r.json.data.resume.workExperience[0].position === "Software Engineer Intern");
  r = await call("POST", `/api/resume/ai/tidy/${fid}`, { tok: T, body: { action: "merge", field: "projects", ids: [F.id(4), F.id(5)] } });
  check("merging a pair already merged: 404, nothing changes", r.status === 404);
  r = await call("POST", `/api/resume/ai/tidy/${fid}`, { tok: T, body: { action: "nuke" } });
  check("an unknown action: 400", r.status === 400);
  r = await call("POST", `/api/resume/ai/tidy/${oid()}`, { tok: T, body: { action: "case" } });
  check("someone else's / no resume: 404", r.status === 404);

  // the AI-down 503 above is the point of that check; every other reply still has to be under 500
  const expected = h.responses.filter((x) => x.status === 503 && /"code":"AI_UNAVAILABLE"/.test(x.text));
  check(`the only 5xx reply is the expected "AI unavailable" 503`, expected.length === 1 && h.responses.filter((x) => x.status >= 500).length === 1);
  for (const x of expected) h.responses.splice(h.responses.indexOf(x), 1);
  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
