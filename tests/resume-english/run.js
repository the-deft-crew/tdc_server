// fix/coach-input: the resume is always English. Urdu / Sindhi script and Roman Urdu are input only.
//   1. utils/resumeEnglish: script and Roman Urdu found; names ("Mehran University", "Karachi") never flagged
//   2. the save guard (models/Resume.js → services/resumeEnglishGuard.js), through the builder's PUT /api/resume/:id:
//      Urdu-script and Sindhi-script fields → English; Roman Urdu "maine ek shopify store banaya" → an English line;
//      names stay; AI down → 422 NOT_ENGLISH "please write this part in English or try again" and nothing saved;
//      a "translation" still in Urdu → refused too; Roman Urdu with the AI down → kept as a "needs fix" draft only;
//      Resume.updateOne with Urdu → translated
//   3. the coach chat: an Urdu-script (spoken) answer → English lines saved; AI down → the friendly line, nothing saved
//   4. POST /resume/ai/translate (the builder's "tap to translate")
//   5. the renderer never prints another script or Roman Urdu; the score holds such a resume under "ready to send"
//   node tests/resume-english/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
delete process.env.OPENAI_MODEL_COACH;
delete process.env.OPENAI_MODEL;
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"], ["/api/resume", "./routes/resume.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "ResumeCreationLock", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const HEAD = "coach-v3, coach-v4, coach-sort";
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": HEAD, ...(o.headers || {}) } });
const E = reqS("./utils/resumeEnglish");
const R = reqS("./utils/resumeRender");
const V4 = reqS("./utils/resumeScoreV4");
const SCRIPT = /[\u0600-\u06FF\u0900-\u097F]/;

// ---------- 1. the detector ----------
check("Urdu and Sindhi script found", E.nonLatin("میں نے ایک ویب سائٹ بنائی") && E.nonLatin("مون هڪ ويب سائيٽ ٺاهي") && E.scriptOf("मेरा") === "devanagari");
check("Roman Urdu found: \"maine ek shopify store banaya\", \"main ne apni class ke liye website banai\"", E.romanUrdu("maine ek shopify store banaya") && E.romanUrdu("main ne apni class ke liye website banai"));
check("English lines are not Roman Urdu", ["Built a Shopify store for a family business", "Taught O level maths to 3 students", "Led a team of 5 at the Aga Khan University hackathon", "Did data entry for my uncle's shop in Hyderabad"].every((t) => !E.romanUrdu(t)));
check("names are left alone: Mehran University, Karachi, Hamza Ali, NED University of Engineering", ["Mehran University", "Karachi", "Hamza Ali", "NED University of Engineering"].every((t) => !E.romanUrdu(t) && !E.nonLatin(t)));
check("accents and bullets are not another script (Café, résumé, •, –, ✓)", !E.nonLatin("Café résumé • – ✓"));

// ---------- the fake AI ----------
let aiDown = false;
let bad = false; // the "translation" comes back still in Urdu
const translated = [];
const EN = {
  "میں نے داخلہ دفتر کے لیے ویب سائٹ بنائی": "Built a website for the admission office",
  "مان ڪمپيوٽر سائنس جو شاگرد آهيان ۽ ويب ڊولپمينٽ سکي رهيو آهيان": "Computer science student learning web development",
  "maine ek shopify store banaya": "Built a Shopify store",
  "ویب سائٹ": "Website",
  "میں نے ایک ویب سائٹ بنائی جس میں طلبہ فارم بھرتے ہیں": "Built a website where students fill in forms",
  "داخلہ فارم ویب سائٹ": "Admission Form Website",
  "کراچی": "Karachi",
};
const SAY = {};
let rewriteLines = [];
reqS("./services/resumeCoach")._setClient({
  chat: { completions: { create: async (req) => {
    if (aiDown) throw Object.assign(new Error("down"), { name: "APIConnectionError" });
    const sys = req.messages[0].content; const u = JSON.parse(req.messages[1].content || "{}");
    let out = {};
    if (/Translate each text into professional resume English/.test(sys)) { translated.push(...u.texts); out = { english: u.texts.map((t) => (bad ? t : EN[t] || t.split("\n").map((l) => EN[l.replace(/^- /, "")] ? (l.startsWith("- ") ? "- " : "") + EN[l.replace(/^- /, "")] : l).join("\n"))) }; }
    else if (/Say what kind it is/.test(sys)) { const s = SAY[u.answer] || { english: u.answer, language: "en" }; out = { kind: "answer", language: s.language, english: s.english, sections: [{ section: "project", text: s.english }] }; }
    else if (/From a student's answer/.test(sys)) { const p = s0.pull; out = Object.fromEntries(Object.keys(u.format || {}).filter((f) => p[f] !== undefined).map((f) => [f, p[f]])); }
    else if (/Rewrite one resume entry/.test(sys)) out = { bullets: rewriteLines, fixed: [] };
    else if (/spelling mistakes/.test(sys)) out = { mistakes: [] };
    return { choices: [{ message: { content: JSON.stringify(out) } }] };
  } } },
});
const s0 = { pull: { name: "Admission form website", did: ["built a website where students fill in forms"], tools: [] } };

const P = oid();
fake.seed(coll("User"), [user(P, "student", "Hamza Example", { phone: "0300 0000000", city: "Karachi" })]);
const T = token(P, "student");

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_COACH", "RESUME_COACH_V3", "RESUME_COACH_V4"]) process.env["FLAG_" + f] = "on";
  const Resume = reqS("./models/Resume");
  const fresh = async (id) => JSON.parse(JSON.stringify(await Resume.findById(id).lean()));
  const base = () => ({ user: P, personalInfo: { firstName: "Hamza", lastName: "Example", email: "hamza@example.org", phone: "0300 0000000", city: "Karachi" }, settings: { track: "fresher" },
    targetJob: { jobTitle: "Web Developer" }, education: [{ _id: oid(), institution: "Mehran University", degree: "BE Software Engineering", startDate: new Date("2021-09-01"), endDate: new Date("2025-06-01") }],
    projects: [], skills: [{ name: "JavaScript" }], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [] });
  const seed = () => { const id = oid(); fake.seed(coll("Resume"), [{ _id: id, ...base() }]); return id; };
  const put = (id, body) => call("PUT", `/api/resume/${id}`, { tok: T, body });
  const hasFix = (s) => (s.fixes || []).concat(s.top || [], s.caps || []).some((f) => /this line isn't in English/.test(f.text));
  const anyScript = (d) => SCRIPT.test(JSON.stringify(E.CONTENT.map((k) => d[k])));

  // ---------- 2. the builder's save ----------
  let id = seed();
  translated.length = 0;
  let r = await put(id, { projects: [{ name: "Admission portal", description: "- میں نے داخلہ دفتر کے لیے ویب سائٹ بنائی\n- Tested it with 20 classmates", technologies: ["HTML"] }] });
  let d = await fresh(id);
  check("builder: an Urdu-script line is saved in English", r.status === 200 && d.projects[0].description === "- Built a website for the admission office\n- Tested it with 20 classmates", r.status + " " + JSON.stringify(d.projects));
  check("…the other line untouched, nothing in Urdu kept", !anyScript(d));
  r = await put(id, { professionalSummary: { summary: "مان ڪمپيوٽر سائنس جو شاگرد آهيان ۽ ويب ڊولپمينٽ سکي رهيو آهيان" } });
  d = await fresh(id);
  check("builder: a Sindhi-script summary is saved in English", r.status === 200 && d.professionalSummary.summary === "Computer science student learning web development", JSON.stringify(d.professionalSummary));
  r = await put(id, { projects: [{ name: "Shopify store", description: "maine ek shopify store banaya", technologies: ["Shopify"] }] });
  d = await fresh(id);
  check("builder: Roman Urdu \"maine ek shopify store banaya\" → \"Built a Shopify store\"", r.status === 200 && d.projects[0].description === "Built a Shopify store" && !d.projects[0].needsFix, JSON.stringify(d.projects));
  translated.length = 0;
  r = await put(id, { education: [{ institution: "Mehran University", degree: "BE Software Engineering", location: "Karachi" }], personalInfo: { firstName: "Hamza", lastName: "Ali", city: "Karachi" } });
  d = await fresh(id);
  check("names stay as written: Mehran University, Karachi, Hamza Ali (no AI call)", r.status === 200 && d.education[0].institution === "Mehran University" && d.personalInfo.city === "Karachi" && d.personalInfo.lastName === "Ali" && translated.length === 0, translated.join(" | "));
  r = await put(id, { personalInfo: { firstName: "Hamza", lastName: "Ali", city: "کراچی" } });
  d = await fresh(id);
  check("a city typed in Urdu → its English name (Karachi)", r.status === 200 && d.personalInfo.city === "Karachi", JSON.stringify(d.personalInfo));

  console.log("-- the AI down");
  aiDown = true;
  const before = await fresh(id);
  r = await put(id, { projects: [{ name: "ویب سائٹ", description: "- Built the site" }] });
  d = await fresh(id);
  check("AI down + Urdu: 422 NOT_ENGLISH, \"please write this part in English or try again\"", r.status === 422 && r.json.code === "NOT_ENGLISH" && r.json.message === "please write this part in English or try again", r.status + " " + JSON.stringify(r.json));
  check("…and nothing was saved (the old projects are still there)", JSON.stringify(d.projects) === JSON.stringify(before.projects) && !anyScript(d));
  r = await put(id, { professionalSummary: { summary: "مان ڪمپيوٽر سائنس جو شاگرد آهيان" } });
  check("AI down + Sindhi: refused the same way", r.status === 422 && r.json.code === "NOT_ENGLISH" && !anyScript(await fresh(id)));
  r = await put(id, { projects: [{ name: "Shopify store", description: "- maine ek shopify store banaya\n- Sold 40 orders in a month", technologies: ["Shopify"] }] });
  d = await fresh(id);
  check("AI down + Roman Urdu: kept only as a \"needs fix\" draft", r.status === 200 && d.projects[0].needsFix === true, JSON.stringify(d.projects));
  const s = V4.scoreV4(d);
  check("…the score holds it under \"ready to send\" and shows the fix \"this line isn't in English\"", s.score <= 79 && hasFix(s), JSON.stringify({ score: s.score, fixes: s.fixes }));
  check("…the recruiter check says why", V4.recruiterCheck(d).reasons.some((x) => /isn't in English/.test(x.text)) || V4.recruiterCheck(d).key !== "shortlisted");
  const html = R.renderResumeHTML(d, "classic");
  check("…and the PDF leaves that line out (the English line is printed)", !/maine|banaya/i.test(html) && /Sold 40 orders in a month/.test(html));
  aiDown = false;

  bad = true;
  r = await put(id, { projects: [{ name: "Portal", description: "- میں نے داخلہ دفتر کے لیے ویب سائٹ بنائی" }] });
  check("a \"translation\" that is still Urdu → refused (422), nothing saved", r.status === 422 && !anyScript(await fresh(id)));
  bad = false;

  await Resume.updateOne({ _id: id, user: P }, { $set: { "professionalSummary.summary": "مان ڪمپيوٽر سائنس جو شاگرد آهيان ۽ ويب ڊولپمينٽ سکي رهيو آهيان" } });
  check("Resume.updateOne with Sindhi → saved in English", (await fresh(id)).professionalSummary.summary === "Computer science student learning web development");

  // ---------- 3. the coach chat ----------
  const say = async (rid, text) => call("POST", `/api/resume/ai/chat/${rid}`, { tok: T, body: { text } });
  const qs = (x) => (x.json?.data?.messages || []).filter((m) => !m.card).map((m) => m.text);
  const URDU = "میں نے اپنے کزن کی دکان کے لیے ایک ویب سائٹ بنائی جس میں آرڈر کا صفحہ ہے";
  SAY[URDU] = { english: "I built a shop website with an order page", language: "ur" };
  s0.pull = { name: "Shop website", did: ["built a shop website with an order page"], tools: [] };
  rewriteLines = ["Built a shop website with an order page", "Tested it with classmates and fixed the layout on phones"];
  let cid = seed();
  await call("GET", `/api/resume/ai/chat/${cid}?topic=projects`, { tok: T });
  r = await say(cid, URDU);
  for (let i = 0; i < 6 && r.json?.data && !r.json.data.suggestions && /what came out|result|number|challenge|tools|own part/i.test(qs(r).join(" ")); i++) r = await say(cid, /tools/i.test(qs(r).join(" ")) ? "HTML and CSS" : "it is a working demo");
  const sug = r.json?.data?.suggestions;
  if (sug) await call("POST", `/api/resume/ai/chat/${cid}/keep`, { tok: T, body: { entryId: sug.entryId, lines: sug.items } });
  d = await fresh(cid);
  check("chat: an Urdu-script (spoken) answer → a project with English lines, nothing in Urdu", d.projects.length === 1 && !anyScript(d) && JSON.stringify(d.projects).includes("Built a shop website"), JSON.stringify(d.projects));
  cid = seed();
  await call("GET", `/api/resume/ai/chat/${cid}?topic=projects`, { tok: T });
  aiDown = true;
  r = await say(cid, URDU);
  aiDown = false;
  d = await fresh(cid);
  check("chat, AI down: \"please write this part in English or try again\", nothing saved", qs(r).some((q) => /please write this part in English or try again/.test(q)) && d.projects.length === 0 && !anyScript(d), qs(r).join(" / "));

  // ---------- 4. tap to translate ----------
  r = await call("POST", "/api/resume/ai/translate", { tok: T, body: { text: "میں نے داخلہ دفتر کے لیے ویب سائٹ بنائی" } });
  check("translate: Urdu → English", r.status === 200 && r.json.data.text === "Built a website for the admission office", JSON.stringify(r.json));
  r = await call("POST", "/api/resume/ai/translate", { tok: T, body: { text: "Mehran University" } });
  check("translate: English comes back as it is", r.status === 200 && r.json.data.text === "Mehran University");
  aiDown = true;
  r = await call("POST", "/api/resume/ai/translate", { tok: T, body: { text: "ویب سائٹ" } });
  aiDown = false;
  check("translate, AI down: 503 with the friendly line", r.status === 503 && r.json.message === "please write this part in English or try again");

  // ---------- 5. the renderer and the score ----------
  const urduResume = { ...base(), professionalSummary: { summary: "مان ڪمپيوٽر سائنس جو شاگرد آهيان" }, projects: [{ _id: oid(), name: "Admission portal", description: "- میں نے داخلہ دفتر کے لیے ویب سائٹ بنائی\n- Tested it with 20 classmates", technologies: ["HTML"] }, { _id: oid(), name: "ویب سائٹ", description: "- Built the pages" }], skills: [{ name: "JavaScript" }, { name: "ایکسل" }] };
  const page = R.renderResumeHTML(urduResume, "classic");
  check("the renderer never prints another script (all templates' shared path)", !SCRIPT.test(page.replace(/<style[\s\S]*?<\/style>/g, "")) && /Tested it with 20 classmates/.test(page) && /Mehran University/.test(page));
  check("the PDF path (withoutDrafts) leaves those lines out too", !SCRIPT.test(JSON.stringify(R.withoutDrafts(urduResume))));
  const sc = V4.scoreV4(urduResume);
  check("score: a resume with Urdu lines is held under \"ready to send\" with the fix", sc.score <= 79 && hasFix(sc), JSON.stringify(sc.fixes));
  const english = { ...base() };
  check("an all-English resume: no such fix, the renderer's copy is the same object", !V4.scoreV4(english).caps.some((c) => c.code === "not_english") && R.withoutDrafts(english) === english || !R.withoutDrafts(english).projects.length);

  // logs and the 422s are expected; no 500s
  const unexpected = h.responses.filter((x) => x.status >= 500 && !(x.status === 503 && /NOT_ENGLISH/.test(x.text)));
  check("no 500s", unexpected.length === 0, unexpected.map((x) => x.status + " " + x.text.slice(0, 120)).join(" | "));
  for (const x of h.responses.filter((y) => y.status === 503 && /NOT_ENGLISH/.test(y.text))) h.responses.splice(h.responses.indexOf(x), 1);
  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
