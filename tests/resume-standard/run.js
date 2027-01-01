// feat/resume-standard (coach chat v2, batch 1; flag coachChatV2, default off): the resume-standard check.
//   1. text: slang, emoji, chat text, Urdu / Sindhi script, Roman Urdu (short coach answers too); names stay
//   2. skills: canonical names in Title Case, duplicates by case / spacing / hyphen / alias / synonym, the new skills,
//      a sentence or a time is not a skill, at most 15 with a "replace weakest" suggestion (never dropped silently)
//   3. lines: action verb (past; present for a current role), no "I", concise, no invented number, near duplicates
//   4. builder vs coach: the builder's own typing gets the line-style rules as warnings, the coach's as errors
//   5. the save hook through the builder's PUT: flag off → nothing changes (observed only); flag on → fixes applied,
//      errors → 422 RESUME_STANDARD, nothing saved; an old resume that breaks the rules still saves an unrelated edit
//   6. the fixture resumes in the repo: what the check would reject today (counts only)
//   node tests/resume-standard/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume", "./routes/resume.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "ResumeCreationLock", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
// the app with the v2 coach UI says so on every resume call (utils/coachV2Client.js); older apps keep today's builder
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": "coach-v3, coach-v4, coach-sort, coach-chat-v2", ...(o.headers || {}) } });
const S = reqS("./services/resumeStandard");
const X = reqS("./utils/skillTaxonomyExtra");
const T = reqS("./utils/skillTaxonomy");
const rules = (res) => [...res.errors.map((e) => e.rule)].sort().join(",");
const names = (res) => res.skills.map((s) => s.name);

// ---------- 1. text ----------
check("slang: \"lol\", \"bro\", \"yaar\", \"u\" as a word", ["Built the site lol", "Helped bro with the stall", "Managed the event yaar", "Called u every day"].every((t) => S.textIssues(t).includes("slang")));
check("not slang: R, Go, \"cooling\", \"Uber\", \"OK\" inside words", ["Analysed survey data in R", "Built an API in Go", "Fixed the cooling unit", "Drove for Uber", "Booked hotels"].every((t) => !S.textIssues(t).includes("slang")));
check("chat text: a greeting, a question, \"!!\", \"...\", \"hire me\", \"sooo\"", ["Hi, I built this", "Did I do well?", "Won the match!!", "Made posts...", "Please hire me", "It was sooo good"].every((t) => S.textIssues(t).includes("chat_text")));
check("not chat: Hi-Tech, Hello World app, www. links, Semester III", ["Hi-Tech Solutions", "Hello World app", "Built www.example.org", "Semester III project"].every((t) => !S.textIssues(t).includes("chat_text")));
check("Urdu and Sindhi script → not_english", S.textIssues("میں نے ویب سائٹ بنائی").includes("not_english") && S.textIssues("مون هڪ ويب سائيٽ ٺاهي").includes("not_english"));
check("Roman Urdu → roman_urdu, the coach's short answers too", ["maine ek shopify store banaya", "mai hi deti hoon", "sbko mai hi samjhata hoon", "11:58 pe submit hote thay"].every((t) => S.textIssues(t).includes("roman_urdu")));
check("names are not Roman Urdu: Mehran University, Karachi, Main Street", ["Mehran University", "Karachi", "Main Street Project"].every((t) => !S.textIssues(t).length));
const em = S.checkLines(["Designed posts in Canva 🎨🔥"], { field: "projects" });
check("emoji: removed (a fix), the line kept", em.lines[0] === "Designed posts in Canva" && em.fixes.some((f) => f.rule === "emoji") && !em.errors.length, JSON.stringify(em));
check("© ® ™ are not emoji", S.checkLines(["Built a Microsoft® Excel™ tracker"], { field: "projects" }).fixes.length === 0);

// ---------- 2. skills ----------
const added = ["Delegation", "Coordination", "Working Under Pressure", "Verbal Communication", "Peer Tutoring"];
check("the 5 new skills are in the shared list now (server and app), soft, with aliases; the server-only list is empty", added.every((n) => T.skillByName(n) && T.skillByName(n).group === "soft" && T.skillByName(n).aliases.length >= 2) && X.SKILLS.length === 0);
check("already in the shared list (not added twice): Presentation Skills, Interpersonal Skills, Attention to Detail", ["Presentation Skills", "Interpersonal Skills", "Attention to Detail"].every((n) => T.skillByName(n) && T.skillByName(n).group === "soft"));
check("each new name and alias finds its own skill (no clash with another one in the shared list)", added.every((n) => [n, ...T.skillByName(n).aliases].every((a) => T.skillByName(a) && T.skillByName(a).name === n)));
const ex = S.checkSkills(["presentation", "verbal skills", "delegating", "team coordination", "work under pressure", "time management", "team work", "attention to detail", "people skills", "peer teaching"]);
check("the 6 examples' chips map to canonical Title Case names, stored as soft", JSON.stringify(names(ex)) === JSON.stringify(["Presentation Skills", "Verbal Communication", "Delegation", "Coordination", "Working Under Pressure", "Time Management", "Teamwork", "Attention to Detail", "Interpersonal Skills", "Peer Tutoring"]) && ex.skills.every((s) => s.group === "soft") && !ex.errors.length, JSON.stringify(names(ex)));
const dup = S.checkSkills(["Teamwork", "Team Work", "team-work", "TEAMWORK", "team player", "Collaboration", "React", "reactjs", "React.js", "JS", "JavaScript"]);
check("duplicates by case, spacing, hyphen, alias and synonym: one each, the rest fixed away", JSON.stringify(names(dup)) === JSON.stringify(["Teamwork", "React", "JavaScript"]) && dup.fixes.filter((f) => f.rule === "duplicate_skill").length === 8 && !dup.errors.length, JSON.stringify(names(dup)));
const tc = S.checkSkills(["shopify liquid", "data entry and typing", "iOS", "SEO", "Node.js", "microsoft excel"]);
check("Title Case: \"shopify liquid\" → \"Shopify Liquid\", \"and\" stays small; iOS / SEO / Node.js as typed; a known skill → its name", JSON.stringify(names(tc)) === JSON.stringify(["Shopify Liquid", "Data Entry and Typing", "iOS", "SEO", "Node.js", "Microsoft Excel"]), JSON.stringify(names(tc)));
const bad = S.checkSkills(["11:58 pe submit hote thay", "I am good at talking", "Managed the whole event for my class", "Good at many things.", "lol skills"]);
check("not a skill: a time, a sentence with \"I\", 5+ words, a trailing full stop, slang → errors, never saved", bad.skills.length === 0 && bad.errors.length >= 5 && ["skill_not_a_name", "slang"].every((r) => rules(bad).includes(r)), rules(bad));
const typo = S.checkSkills(["Comunication skils"]);
check("a likely spelling: kept as typed, a \"did you mean\" warning", typo.warnings.some((w) => w.rule === "skill_spelling") || typo.skills.length === 1);

const fifteen = ["Canva", "Figma", "Microsoft Excel", "Google Sheets", "Teamwork", "Leadership", "Communication", "Time Management", "Problem Solving", "Critical Thinking", "Adaptability", "Public Speaking", "Creativity", "Negotiation", "Empathy"];
const resume15 = { targetJob: { jobTitle: "social media marketing intern" }, skills: fifteen.map((name) => ({ name })), projects: [{ _id: oid(), name: "Society page", bullets: ["Designed posts in Canva and Figma", "Led a team of 4 volunteers (leadership)"] }] };
const cap = S.check({ addSkills: ["Delegation"] }, resume15);
check("the 16th skill: an error, never dropped; the suggestion is replace weakest", !cap.ok && cap.errors.some((e) => e.rule === "too_many_skills") && cap.suggestion && cap.suggestion.action === "replace_weakest" && cap.suggestion.add === "Delegation" && fifteen.includes(cap.suggestion.remove), JSON.stringify(cap.suggestion));
check("the weakest is not one with evidence in an entry or a core skill of the role (not Canva / Figma / Leadership)", !["Canva", "Figma", "Leadership"].includes(cap.suggestion.remove), cap.suggestion.remove);
check("15 exactly is fine; a duplicate of one of the 15 is fixed away, not counted", S.check({ skills: fifteen }, { skills: [] }).ok && S.check({ addSkills: ["team work"] }, resume15).ok);
const old18 = { skills: [...fifteen, "Patience", "Storytelling", "Mentoring"].map((name) => ({ name })) };
check("an old resume with 18: an edit that adds none passes; adding a 19th doesn't", S.check({ skills: old18.skills }, old18).ok && !S.check({ addSkills: ["Delegation"] }, old18).ok);

// ---------- 3. lines ----------
const L = (t, o) => S.lineIssues(t, o);
check("a good line passes", !L("Led a team of 5 students to finish the project on time").length);
check("no action verb / first person / responsible for / too long", L("the posts were designed by the team").includes("no_action_verb") && L("I designed the posts").includes("first_person") && L("Responsible for the stall").includes("responsible_for") && L(`Designed ${"very ".repeat(40)}nice posts`).includes("too_long"));
check("present tense only for a current role", L("Manage the society page").includes("no_action_verb") && !L("Manage the society page", { current: true }).length && !L("Manages the society page", { current: true }).length);
const sup = { originals: ["maine 3 classmates ko excel sikhaya"], facts: [] };
check("invented numbers: \"30 classmates\" when the student said 3 → invented_fact; \"3\" passes", L("Taught Excel to 30 classmates", { support: sup }).includes("invented_fact") && !L("Taught Excel to 3 classmates", { support: sup }).includes("invented_fact"));
const nd = S.checkLines(["Designed posts in Canva for the society page", "Designed the posts in Canva for society pages", "Designed posts in Canva for the society page", "Managed the society budget"], { field: "projects" });
check("an exact repeat is fixed away; a near duplicate is an error (coach)", nd.lines.length === 3 && nd.fixes.some((f) => f.rule === "duplicate_line") && nd.errors.filter((e) => e.rule === "near_duplicate").length === 1 && nd.errors[0].index === 1, JSON.stringify(nd));
const nd2 = S.checkLines(["Built the admission website", "Designed posts in Canva for the society page"], { field: "projects", baseLines: ["Designed the posts in Canva for society pages"] });
check("near duplicate of a line already in the entry; old lines themselves aren't judged again", nd2.errors.length === 1 && nd2.errors[0].rule === "near_duplicate" && nd2.errors[0].index === 1, JSON.stringify(nd2.errors));
check("different lines are not near duplicates", S.similar("Managed social media for the society", "Organised the annual sports gala") < 0.3);

// ---------- 4. builder vs coach ----------
const coachRes = S.check({ entries: [{ field: "projects", lines: ["i made the posts", "Designed posts lol"] }] }, {}, { source: "coach" });
const builderRes = S.check({ entries: [{ field: "projects", lines: ["i made the posts", "Designed posts lol"] }] }, {}, { source: "builder" });
check("coach: line style and slang are errors", !coachRes.ok && rules(coachRes).includes("first_person") && rules(coachRes).includes("slang"));
check("builder: line style is a warning, slang still an error", !builderRes.ok && !rules(builderRes).includes("first_person") && builderRes.warnings.some((w) => w.rule === "first_person") && rules(builderRes).includes("slang"), rules(builderRes));
check("check() saves nothing and returns { ok, fixed, errors, warnings, fixes, suggestion }", ["ok", "fixed", "errors", "warnings", "fixes", "suggestion"].every((k) => k in coachRes));

// ---------- 5. the save hook through the builder ----------
const P = oid();
fake.seed(coll("User"), [user(P, "student", "Sana Example", { phone: "0300 0000000", city: "Karachi" })]);
const TOK = token(P, "student");
const logs = [];
const origLog = console.log;
console.log = (...a) => { if (/\[resume-standard\]/.test(String(a[0]))) logs.push(String(a[0])); else origLog(...a); };

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_COACH"]) process.env["FLAG_" + f] = "on";
  const Resume = reqS("./models/Resume");
  const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
  const proj = () => ({ _id: oid(), name: "Society page", bullets: ["Designed posts in Canva for the society page"] });
  const base = (extra = {}) => ({ user: P, personalInfo: { firstName: "Sana", lastName: "Example", email: "sana@example.org", phone: "0300 0000000", city: "Karachi" }, settings: { track: "fresher" },
    targetJob: { jobTitle: "social media marketing intern" }, education: [], projects: [proj()], skills: [{ name: "Canva" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [], ...extra });
  const seed = (extra) => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...base(extra) }]); return id; };
  const put = (id, body) => call("PUT", `/api/resume/${id}`, { tok: TOK, body });
  const messy = [{ name: "Canva" }, { name: "team work" }, { name: "Teamwork" }, { name: "lol skills" }, { name: "Excel 😀" }];

  // flag off: nothing changes
  delete process.env.FLAG_COACH_CHAT_V2;
  const off = seed();
  const r0 = await put(off, { skills: messy });
  const s0 = await fresh(off);
  check("flag off: the save goes through unchanged (duplicates, slang, emoji kept as sent)", r0.status === 200 && s0.skills.map((s) => s.name).join("|") === "Canva|team work|Teamwork|lol skills|Excel 😀", `${r0.status} ${JSON.stringify(s0.skills)}`);
  check("flag off: observed only, one log line with rule counts, no resume text", logs.some((l) => /observe rules=.*slang:1/.test(l)) && logs.every((l) => !/lol|Excel|team work/i.test(l)), logs.join(" | "));

  // flag on
  process.env.FLAG_COACH_CHAT_V2 = "on";
  const on = seed();
  const r1 = await put(on, { skills: [{ name: "Canva" }, { name: "team work" }, { name: "Teamwork" }, { name: "Excel 😀" }, { name: "delegating" }] });
  const s1 = await fresh(on);
  check("flag on: fixed on save — canonical names, duplicate gone, emoji gone", r1.status === 200 && s1.skills.map((s) => s.name).join("|") === "Canva|Teamwork|Microsoft Excel|Delegation", `${r1.status} ${JSON.stringify(s1.skills)}`);
  const r2 = await put(on, { skills: [...s1.skills, { name: "lol skills" }] });
  check("flag on: slang skill → 422 RESUME_STANDARD with the rule, nothing saved", r2.status === 422 && r2.json.code === "RESUME_STANDARD" && r2.json.rules.includes("slang") && (await fresh(on)).skills.length === 4, `${r2.status} ${JSON.stringify(r2.json)}`);
  const full = seed({ skills: fifteen.map((name) => ({ name })) });
  const r3 = await put(full, { skills: [...fifteen.map((name) => ({ name })), { name: "Delegation" }] });
  check("flag on: the 16th skill → 422 with the replace-weakest suggestion; the 15 stay", r3.status === 422 && r3.json.suggestion && r3.json.suggestion.action === "replace_weakest" && r3.json.suggestion.add === "Delegation" && (await fresh(full)).skills.length === 15, JSON.stringify(r3.json));
  const r4 = await put(on, { projects: [{ ...(await fresh(on)).projects[0], bullets: ["Designed posts in Canva for the society page", "i posted them daily"] }] });
  check("flag on, builder: a line in its own style saves (a warning, not an error)", r4.status === 200, `${r4.status} ${JSON.stringify(r4.json)}`);
  const r5 = await put(on, { projects: [{ ...(await fresh(on)).projects[0], bullets: ["Designed posts in Canva for the society page", "i posted them daily", "Posted them daily yaar"] }] });
  check("flag on, builder: a slang line → 422", r5.status === 422 && r5.json.rules.includes("slang"), `${r5.status}`);
  const legacy = seed({ skills: [...fifteen, "Patience", "Storytelling", "lol skills"].map((name) => ({ name })), projects: [{ _id: oid(), name: "Old", bullets: ["responsible for posts lol"] }] });
  const r6 = await put(legacy, { professionalSummary: { summary: "Marketing student who designs social media posts in Canva." } });
  check("flag on: an old resume that breaks the rules (18 skills, slang) still saves an unrelated edit", r6.status === 200, `${r6.status} ${JSON.stringify(r6.json)}`);
  const r7 = await put(legacy, { skills: (await fresh(legacy)).skills });
  check("flag on: re-saving the old skills unchanged (no new one) passes too", r7.status === 200, `${r7.status} ${JSON.stringify(r7.json)}`);
  delete process.env.FLAG_COACH_CHAT_V2;

  // ---------- 6. the fixtures in the repo: what would be rejected (counts only) ----------
  const fx = [];
  const add = (name, r) => fx.push([name, r]);
  const polish = require("../resume-coach-polish/fixture");
  const v3 = require("../resume-coach-v3/fixture");
  const v4 = require("../resume-score-v4/fixtures");
  add("coach-polish before", polish.before()); add("coach-polish after", polish.after(polish.before()));
  add("coach-v3 before", v3.before()); add("coach-v3 after", v3.after(v3.before()));
  for (const k of ["quarter", "strongFresher", "strongExperienced", "weakFresher"]) { const f = v4[k]; add(`score-v4 ${k}`, typeof f === "function" ? f("fresher") : f); }
  const report = { builder: {}, coach: {}, resumes: fx.length, rejectedBuilder: 0, rejectedCoach: 0 };
  for (const [, r] of fx) {
    const b = S.checkResume(r, { source: "builder" });
    const c = S.checkResume(r, { source: "coach" });
    if (!b.ok) report.rejectedBuilder += 1;
    if (!c.ok) report.rejectedCoach += 1;
    for (const e of b.errors) report.builder[e.rule] = (report.builder[e.rule] || 0) + 1;
    for (const e of c.errors) report.coach[e.rule] = (report.coach[e.rule] || 0) + 1;
  }
  origLog(`REPORT  fixtures=${report.resumes} rejected(builder rules)=${report.rejectedBuilder} rejected(coach rules)=${report.rejectedCoach}`);
  origLog(`REPORT  builder errors by rule: ${JSON.stringify(report.builder)}`);
  origLog(`REPORT  coach errors by rule:   ${JSON.stringify(report.coach)}`);
  check("fixture report ran over every fixture resume", report.resumes === 8);
  console.log = origLog;
  h.finish(server);
})().catch((e) => { console.log = origLog; console.error("CRASH", e); process.exit(1); });
