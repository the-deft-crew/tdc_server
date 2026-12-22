// tests/resume-score-v4/run.js — coach v4 (owner, 22 Dec): one honest score out of 100 and a recruiter check that agrees
// with it (utils/resumeScoreV4.js, shared with the app byte for byte). No AI, no network.
//   - the app's copy is identical (TDC_APP_DIR, else ../Testting)
//   - the owner's case (personal details + 1 job + 1 project, about a quarter of a page): 35 or less, "likely rejected"
//     or "maybe", never shortlisted, on both tracks
//   - an empty resume is near 0; a strong fresher and a strong experienced resume are 85+ "ready to send"; a weak
//     fresher is under 40
//   - the caps: under 30% of a page ≤ 35; 30–60% a sliding cap; past one page ≤ 84; an empty section ≤ 84
//   - labels 0–39 / 40–69 / 70–84 / 85+; never "ready to send" with an empty section
//   - the page is never 0 because the preview wasn't opened (the line estimate); a measured page is used when given
//   - the recruiter check agrees with the score on every variant; 3 reasons, each with a fix
//   - the breakdown: 8 parts with points, one "fix this next" each where points are missing, the top 3 first
//   node tests/resume-score-v4/run.js [serverDir]
const fs = require("fs");
const path = require("path");

const SERVER = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));
const V4 = require(path.join(SERVER, "utils", "resumeScoreV4.js"));
const F = require("./fixtures");
let pass = 0; let fails = 0;
const check = (name, ok, detail) => { if (ok) pass += 1; else fails += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail !== undefined ? `  (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`); };
const { scoreV4, recruiterCheck, labelOf, pageEstimateV4 } = V4;
const partOf = (s, k) => s.parts.find((p) => p.key === k);

console.log("-- the app's copy is identical");
const appDir = path.resolve(process.env.TDC_APP_DIR || path.join(SERVER, "..", "Testting"));
const appFile = path.join(appDir, "app", "src", "utils", "resumeScoreV4.js");
check("app/src/utils/resumeScoreV4.js exists", fs.existsSync(appFile), appFile);
check("…and is byte for byte the server's", fs.existsSync(appFile) && fs.readFileSync(appFile).equals(fs.readFileSync(path.join(SERVER, "utils", "resumeScoreV4.js"))));

console.log("-- the owner's quarter-page case (fixed test)");
for (const track of ["fresher", "experienced"]) {
  const r = F.quarter(track);
  const s = scoreV4(r);
  const c = recruiterCheck(r, null, s);
  check(`${track}: about a quarter of a page (estimate ${s.page.fill})`, s.page.fill > 0.15 && s.page.fill < 0.3, s.page);
  check(`${track}: score 35 or less (got ${s.score})`, s.score <= 35, s.parts.map((p) => `${p.key}:${p.got}`).join(" "));
  check(`${track}: "needs work"`, s.label === "needs work", s.label);
  check(`${track}: recruiter check "likely rejected" or "maybe", never shortlisted (got ${c.verdictKey})`, ["rejected", "maybe"].includes(c.verdictKey));
  check(`${track}: the verdict names the role`, /for marketing intern$/i.test(c.verdict), c.verdict);
  check(`${track}: the page is the first or a top reason`, c.reasons.some((x) => /page/.test(x.text) || /page/.test(x.fix)), c.reasons);
}
// the same content with a measured page: still capped
{
  const r = F.quarter("experienced");
  check("measured 25% of a page: still 35 or less", scoreV4(r, { page: { fill: 0.25, pages: 1 } }).score <= 35);
}

console.log("-- four sample resumes");
const samples = { empty: F.empty(), quarter: F.quarter("fresher"), strongFresher: F.strongFresher(), strongExperienced: F.strongExperienced(), weakFresher: F.weakFresher() };
const S = {};
for (const [k, r] of Object.entries(samples)) { S[k] = scoreV4(r); console.log(`      ${k}: ${S[k].score} (${S[k].label}), page ${Math.round(S[k].page.fill * 100)}%, check: ${recruiterCheck(r, null, S[k]).verdict}`); }
check("empty: 5 or less, needs work, likely rejected", S.empty.score <= 5 && S.empty.labelKey === "needs_work" && recruiterCheck({}).verdictKey === "rejected", S.empty.score);
check("empty: no free points (contact, summary, ATS all 0)", ["contact", "summary", "ats", "skills", "education"].every((k) => partOf(S.empty, k).got === 0));
check(`strong fresher: 85+ ready to send (got ${S.strongFresher.score})`, S.strongFresher.score >= 85 && S.strongFresher.labelKey === "ready");
check("strong fresher: likely shortlisted", recruiterCheck(samples.strongFresher).verdictKey === "shortlisted");
check(`strong experienced: 85+ ready to send (got ${S.strongExperienced.score})`, S.strongExperienced.score >= 85 && S.strongExperienced.labelKey === "ready");
check("strong experienced: likely shortlisted", recruiterCheck(samples.strongExperienced).verdictKey === "shortlisted");
check(`weak fresher: under 40 (got ${S.weakFresher.score})`, S.weakFresher.score < 40);
check("weak fresher: likely rejected", recruiterCheck(samples.weakFresher).verdictKey === "rejected");

console.log("-- freshers: the experience points move to projects and activities");
{
  const f = S.strongFresher; const e = S.strongExperienced;
  check("fresher: projects 26, activities & internships 11", partOf(f, "projects").points === 26 && partOf(f, "experience").points === 11 && partOf(f, "experience").label === "activities & internships");
  check("experienced: experience 22, projects 15", partOf(e, "experience").points === 22 && partOf(e, "projects").points === 15);
  check("both total 100", [f, e].every((s) => s.parts.reduce((a, p) => a + p.points, 0) === 100));
  const noActs = F.strongFresher(); noActs.activities = []; noActs.volunteering = [];
  check("a fresher with no job at all is not marked empty for experience", !scoreV4(noActs).empty.includes("experience"));
  const oneProject = F.strongFresher(); oneProject.projects = oneProject.projects.slice(0, 1);
  check("a fresher with one project scores less than with three", scoreV4(oneProject).score < S.strongFresher.score);
}

console.log("-- caps");
{
  const r = F.strongFresher();
  const at = (fill, pages = 1) => scoreV4(r, { page: { fill, pages } }).score;
  check("measured 25%: at most 35", at(0.25) <= 35, at(0.25));
  check("measured 45%: at most 52 (sliding 35 → 69)", at(0.45) <= 52 && at(0.45) > 35, at(0.45));
  check("measured 59%: at most 69", at(0.59) <= 69, at(0.59));
  check("measured 75%: no cap", at(0.75) >= 85, at(0.75));
  check("two pages: at most 84, not ready", at(1.3, 2) <= 84 && labelOf(at(1.3, 2)).key !== "ready", at(1.3, 2));
  const capped = scoreV4(r, { page: { fill: 0.25, pages: 1 } });
  check("a cap that holds the score down is the first of the top 3", capped.top[0] && /page/.test(capped.top[0].text), capped.top);
  const noSkills = F.strongFresher(); noSkills.skills = [];
  const ns = scoreV4(noSkills);
  check("an empty skills section: at most 84 and never ready to send", ns.score <= 84 && ns.labelKey !== "ready", ns.score);
  check("…and the recruiter check is not shortlisted", recruiterCheck(noSkills, null, ns).verdictKey !== "shortlisted");
  const emptyEntry = F.strongExperienced(); emptyEntry.projects.push({ _id: "e1", name: "Side project", bullets: [] });
  const ee = scoreV4(emptyEntry);
  check("an empty entry: at most 84, and the fix names it", ee.score <= 84 && ee.top.some((t) => /Side project/.test(t.text)), ee.top);
}

console.log("-- labels");
check("0–39 needs work", labelOf(0).text === "needs work" && labelOf(39).text === "needs work");
check("40–69 getting there", labelOf(40).text === "getting there" && labelOf(69).text === "getting there");
check("70–84 strong", labelOf(70).text === "strong" && labelOf(84).text === "strong");
check("85+ ready to send", labelOf(85).text === "ready to send" && labelOf(100).text === "ready to send");

console.log("-- the page");
{
  const q = scoreV4(F.quarter("fresher"));
  check("no measurement: the line estimate, never 0", !q.page.measured && partOf(q, "page").got > 0, partOf(q, "page"));
  const est = pageEstimateV4(F.strongFresher());
  check("the estimate counts project bullets", est.lines > pageEstimateV4({ ...F.strongFresher(), projects: [] }).lines + 10, est);
  const m = scoreV4(F.quarter("fresher"), { page: { fill: 0.8, pages: 1 } });
  check("a measured page is used when given", m.page.measured && m.page.fill === 0.8);
  check("the page fill text: \"fills N% of a page; aim for 70%+\"", /fills \d+% of a page: aim for 70%\+/.test(partOf(q, "page").next.text), partOf(q, "page").next.text);
}

console.log("-- the breakdown");
{
  const s = S.quarter;
  check("8 parts, each with points and got", s.parts.length === 8 && s.parts.every((p) => typeof p.points === "number" && typeof p.got === "number" && p.got <= p.points));
  check("every part short of its points has one \"fix this next\" with a step", s.parts.filter((p) => !p.ok).every((p) => p.next && p.next.text && p.next.stepKey));
  check("the top 3 improvements", s.top.length === 3 && s.top.every((t) => t.text && t.stepKey));
  check("ATS basics: \"I\" lines lose points", partOf(scoreV4(F.weakFresher()), "ats").got < 10 && /"I"/.test(scoreV4({ ...F.strongFresher(), projects: [{ _id: "x", name: "P", bullets: ["I designed posts in Canva for the society page"] }] }).parts.find((p) => p.key === "ats").next.text));
  const ph = F.strongExperienced(); ph.workExperience[0].achievements[0] = "Served [X] customers a day at the counter of the cafe";
  check("ATS basics: an unfilled [X] placeholder loses a point and says so", partOf(scoreV4(ph), "ats").got === 9 && /\[X\]/.test(partOf(scoreV4(ph), "ats").next.text));
  const bad = F.strongExperienced(); bad.workExperience[1].startDate = "2023-06-01"; bad.workExperience[1].endDate = "2022-06-01";
  check("ATS basics: an end before its start fails the dates check", partOf(scoreV4(bad), "ats").got <= 7);
}

console.log("-- the recruiter check agrees with the score (every variant)");
{
  const variants = [];
  const strip = (r, k) => { const x = JSON.parse(JSON.stringify(r)); delete x[k]; return x; };
  for (const base of [F.strongFresher(), F.strongExperienced(), F.weakFresher(), F.quarter("fresher"), F.quarter("experienced")]) {
    variants.push(base);
    for (const k of ["professionalSummary", "skills", "education", "projects", "workExperience", "activities", "targetJob"]) variants.push(strip(base, k));
    for (const fill of [0.2, 0.4, 0.65, 0.9, 1.4]) variants.push([base, { page: { fill, pages: fill > 1 ? 2 : 1 } }]);
  }
  let bad = [];
  for (const v of variants) {
    const [r, o] = Array.isArray(v) ? v : [v, null];
    const s = scoreV4(r, o); const c = recruiterCheck(r, o, s);
    if (s.score < 40 && c.verdictKey !== "rejected") bad.push(`${s.score} ${c.verdictKey}`);
    if (s.score >= 40 && c.verdictKey === "rejected") bad.push(`${s.score} ${c.verdictKey}`);
    if (s.score < 70 && c.verdictKey === "shortlisted") bad.push(`${s.score} ${c.verdictKey}`);
    if (c.verdictKey === "shortlisted" && s.empty.length) bad.push(`shortlisted with empty ${s.empty}`);
    if (c.reasons.length !== 3 || c.reasons.some((x) => !x.text || !x.fix)) bad.push(`reasons ${c.reasons.length}`);
    if (/\d+%? (chance|probability)/i.test(JSON.stringify(c))) bad.push("a made-up number");
  }
  check(`${variants.length} variants: rejected under 40, never rejected from 40, never shortlisted under 70 or with an empty section, 3 reasons with fixes`, !bad.length, bad.slice(0, 5));
  check("62% of a page and 70+: shortlisted is allowed", (() => { const r = F.strongFresher(); const o = { page: { fill: 0.62, pages: 1 } }; const s = scoreV4(r, o); const c = recruiterCheck(r, o, s); return s.score >= 70 && c.verdictKey === "shortlisted"; })());
  check("the check reuses a given report (same score)", recruiterCheck(samples.strongFresher, null, S.strongFresher).score === S.strongFresher.score);
}

console.log(`\n${pass} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
