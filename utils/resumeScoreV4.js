// utils/resumeScoreV4.js — resume coach v4: one honest score out of 100, and a recruiter check that agrees with it.
// Shared by the server and the app byte for byte (server: utils/resumeScoreV4.js, app: app/src/utils/resumeScoreV4.js;
// tests check they are identical). No AI here: the same resume always gets the same score, on the phone and the server.
//
//   scoreV4(resume, { page }?) → { version: 4, score, label, labelKey, track, parts, caps, top, page, empty, role }
//     page: { fill, pages } measured on the real render (optional). Without it the line estimate is used, so the page
//           part is never 0 just because the preview wasn't opened.
//     parts (100): contact 8 · summary 10 · experience 22 · projects 15 · education 12 · skills 10 · page 13 · ats 10
//       fresher (settings.track "fresher"): the 22 experience points move to projects (26) and "activities &
//       internships" (11: societies, volunteering, internships, part-time jobs), so a strong fresher can reach 85+.
//       each part: { key, label, points, got, ok, next: { text, stepKey } | null, why }
//     caps: the page — under 30% of a page at most 35; 30–60% a sliding cap from 35 to 69; more than one page at most
//           84; an empty core section or an empty entry at most 84 (never "ready to send" with something empty)
//     top: the 3 improvements worth the most points (a cap that holds the score down comes first)
//     labels: 0–39 needs work · 40–69 getting there · 70–84 strong · 85+ ready to send
//   recruiterCheck(resume, { page }?, report?) → { verdict, verdictKey, role, reasons: [{ text, fix, stepKey }] (3) }
//     verdictKey: "rejected" under 40 · "maybe" 40–69 · "shortlisted" 70+ with nothing empty and at least 60% of a page
//     (otherwise "maybe", and the reasons say why). Built from the score's own parts, so the two can't disagree.
//     misplaced: certificates / awards that read like a project or a job (utils/sectionCheck): they don't count (not on
//           the page estimate) and "move … to projects" is the first fix
//   pageEstimateV4(resume) → { lines, fill, pages }  about 58 text lines on an A4 page, 95 characters a line
//   LABELS, PART_KEYS, labelOf(score)
'use strict';
const { linesOf, strongLine, resultIn, fullName, trackOf } = require('./resumeRules');
const { kitFor } = require('./roleKits');
const { nonsenseMetric } = require('./plausibility');
const { misplacedOf } = require('./sectionCheck');
const { duplicatesOf, lowercaseName } = require('./entryMatch');
const { notEnglish, sectionLabel, NOT_ENGLISH_TEXT } = require('./resumeEnglish'); // fix/coach-input: the resume is English

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const list = (v) => (Array.isArray(v) ? v : []);
const round = (n) => Math.round(n * 10) / 10;
const clamp01 = (n) => Math.max(0, Math.min(1, n));
const FIRST_PERSON = /(^|[^a-z])(i|me|my|mine)([^a-z]|$)/i;
const PLACEHOLDER = /\[[^\]\n]{0,24}\]/;
const DIGIT = /\d/;

const LABELS = [
  { key: 'needs_work', text: 'needs work', min: 0 },
  { key: 'getting_there', text: 'getting there', min: 40 },
  { key: 'strong', text: 'strong', min: 70 },
  { key: 'ready', text: 'ready to send', min: 85 },
];
function labelOf(score) {
  let out = LABELS[0];
  LABELS.forEach((l) => { if (score >= l.min) out = l; });
  return out;
}
const PART_KEYS = ['contact', 'summary', 'experience', 'projects', 'education', 'skills', 'page', 'ats'];

function targetRoleOf(r) {
  return str((r.targetJob && r.targetJob.jobTitle) || (list(r.targetJobs)[0] || {}).jobTitle || (r.personalInfo || {}).title);
}

// ---------- the page ----------
const LINES_PER_PAGE = 58;
const CHARS_PER_LINE = 95;
const textLines = (t) => (str(t) ? Math.ceil(str(t).length / CHARS_PER_LINE) : 0);
function pageEstimateV4(resume) {
  const r = resume || {};
  let n = 4; // name, title, contact line, gap
  const section = (items, per) => { const xs = list(items).filter(Boolean); if (!xs.length) return; n += 2; xs.forEach((x) => { n += per(x); }); };
  const sumLines = (xs) => xs.reduce((a, l) => a + textLines(l), 0);
  if (str(r.professionalSummary && r.professionalSummary.summary)) n += 2 + textLines(r.professionalSummary.summary);
  section(r.workExperience, (w) => 1 + sumLines(linesOf(w, 'achievements')));
  section(r.education, (e) => 1 + (str(e.degree) || str(e.fieldOfStudy) || str(e.grade) ? 1 : 0) + sumLines(linesOf(e, 'achievements')));
  if (list(r.coursework).length) n += textLines(list(r.coursework).join(', '));
  section(r.projects, (p) => 1 + (list(p.technologies).length ? 1 : 0) + sumLines(linesOf(p, 'bullets')));
  section(r.activities, (a) => 1 + sumLines(linesOf(a, 'bullets')));
  section(r.volunteering, (a) => 1 + sumLines(linesOf(a, 'bullets')));
  const wrong = {};
  misplacedOf(r).forEach((m) => { wrong[m.field + ':' + (m.entryId || m.title)] = true; });
  const counted = (field, key) => (x) => x && !wrong[field + ':' + (x._id ? String(x._id) : str(x[key]))];
  section(list(r.awards).filter(counted('awards', 'title')), (a) => 1 + textLines(a && a.note));
  section(list(r.certifications).filter(counted('certifications', 'name')), () => 1);
  const sk = list(r.skills).map((s) => str(typeof s === 'string' ? s : s && s.name)).filter(Boolean);
  if (sk.length) n += 2 + textLines(sk.join(', '));
  const lg = list(r.languages).filter((l) => str(l && l.name));
  if (lg.length) n += 2 + textLines(lg.map((l) => l.name).join(', '));
  const ach = list(r.achievements).filter((a) => str(a));
  if (ach.length) n += 2 + ach.reduce((a, b) => a + textLines(b), 0);
  const fill = n / LINES_PER_PAGE;
  return { lines: n, fill: Math.round(fill * 1000) / 1000, pages: Math.max(1, Math.ceil(fill - 0.0001)) };
}
function pageOf(resume, o) {
  const p = o && o.page;
  if (p && typeof p.fill === 'number' && isFinite(p.fill) && p.fill >= 0) {
    return { fill: p.fill, pages: Math.max(1, Math.round(p.pages || Math.ceil(p.fill - 0.0001) || 1)), measured: true };
  }
  const e = pageEstimateV4(resume);
  return { fill: e.fill, pages: e.pages, measured: false };
}

// ---------- lines ----------
function lineQuality(l) {
  const words = str(l).split(/\s+/).filter(Boolean).length;
  const verb = strongLine(l) ? 1 : 0;
  const result = !PLACEHOLDER.test(l) && !nonsenseMetric(l) && (resultIn(l) || DIGIT.test(l)) ? 1 : 0;
  const length = words >= 6 && words <= 35 ? 1 : 0;
  return 0.4 * verb + 0.35 * result + 0.25 * length;
}
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function entriesOf(items, key, titleOf) {
  return list(items).filter(Boolean).map((x) => ({ id: x._id ? String(x._id) : null, title: titleOf(x), lines: linesOf(x, key), entry: x }))
    .filter((e) => e.title || e.lines.length);
}
const hasDate = (x) => !!(x && (x.startDate || x.endDate || x.current));
const badOrder = (x) => {
  if (!x || !x.startDate || !x.endDate || x.current) return false;
  const a = new Date(x.startDate).getTime();
  const b = new Date(x.endDate).getTime();
  return isFinite(a) && isFinite(b) && b < a;
};

// an entry group's points: how many (count), how much they say (depth) and how well (quality)
function groupPoints(es, points, wantEntries, wantLines) {
  const filled = es.filter((e) => e.lines.length);
  const lines = filled.reduce((a, e) => a + e.lines.length, 0);
  const q = avg(filled.flatMap((e) => e.lines.map(lineQuality)));
  const count = points * 0.3 * clamp01(filled.length / wantEntries);
  const depth = points * 0.2 * clamp01(lines / wantLines);
  const quality = points * 0.5 * q * clamp01(lines / wantLines);
  return { got: count + depth + quality, filled: filled.length, lines, q };
}

// coach polish: the second of two same entries ("Legalsahulat" twice) doesn't count: it adds no points and no page
function withoutDuplicates(r, dups) {
  if (!dups.length) return r;
  const drop = {};
  dups.forEach((d) => { if (d.ids[1]) drop[d.field + ':' + d.ids[1]] = true; });
  const out = Object.assign({}, r);
  Object.keys(out).forEach((f) => { if (Array.isArray(out[f])) out[f] = out[f].filter((x) => !(x && x._id && drop[f + ':' + String(x._id)])); });
  return out;
}
const STEP_OF_FIELD = { projects: 'projects', workExperience: 'experience', activities: 'activities', volunteering: 'volunteering', certifications: 'certifications', awards: 'awards', education: 'education' };
const WORD = (s) => str(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);

function scoreV4(resume, opts) {
  const r0 = resume || {};
  const dups = duplicatesOf(r0);
  const r = withoutDuplicates(r0, dups);
  const o = opts || {};
  const pi = r.personalInfo || {};
  const fresher = trackOf(r) === 'fresher';
  const role = targetRoleOf(r);
  const kit = kitFor(role);
  const W = fresher
    ? { contact: 8, summary: 10, experience: 11, projects: 26, education: 12, skills: 10, page: 13, ats: 10 }
    : { contact: 8, summary: 10, experience: 22, projects: 15, education: 12, skills: 10, page: 13, ats: 10 };
  const parts = {};
  // a part is "ok" at 85% of its points; ATS basics only when every check passes (each one is a real screening problem)
  const part = (key, label, got, next, why) => {
    const ok = key === 'ats' ? got >= W[key] : got >= W[key] * 0.85;
    parts[key] = { key, label, points: W[key], got: round(Math.max(0, Math.min(W[key], got))), ok, next: ok ? null : next, why };
  };
  const empty = [];

  // ---- contact: 8
  const hasLink = !!(str(pi.linkedin) || str(pi.github) || str(pi.portfolio) || str(pi.website));
  const c = { name: !!fullName(r), email: !!str(pi.email), phone: !!str(pi.phone), city: !!(str(pi.city) || str(pi.location)) };
  const cMiss = Object.keys(c).filter((k) => !c[k]);
  if (!c.name && !c.email && !c.phone) empty.push('contact');
  part('contact', 'contact details', 2 * c.name + 2 * c.email + 2 * c.phone + 1 * c.city + 1 * hasLink,
    cMiss.length ? { text: 'add your ' + cMiss.map((k) => (k === 'name' ? 'full name' : k)).join(', '), stepKey: 'personal' } : { text: 'add your LinkedIn or portfolio link', stepKey: 'personal' },
    'a recruiter has to be able to reach you in one tap.');

  // ---- summary: 10
  const summary = str(r.professionalSummary && r.professionalSummary.summary);
  const roleWords = role.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
  const sLen = summary.length >= 120 && summary.length <= 480;
  const sRole = !!summary && roleWords.some((w) => summary.toLowerCase().indexOf(w) >= 0);
  const sFirst = FIRST_PERSON.test(summary);
  if (!summary) empty.push('summary');
  part('summary', 'summary', (summary ? 3 : 0) + (sLen ? 3 : summary.length >= 60 ? 1.5 : 0) + (sRole ? 2 : 0) + (summary && !sFirst ? 2 : 0),
    !summary ? { text: 'write a 2–3 line summary aimed at ' + (role || 'the job you want'), stepKey: 'summary' }
      : !sLen ? { text: summary.length < 120 ? 'make your summary 2–3 lines' : 'cut your summary to 2–3 lines', stepKey: 'summary' }
        : !sRole ? { text: role ? 'name the role you want ("' + role + '") in your summary' : 'pick a target role, then aim your summary at it', stepKey: role ? 'summary' : 'role' }
          : { text: 'write the summary without "I" or "my"', stepKey: 'summary' },
    'it is the first thing a recruiter reads.');

  // ---- experience / projects / activities
  const jobs = entriesOf(r.workExperience, 'achievements', (w) => [str(w.position), str(w.company)].filter(Boolean).join(' at '));
  const projects = entriesOf(r.projects, 'bullets', (p) => str(p.name));
  const acts = entriesOf(r.activities, 'bullets', (a) => [str(a.role), str(a.organisation)].filter(Boolean).join(', '))
    .concat(entriesOf(r.volunteering, 'bullets', (a) => [str(a.role), str(a.organisation)].filter(Boolean).join(', ')));
  const emptyEntries = jobs.concat(projects, acts).filter((e) => !e.lines.length);
  const weakFix = (es, stepKey, noun) => {
    const thin = es.find((e) => e.lines.length && e.lines.length < 2);
    if (thin) return { text: 'add another line to ' + (thin.title || 'your ' + noun) + ': what you did, then a result or number', stepKey };
    const lines = es.flatMap((e) => e.lines);
    if (lines.some((l) => !strongLine(l))) return { text: 'start each ' + noun + ' line with an action verb (built, led, served)', stepKey };
    if (!lines.some((l) => !PLACEHOLDER.test(l) && (resultIn(l) || DIGIT.test(l)))) return { text: 'add a result or a real number to one ' + noun + ' line', stepKey };
    return { text: 'add one more ' + noun + ' with 2–3 lines', stepKey };
  };
  if (fresher) {
    const pg = groupPoints(projects, W.projects, 2, 5);
    if (!pg.filled) empty.push('projects');
    part('projects', 'projects', pg.got,
      !pg.filled ? { text: 'add a project (class, final-year or your own) with 2–3 lines on what you did', stepKey: 'projects' } : weakFix(projects, 'projects', 'project'),
      'for a fresher, projects are the proof of what you can do.');
    const ag = groupPoints(acts.concat(jobs), W.experience, 1, 3);
    part('experience', 'activities & internships', ag.got,
      !ag.filled ? { text: 'add a society role, volunteering, an internship or a part-time job', stepKey: 'activities' } : weakFix(acts.concat(jobs), jobs.length ? 'experience' : 'activities', 'activity'),
      'societies, volunteering and part-time work show you can turn up and deliver.');
  } else {
    const eg = groupPoints(jobs, W.experience, 2, 5);
    if (!eg.filled) empty.push('experience');
    part('experience', 'experience', eg.got,
      !eg.filled ? { text: 'add your latest job or internship with 2–4 lines on what you did', stepKey: 'experience' } : weakFix(jobs, 'experience', 'job'),
      'experienced resumes are read for what you did at work.');
    const pg = groupPoints(projects.concat(acts), W.projects, 1, 3);
    part('projects', 'projects', pg.got,
      !pg.filled ? { text: 'add a project with 2–3 lines on what you built', stepKey: 'projects' } : weakFix(projects.concat(acts), 'projects', 'project'),
      'a project shows what you can do beyond your job title.');
  }

  // ---- education: 12
  const edu = list(r.education).filter((e) => e && (str(e.institution) || str(e.degree)));
  if (!edu.length) empty.push('education');
  const eInst = edu.length && edu.every((e) => str(e.institution));
  const eDeg = edu.length && edu.every((e) => str(e.degree) || str(e.fieldOfStudy));
  const eDates = edu.length && edu.every((e) => e.endDate || e.current || e.startDate);
  const eExtra = edu.some((e) => str(e.grade) || e.gpa || linesOf(e, 'achievements').length) || list(r.coursework).some((x) => str(x));
  part('education', 'education', (edu.length ? 4 : 0) + (eInst ? 1 : 0) + (eDeg ? 3 : 0) + (eDates ? 3 : 0) + (eExtra ? 1 : 0),
    !edu.length ? { text: 'add your university or college and degree', stepKey: 'education' }
      : !eDeg ? { text: 'add the degree or programme', stepKey: 'education' }
        : !eDates ? { text: 'add your graduation year (or expected)', stepKey: 'education' }
          : !eInst ? { text: 'add the institute name', stepKey: 'education' }
            : { text: 'add a relevant course or an achievement', stepKey: 'education' },
    'recruiters check education first for students and new graduates.');

  // ---- skills: 10
  const skills = list(r.skills).map((s) => str(typeof s === 'string' ? s : s && s.name)).filter(Boolean);
  if (!skills.length) empty.push('skills');
  const used = jobs.concat(projects, acts).map((e) => [e.title, e.lines.join(' '), list(e.entry.technologies).join(' ')].join(' ')).join('\n').toLowerCase();
  const backed = skills.filter((s) => s.length > 1 && used.indexOf(s.toLowerCase()) >= 0).length;
  const relevant = kit ? skills.filter((s) => kit.core.some((k) => k.toLowerCase() === s.toLowerCase())).length >= 2 : backed >= 3;
  part('skills', 'skills', 5 * clamp01(skills.length / 6) + 3 * clamp01(backed / 2) + (relevant ? 2 : 0),
    skills.length < 6 ? { text: 'add ' + (6 - skills.length) + ' more skill' + (6 - skills.length === 1 ? '' : 's') + ' (6 or more)', stepKey: 'skills' }
      : backed < 2 ? { text: 'use 2 of your skills in a project or job line, so they are backed', stepKey: fresher ? 'projects' : 'experience' }
        : { text: role ? 'add skills a ' + role + ' needs' : 'pick a target role and add the skills it needs', stepKey: 'skills' },
    'skills are what screening software and recruiters search for.');

  // ---- page: 13
  const page = pageOf(r, o);
  const over = page.pages > 1 || page.fill > 1.0001;
  const pct = Math.round(Math.min(page.fill, 1) * 100);
  part('page', 'page fill', over ? 6 : 13 * clamp01(page.fill / 0.7),
    over ? { text: 'your resume runs onto ' + Math.max(2, page.pages) + ' pages: cut it to one page', stepKey: 'review' }
      : { text: 'your resume fills ' + pct + '% of a page: aim for 70%+ by adding lines to your ' + (fresher ? 'projects and activities' : 'experience'), stepKey: fresher ? 'projects' : 'experience' },
    'a quarter page tells a recruiter there is little to say; one full page is the goal.');

  // ---- ATS basics: 10
  const all = jobs.concat(projects, acts);
  const allLines = all.flatMap((e) => e.lines);
  const dated = list(r.workExperience).concat(list(r.education)).filter((x) => x && (str(x.company) || str(x.position) || str(x.institution) || str(x.degree)));
  const datesOk = dated.every(hasDate) && !dated.some(badOrder);
  const firstPerson = allLines.filter((l) => FIRST_PERSON.test(l)).length + (sFirst ? 1 : 0);
  const placeholders = allLines.filter((l) => PLACEHOLDER.test(l)).length + (PLACEHOLDER.test(summary) ? 1 : 0);
  const noEmpty = !emptyEntries.length && !empty.length;
  part('ats', 'ATS basics', (noEmpty ? 3 : 0) + (datesOk && dated.length ? 3 : 0) + (allLines.length && !firstPerson ? 2 : 0) + (allLines.length && !placeholders ? 1 : 0) + (role ? 1 : 0),
    emptyEntries.length ? { text: (emptyEntries[0].title ? '"' + emptyEntries[0].title + '"' : 'an entry') + ' has nothing in it: add 1–2 lines or remove it', stepKey: emptyEntries[0].entry.bullets ? 'projects' : 'experience' }
      : empty.length ? { text: 'fill the empty ' + empty[0] + ' section', stepKey: empty[0] === 'contact' ? 'personal' : empty[0] }
        : !(datesOk && dated.length) ? { text: 'give every job and education entry dates, with the end after the start', stepKey: dated.some((x) => str(x.company) || str(x.position)) ? 'experience' : 'education' }
          : firstPerson ? { text: 'remove "I" and "my": start lines with the verb', stepKey: fresher ? 'projects' : 'experience' }
            : placeholders ? { text: 'fill in the [X] placeholders with your real numbers, or remove them', stepKey: fresher ? 'projects' : 'experience' }
              : { text: 'pick the job you want', stepKey: 'role' },
    'screening software drops resumes with empty sections, missing dates or "I" statements.');

  // ---- total and caps
  let score = Math.round(PART_KEYS.reduce((a, k) => a + parts[k].got, 0));
  const caps = [];
  const cap = (code, max, text, stepKey) => { if (score > max) { caps.push({ code, max, text, stepKey }); score = max; } else caps.push({ code, max, text, stepKey, holding: false }); };
  if (!over && page.fill < 0.3) cap('page_short', 35, parts.page.next.text, parts.page.next.stepKey);
  else if (!over && page.fill < 0.6) cap('page_short', Math.round(35 + ((page.fill - 0.3) / 0.3) * 34), parts.page.next.text, parts.page.next.stepKey);
  if (over) cap('page_over', 84, parts.page.next.text, 'review');
  if (!noEmpty) cap('empty', 84, parts.ats.next.text, parts.ats.next.stepKey);

  // ---- coach polish: what still makes it look unfinished. Each one is a fix (with what the app needs to do it in one
  // tap) and holds the score under "ready to send" until it's gone.
  const polish = [];
  dups.forEach((d) => polish.push({ code: 'duplicate', max: 74, text: (d.title || 'an entry').slice(0, 40) + ' appears twice → merge', stepKey: STEP_OF_FIELD[d.field] || 'review', merge: { field: d.field, ids: d.ids } }));
  list(r.workExperience).filter((w) => w && (str(w.company) || str(w.position)) && !w.draft && !w.startDate && (w.current || w.endDate)).forEach((w) => {
    polish.push({ code: 'start_date', max: 79, text: 'add start date for ' + (str(w.company) || str(w.position)).slice(0, 40), stepKey: 'experience', entryId: w._id ? String(w._id) : null, field: 'workExperience' });
  });
  const LINE_FIELD = [[jobs, 'workExperience'], [entriesOf(r.projects, 'bullets', (p) => str(p.name)), 'projects'], [entriesOf(r.activities, 'bullets', (a) => str(a.organisation) || str(a.role)), 'activities'], [entriesOf(r.volunteering, 'bullets', (a) => str(a.organisation) || str(a.role)), 'volunteering']];
  // jobs and projects need 2+ lines; a one-line activity or volunteering entry is normal, so it only counts when it's a draft
  LINE_FIELD.forEach(([es, field]) => es.filter((e) => e.lines.length && !e.entry.draft && (e.entry.needsFix || (e.lines.length < 2 && (field === 'workExperience' || field === 'projects')))).forEach((e) => {
    const name = (str(field === 'workExperience' ? e.entry.company || e.entry.position : field === 'projects' ? e.entry.name : e.entry.organisation || e.entry.role) || 'this entry').slice(0, 40);
    polish.push({ code: 'one_line', max: 79, text: e.entry.needsFix ? 'make ' + name + ' professional (your words are saved as a draft)' : name + ' has one line: make it professional', stepKey: STEP_OF_FIELD[field], professional: { field, entryId: e.id } });
  }));
  const named = [];
  list(r.workExperience).forEach((w) => [w && w.company, w && w.position].forEach((x) => { if (lowercaseName(x)) named.push(str(x)); }));
  list(r.projects).forEach((p) => { if (p && lowercaseName(p.name)) named.push(str(p.name)); });
  list(r.activities).concat(list(r.volunteering)).forEach((a) => [a && a.organisation, a && a.role].forEach((x) => { if (lowercaseName(x)) named.push(str(x)); }));
  list(r.education).forEach((e) => [e && e.institution, e && e.degree].forEach((x) => { if (lowercaseName(x)) named.push(str(x)); }));
  if (named.length) polish.push({ code: 'name_case', max: 84, text: 'write ' + (named.length === 1 ? '"' + named[0].slice(0, 30) + '"' : named.length + ' names') + ' with capitals', stepKey: 'review', tidy: 'case' });
  const sWords = WORD(summary);
  const repeats = summary && jobs.concat(entriesOf(r.projects, 'bullets', (p) => str(p.name))).some((e) => e.lines.some((l) => { const w = WORD(l); return w.length >= 5 && w.filter((x) => sWords.indexOf(x) >= 0).length / w.length >= 0.8; }));
  if (repeats) polish.push({ code: 'summary_repeat', max: 84, text: 'rewrite your summary: it repeats your experience lines', stepKey: 'summary' });
  // fix/coach-input: a line still in Urdu / Sindhi script or Roman Urdu never counts as final (and isn't printed)
  const foreign = notEnglish(r);
  if (foreign.length) {
    const f0 = foreign[0];
    polish.push({ code: 'not_english', max: 79, text: sectionLabel(f0.field) + ': ' + NOT_ENGLISH_TEXT + (foreign.length > 1 ? ' (' + foreign.length + ' lines)' : ''), stepKey: STEP_OF_FIELD[f0.field] || (f0.field === 'professionalSummary' ? 'summary' : 'review'), field: f0.field, entryId: f0.entryId || null, notEnglish: true });
  }
  const capsOf = {};
  polish.forEach((p) => { if (!(p.code in capsOf) || p.max < capsOf[p.code].max) capsOf[p.code] = p; });
  Object.keys(capsOf).forEach((k) => cap(k, capsOf[k].max, capsOf[k].text, capsOf[k].stepKey));
  score = Math.max(0, Math.min(100, score));
  const holding = caps.filter((x) => x.holding !== false).map(({ holding: _h, ...x }) => x);

  // ---- the top 3: a cap that holds the score down first, then the parts worth the most points
  const top = [];
  const seen = {};
  const add = (t) => { if (t && !seen[t.text] && top.length < 3) { seen[t.text] = true; top.push(t); } };
  // an entry in the wrong section first: it doesn't count until it's moved
  const misplaced = misplacedOf(r);
  misplaced.slice(0, 1).forEach((m) => add({ text: 'move "' + m.title.slice(0, 40) + '" from ' + (m.field === 'awards' ? 'awards' : 'certificates') + ' to ' + (m.to === 'workExperience' ? 'experience' : 'projects'), stepKey: m.field === 'awards' ? 'awards' : 'certifications', part: 'ats', gain: null, move: m }));
  polish.forEach((p) => add({ text: p.text, stepKey: p.stepKey, part: p.code, gain: null, ...(p.merge ? { merge: p.merge } : {}), ...(p.professional ? { professional: p.professional } : {}), ...(p.entryId ? { entryId: p.entryId, field: p.field } : {}), ...(p.tidy ? { tidy: p.tidy } : {}) }));
  const polishCodes = polish.map((p) => p.code);
  holding.filter((x) => polishCodes.indexOf(x.code) < 0).forEach((x) => add({ text: x.text, stepKey: x.stepKey, part: x.code === 'empty' ? 'ats' : 'page', gain: null }));
  // under 60% of a page the page always leads (it caps the score as soon as the rest improves)
  if ((page.fill < 0.6 || over) && parts.page.next) add({ text: parts.page.next.text, stepKey: parts.page.next.stepKey, part: 'page', gain: Math.round(parts.page.points - parts.page.got) });
  PART_KEYS.map((k) => parts[k]).filter((p) => p.next).sort((a, b) => (b.points - b.got) - (a.points - a.got))
    .forEach((p) => add({ text: p.next.text, stepKey: p.next.stepKey, part: p.key, gain: Math.round(p.points - p.got) }));
  const l = labelOf(score);
  // every fix, in order (the top 3 are its start): the compact "3 fixes" list
  const fixes = top.slice();
  polish.slice(3).forEach((p) => { if (fixes.length < 8 && !fixes.some((f) => f.text === p.text)) fixes.push({ text: p.text, stepKey: p.stepKey, part: p.code, gain: null, ...(p.merge ? { merge: p.merge } : {}), ...(p.professional ? { professional: p.professional } : {}), ...(p.entryId ? { entryId: p.entryId, field: p.field } : {}), ...(p.tidy ? { tidy: p.tidy } : {}) }); });
  return {
    version: 4, score, label: l.text, labelKey: l.key, track: fresher ? 'fresher' : 'experienced', role,
    parts: PART_KEYS.map((k) => parts[k]), caps: holding, top, fixes, duplicates: dups,
    page: { fill: page.fill, pages: page.pages, measured: page.measured, percent: pct },
    empty: empty.concat(emptyEntries.map((e) => 'entry:' + (e.id || e.title))),
    misplaced,
  };
}

// ---------- the recruiter check: the verdict follows the score ----------
function recruiterCheck(resume, opts, report) {
  const s = report && report.version === 4 ? report : scoreV4(resume, opts);
  const forRole = s.role ? 'for ' + s.role : 'for the role you want';
  const nothingEmpty = !s.empty.length;
  let key = s.score >= 70 ? 'shortlisted' : s.score >= 40 ? 'maybe' : 'rejected';
  // coach polish: a duplicate, a job with no start date, a one-line entry, names in small letters, a repeated summary
  const POLISH_REASON = { duplicate: 'the same entry appears twice', start_date: 'a job has no start date', one_line: 'an entry is only one plain line', name_case: 'names are written in small letters', summary_repeat: 'the summary repeats your experience', not_english: "a line isn't in English" };
  const polishHolds = s.caps.some((c) => POLISH_REASON[c.code]);
  if (key === 'shortlisted' && (!nothingEmpty || s.page.fill < 0.6 || !s.role || polishHolds)) key = 'maybe';
  const verdict = (key === 'shortlisted' ? 'likely shortlisted ' : key === 'maybe' ? 'maybe ' : 'likely rejected ') + forRole;
  const byGap = s.parts.slice().sort((a, b) => (b.points - b.got) / b.points - (a.points - a.got) / a.points);
  const REASON = {
    contact: 'contact details are incomplete',
    summary: 'the summary doesn\'t say who you are and what you want',
    experience: s.track === 'fresher' ? 'little to show outside class (societies, volunteering, internships)' : 'the experience lines don\'t show what you did and achieved',
    projects: s.track === 'fresher' ? 'the projects don\'t yet prove what you can do' : 'no project shows what you can build',
    education: 'education details are missing',
    skills: 'the skills don\'t match the role or aren\'t backed by your entries',
    page: s.page.pages > 1 ? 'it runs past one page' : 'the page is only ' + s.page.percent + '% full',
    ats: 'it fails the basic screening checks (empty sections, dates, "I")',
  };
  const STRENGTH = {
    contact: 'easy to reach', summary: 'a clear summary aimed at the role', experience: s.track === 'fresher' ? 'real activities and internships' : 'experience lines that show results',
    projects: 'projects that show what you did', education: 'complete education', skills: 'skills that match the role', page: 'a full, tidy page', ats: 'passes the basic screening checks',
  };
  const reasons = [];
  if (key === 'shortlisted') {
    const strong = s.parts.filter((p) => p.ok).sort((a, b) => b.points - a.points);
    const fixes = s.top.length ? s.top : [{ text: 'tailor the summary and skills to each job you apply for', stepKey: 'summary' }];
    for (let i = 0; i < 3; i++) {
      const p = strong[i];
      const f = fixes[i] || fixes[fixes.length - 1];
      reasons.push({ text: p ? STRENGTH[p.key] : 'a solid resume overall', fix: f.text, stepKey: f.stepKey });
    }
  } else {
    // a cap that holds the score down is always one of the reasons
    s.caps.forEach((c) => { if (reasons.length < 3) reasons.push({ text: POLISH_REASON[c.code] || (c.code === 'empty' ? 'something on it is empty' : REASON.page), fix: c.text, stepKey: c.stepKey }); });
    // a short or overlong page is always one of them too
    const pg = s.parts.find((p) => p.key === 'page');
    if ((s.page.fill < 0.6 || s.page.pages > 1) && pg && pg.next && !reasons.some((x) => x.fix === pg.next.text)) reasons.push({ text: REASON.page, fix: pg.next.text, stepKey: pg.next.stepKey });
    byGap.filter((p) => p.next).forEach((p) => {
      if (reasons.length >= 3 || reasons.some((x) => x.fix === p.next.text)) return;
      reasons.push({ text: REASON[p.key], fix: p.next.text, stepKey: p.next.stepKey });
    });
    // a nearly-there resume has few weak parts: its strongest points and the general next steps make up the 3
    const strong = s.parts.filter((p) => p.ok).sort((a, b) => b.points - a.points);
    const general = [
      { text: 'it isn\'t aimed at one job yet', fix: 'tailor the summary and skills to each job you apply for', stepKey: 'summary' },
      { text: 'a typo costs more than a missing line', fix: 'read it once out loud, or ask a friend to proofread it', stepKey: 'review' },
    ];
    let i = 0;
    while (reasons.length < 3 && i < general.length) {
      const g = general[i++];
      const p = strong.shift();
      reasons.push({ text: p ? STRENGTH[p.key] + ', but ' + g.text : g.text, fix: g.fix, stepKey: g.stepKey });
    }
  }
  return { verdict, verdictKey: key, role: s.role, score: s.score, reasons: reasons.slice(0, 3) };
}

module.exports = { scoreV4, recruiterCheck, pageEstimateV4, labelOf, LABELS, PART_KEYS, targetRoleOf, lineQuality };
