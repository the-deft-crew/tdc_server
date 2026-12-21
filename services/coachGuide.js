// services/coachGuide.js (feat/coach-guide): the resume coach as a guide, not a form-filler. Coach v3 only (the chat
// calls in here only when ctx.v3: flag resumeCoachV3 + the new app's X-Resume-Client: coach-v3); the V2 chat is as it was.
//   GUIDES[section]       per section: why (one line, said before the section's first question), good (what good looks
//                         like), weak / strong (an example pair, fresher-friendly, Pakistani context), missing (what to add
//                         later, said instead of "let's leave that")
//   whyLine(topic)        the one line
//   guideCard(topic, r)   the "how to write this" card: { section, title, why, good, weak, strong } (the role kit's own
//                         example when the target role has one; always labelled "example")
//   isQuestion(text)      a student's question about the resume ("how should i write my project?", "is my cgpa needed?")
//   questionTopic(text)   the question's topic for the admin counts (never the text)
//   answer(q, ctx)        the answer: AI (small model, max 3 lines + 1 example, counted in the daily coach cap), or the
//                         stored mini-guide when capped / the AI fails → { text, example, source: "ai" | "guide" }
//   improvedReasons(before, after, fixed, tools)  "what i improved", max 3 short reasons
//   checks: emailCheck, phoneNormal, nameCase, cityOf, vagueTarget, roleSuggestions, targetMisfit, degreeNormal,
//           yearsCheck, gradeCheck
// Never a fact about the student: answers and examples only use the student's own entries, the role kit and the guide.
'use strict';
const str = (v, max = 600) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);

const GUIDES = {
  contact: {
    title: 'contact details',
    why: 'recruiters reach you here, so it has to look professional and work first time.',
    good: 'your full name, a name-based email, a +92 phone number and your city. LinkedIn if you have one.',
    weak: 'cutie_ali786@yahoo.com · 03001234567',
    strong: 'ali.raza@gmail.com · +92 300 1234567 · Karachi',
    missing: 'your contact details',
  },
  target: {
    title: 'the job you want',
    why: 'a clear target role tells a recruiter in one second what you are applying for, and it shapes every line after it.',
    good: 'one real job title, the kind you would search for on a job site. not "any job".',
    weak: 'any job in marketing',
    strong: 'social media marketing intern',
    missing: 'the job or internship you want',
  },
  education: {
    title: 'education',
    why: 'for students, education is the first thing a recruiter checks: degree, university and when you finish.',
    good: 'the degree name in full, the university, start and end year. CGPA only if it is 3.0 or above.',
    weak: 'bba iba',
    strong: 'BBA, IBA Karachi, 2022 – 2026 · CGPA 3.4/4',
    missing: 'your degree, university and years',
  },
  projects: {
    title: 'projects',
    why: 'for freshers, projects are your experience: say what you built and what happened.',
    good: 'start with an action word, say what YOU did (not the group), name the tool, and the result if you know it.',
    weak: 'we made a website for a class project',
    strong: 'Built the menu and order pages of a bakery website in HTML and CSS for a web design course',
    missing: 'one line on what you did in each project',
  },
  experience: {
    title: 'work experience',
    why: 'any real work counts: internships, tutoring, freelancing, a family business. it shows you can be trusted with a task.',
    good: 'your role, where, when, and 1–3 lines on what you did and for whom.',
    weak: 'worked at a shop',
    strong: 'Handled billing and daily stock records at the family pharmacy after classes',
    missing: 'what you did in each job',
  },
  activities: {
    title: 'societies and activities',
    why: 'society and volunteer roles show teamwork and responsibility when you have no job yet.',
    good: 'the society, your role, and one line on what you organised or delivered.',
    weak: 'member of a society',
    strong: 'Organised a 3-day career fair as events lead of the Business Society',
    missing: 'what you did in each society or activity',
  },
  skills: {
    title: 'skills',
    why: 'recruiters and job sites scan skills first, so list the tools and skills you actually used.',
    good: '6–10 skills: tools (Excel, Canva), hard skills (SEO, SQL) and a few soft skills you can back with an example.',
    weak: 'hardworking, MS Office, computer',
    strong: 'Excel · Canva · SQL · Market Research · Presentation Skills · Teamwork',
    missing: 'a few skills you used',
  },
  summary: {
    title: 'summary',
    why: 'the summary is the first thing read: 2–3 lines on who you are, your best evidence and the role you want.',
    good: 'your degree, your strongest project or role, and the job you want. no "hard-working" without proof.',
    weak: 'I am a hardworking and passionate student looking for opportunities.',
    strong: 'Final-year BBA student at IBA Karachi who ran the Business Society\'s Instagram and analysed a competitor\'s pricing in Excel. Looking for a social media marketing internship.',
    missing: 'a 2–3 line summary',
  },
  certifications: {
    title: 'certificates',
    why: 'a finished course shows you learn on your own, and it can fill a skill gap.',
    good: 'the course name and who gave it, e.g. Coursera, Google, DigiSkills.',
    weak: 'did an online course',
    strong: 'Google Data Analytics Certificate, Coursera',
    missing: 'certificates or courses you finished',
  },
  awards: {
    title: 'awards',
    why: 'awards and scholarships are proof someone else rated you highly.',
    good: 'the award name, who gave it and when.',
    weak: 'got a prize',
    strong: 'Dean\'s List, Fall 2024, IBA Karachi',
    missing: 'awards, scholarships or competitions',
  },
  languages: {
    title: 'languages',
    why: 'many jobs need English and Urdu; a third language can stand out.',
    good: 'each language with how well you speak it.',
    weak: 'english urdu',
    strong: 'English (fluent) · Urdu (native) · Punjabi (conversational)',
    missing: 'the languages you speak',
  },
};
// the chat's topics that ask about a section (discovery asks about projects / experience)
const SECTION_OF = { contact: 'contact', target: 'target', education: 'education', projects: 'projects', experience: 'experience', activities: 'activities', skills: 'skills', summary: 'summary', certifications: 'certifications', awards: 'awards', languages: 'languages', discovery: 'projects', alt: 'projects' };
const sectionOf = (topic) => SECTION_OF[topic] || null;
const whyLine = (topic) => { const s = sectionOf(topic); return s && GUIDES[s] ? `why it matters: ${GUIDES[s].why}` : ''; };

function guideCard(topic, resume = {}) {
  const s = sectionOf(topic) || 'projects';
  const g = GUIDES[s];
  let strong = g.strong;
  // the role kit's own example for projects / experience (always shown as an example, never written to the resume)
  if (s === 'projects' || s === 'experience') {
    try {
      const { kitFor } = require('../utils/roleKits');
      const { targetRoleOf } = require('../utils/resumeQualityV3');
      const kit = kitFor(targetRoleOf(resume));
      if (kit && list(kit.examples).length) strong = kit.examples[s === 'projects' ? 0 : kit.examples.length - 1];
    } catch (e) { /* the guide's own example */ }
  }
  return { section: s, title: `how to write: ${g.title}`, why: g.why, good: g.good, weak: g.weak, strong };
}
const cardText = (c) => `${c.title}. what good looks like: ${c.good} weak example: "${c.weak}". strong example: "${c.strong}".`;
const GUIDE_RE = /^\s*(?:how to write this|how do i write this|how should i write this|show me how|guide me|help me write this)\s*[?.!]*\s*$/i;

// ---------- the student's questions ----------
const Q_START = /^\s*(?:how|what|whats|what's|why|which|when|where|should|shall|can|could|do|does|is|are|will|would|kya|kaise|kese|kaisay|kyun|kitna)\b/i;
const Q_PHRASE = /\b(?:how (?:do|should|can) i|what should i|should i (?:add|write|put|include|mention)|is (?:it|my \w+) (?:needed|necessary|required|important|ok|okay)|do i need|what do recruiters|what are recruiters|kaise likh|kya likh|zaroori hai)\b/i;
const NOT_A_QUESTION = /^\s*(?:what\??|why\??|how\??|is it\??)\s*$/i;
function isQuestion(text) {
  const t = str(text, 400);
  if (!t || t.length < 6 || NOT_A_QUESTION.test(t) || GUIDE_RE.test(t)) return false;
  if (Q_PHRASE.test(t)) return true;
  return /\?\s*$/.test(t) && Q_START.test(t);
}
const TOPICS = [
  ['cgpa', /\b(?:cgpa|gpa|grade|marks|percentage)\b/i],
  ['summary', /\b(?:summary|about me|objective|profile)\b/i],
  ['projects', /\b(?:project|fyp|assignment|semester work)\b/i],
  ['skills', /\b(?:skills?|tools?|software)\b/i],
  ['recruiters', /\b(?:recruiters?|employers?|hr|hiring|ats)\b/i],
  ['experience', /\b(?:experience|job|internship|work|tutor\w*|freelanc\w*)\b/i],
  ['format', /\b(?:format|length|pages?|photo|picture|template|font|design|layout)\b/i],
  ['contact', /\b(?:email|phone|linkedin|address|contact)\b/i],
  ['education', /\b(?:degree|university|education|matric|inter|o level|a level)\b/i],
];
const questionTopic = (text) => (TOPICS.find(([, re]) => re.test(String(text || ''))) || ['other'])[0];

// the stored mini-guide for a question (capped, the AI down, or nothing usable)
function fallbackAnswer(question, topic) {
  const qt = questionTopic(question);
  const s = { cgpa: 'education', summary: 'summary', projects: 'projects', experience: 'experience', skills: 'skills', contact: 'contact', education: 'education' }[qt] || sectionOf(topic) || 'projects';
  const g = GUIDES[s];
  if (qt === 'cgpa') return { text: 'CGPA is optional. add it if it is 3.0 or above (or 70%+); below that, most students leave it off.', example: 'CGPA 3.4/4', source: 'guide' };
  if (qt === 'format') return { text: 'keep it to one page as a student. no photo, no full address, a clean template. the content matters more than the design.', example: 'one page: education, projects, skills, activities', source: 'guide' };
  if (qt === 'recruiters') return { text: 'recruiters look for a clear target role, proof you can do the work (projects, jobs, societies) and lines that say what YOU did.', example: g.strong, source: 'guide' };
  return { text: `${g.why} ${g.good}`, example: g.strong, source: 'guide' };
}
const ANSWER_PROMPT = 'You are a friendly resume coach for university students in Pakistan, inside a chat that builds their resume. Answer the student\'s question in at most 3 short lines, plain words, practical. Then give ONE short example. Write in the tdc voice: every sentence starts with a lower-case letter and "I" is "i", in plain everyday words; keep the capitals of names, tools, places and acronyms (Excel, Java, Canva, LinkedIn, Karachi, BBA, CGPA). The example is a resume line and keeps normal capitals. Use only the guide, the student\'s own entries and the role kit given: never state anything about the student that is not in their entries, never invent their numbers, employers, grades or results. If the question is not about resumes, jobs or careers, answer: "i can only help with your resume here."';
async function answer(question, ctx = {}) {
  const topic = ctx.topic || null;
  const fb = fallbackAnswer(question, topic);
  const budget = require('../utils/userRateLimit').coachModelBudget;
  if (!ctx.userId || !(await budget.take(ctx.userId))) { if (ctx.onCap) ctx.onCap(); return fb; }
  const r = ctx.resume || {};
  let kit = null;
  try { kit = require('../utils/roleKits').kitFor(require('../utils/resumeQualityV3').targetRoleOf(r)); } catch (e) { kit = null; }
  let entries = [];
  try { entries = require('../utils/resumeQualityV3').entriesOf(r).slice(0, 6).map((e) => ({ section: e.section, title: e.title, lines: e.lines.slice(0, 3) })); } catch (e) { entries = []; }
  const s = sectionOf(topic);
  let out = {};
  try {
    out = await require('./resumeCoach').askJson(ANSWER_PROMPT, {
      question: str(question, 400), currentSection: s, guide: s ? GUIDES[s] : null,
      targetRole: str(r.targetJob && r.targetJob.jobTitle, 100), degree: str(list(r.education)[0] && list(r.education)[0].degree, 100),
      entries, roleKit: kit ? { label: kit.label, core: kit.core, examples: kit.examples } : null,
      format: { answer: '...', example: '...' },
    }, 300, { route: 'guide_answer' });
  } catch (e) { if (ctx.onFallback) ctx.onFallback(); return fb; }
  const lines = str(out.answer, 600).split(/(?<=[.!?])\s+|\n+/).map((x) => str(x, 220)).filter(Boolean).slice(0, 3);
  const example = str(out.example, 220).replace(/^example:\s*/i, '').replace(/^"|"$/g, '');
  // never a new number about the student: every number must be in the question, their resume, the kit or the guide
  const { numbersIn } = require('./resumeStudio/validator');
  const known = numbersIn([question, JSON.stringify(entries), JSON.stringify(r.education || []), kit ? kit.examples.join(' ') : '', JSON.stringify(GUIDES), '3.0 70% 1 2 3'].join(' '));
  const body = voice(lines.join(' '), [question, JSON.stringify(entries), JSON.stringify(r.education || []), kit ? [kit.label, ...kit.core, ...kit.examples].join(' ') : '']);
  if (!body || [...numbersIn(body)].some((n) => !known.has(n))) { if (ctx.onFallback) ctx.onFallback(); return fb; }
  return { text: body, example: example || fb.example, source: 'ai' };
}

// ---------- the tdc voice ----------
// sentences start lower case and "I" is "i"; a word keeps its capitals when it is an acronym (BBA, CGPA, SQL), a name we
// know (tools, cities, languages, platforms), or written with a capital in the student's own resume / the role kit
const PROPER = new Set(['excel', 'word', 'powerpoint', 'java', 'javascript', 'python', 'canva', 'figma', 'photoshop', 'illustrator', 'linkedin', 'instagram', 'facebook', 'tiktok', 'youtube', 'google', 'gmail', 'microsoft', 'tableau', 'flutter', 'react', 'node', 'html', 'wordpress', 'shopify', 'quickbooks', 'karachi', 'lahore', 'islamabad', 'rawalpindi', 'peshawar', 'quetta', 'multan', 'faisalabad', 'hyderabad', 'pakistan', 'english', 'urdu', 'sindhi', 'punjabi', 'pashto', 'tdc', 'rozee', 'indeed']);
function voice(text, context = []) {
  const known = new Set();
  for (const t of context) for (const w of String(t || '').match(/\b[A-Z][a-zA-Z+#.]*[a-zA-Z+#]/g) || []) if (!/^(?:I|A|An|The)$/.test(w)) known.add(w.toLowerCase());
  return String(text || '').split(/("[^"]*"|\u201c[^\u201d]*\u201d)/).map((part, i) => (i % 2 === 1 ? part : part
    .replace(/(^|[.!?:]\s+)([A-Z])([a-z']*)(?=[^A-Za-z]|$)/g, (m, lead, first, rest) => { const w = first + rest; if (rest && (PROPER.has(w.toLowerCase()) || known.has(w.toLowerCase()))) return m; return lead + first.toLowerCase() + rest; })
    .replace(/(^|[\s(])I(?=[\s'\u2019,.!?)])/g, '$1i'))).join('');
}
// an informal email: a suggestion from the student's own name (ali.raza@gmail.com only when we don't know it)
function emailSuggestion(first, last) {
  const clean = (x) => String(x || '').normalize('NFKD').toLowerCase().replace(/[^a-z]/g, '');
  const f = clean(first); const l = clean(last);
  if (f && l) return `${f}.${l}@gmail.com`;
  if (f) return `${f}@gmail.com`;
  return 'ali.raza@gmail.com';
}

// ---------- "what i improved" ----------
const VERB_START = /^(?:achieved|analy[sz]ed|arranged|assisted|built|coached|collaborated|collected|completed|conducted|coordinated|created|delivered|designed|developed|drafted|edited|engaged|established|evaluated|executed|facilitated|filmed|gathered|guided|handled|helped|hosted|identified|implemented|improved|increased|initiated|interviewed|introduced|launched|led|maintained|managed|marketed|mentored|moderated|monitored|negotiated|operated|organi[sz]ed|performed|photographed|planned|prepared|presented|produced|programmed|promoted|raised|recruited|represented|researched|resolved|reviewed|ran|scheduled|served|shot|sold|solved|started|streamlined|supervised|supported|taught|tested|trained|translated|tutored|volunteered|won|wrote|answered|drove|packed|captained|competed|debated|directed|recorded|reconciled|replied|made|handle|manage|build|create|teach|run|write|help|design|develop|plan|host|sell|coordinate|support|tutor|present|organi[sz]e|lead|maintain|record)\b/i;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function improvedReasons(before, after, fixed = [], tools = []) {
  const b = str(before, 400);
  const a = str(after, 400);
  if (!a) return [];
  const out = [];
  if (VERB_START.test(a) && !VERB_START.test(b)) out.push('started with an action word');
  if (/\b(?:i|my|me)\b/i.test(b) && !/\b(?:i|my|me)\b/i.test(a)) out.push('removed "I"');
  if (/\b(?:we|our team|our group)\b/i.test(b) && !/\b(?:we|our)\b/i.test(a)) out.push('said what you did yourself');
  const addedTool = list(tools).find((t) => t && new RegExp(`\\b${esc(t)}\\b`, 'i').test(a) && !new RegExp(`\\b${esc(t)}\\b`, 'i').test(b));
  if (addedTool) out.push(`added the tool you used (${addedTool})`);
  const fx = list(fixed).filter((x) => x && x.from && x.to);
  if (fx.length) out.push(`fixed spelling: ${fx.slice(0, 2).map((x) => `${x.from} → ${x.to}`).join(', ')}`);
  const wb = b.split(/\s+/).filter(Boolean).length; const wa = a.split(/\s+/).filter(Boolean).length;
  if (wb >= 8 && wa <= wb * 0.75) out.push('shorter and clearer');
  if (!out.length && b && a.toLowerCase() !== b.toLowerCase()) out.push('clearer, professional wording');
  return [...new Set(out)].slice(0, 3);
}

// ---------- checks on answers (the builder's live checks, reused) ----------
const INFORMAL_EMAIL = /(cute|cutie|princess|prince|baby|angel|xox|sexy|lover|hot|king|queen|boss|devil|killer|rockstar|dude|cool|crazy|naughty|sweet|\d{4,})/i;
const emailCheck = (email) => { const local = String(email || '').split('@')[0]; return { informal: !!(local && INFORMAL_EMAIL.test(local)) }; };
function phoneNormal(raw) {
  const d = String(raw || '').replace(/[^\d+]/g, '');
  if (/^03\d{9}$/.test(d)) return `+92 ${d.slice(1, 4)} ${d.slice(4)}`;
  if (/^\+?923\d{9}$/.test(d)) { const x = d.replace(/^\+/, ''); return `+92 ${x.slice(2, 5)} ${x.slice(5)}`; }
  if (/^3\d{9}$/.test(d)) return `+92 ${d.slice(0, 3)} ${d.slice(3)}`;
  return str(raw, 30);
}
// a name typed all in lower or upper case gets proper capitals; a name with its own capitals ("McDonald") is kept
const nameCase = (n) => { const s = str(n, 80); if (!s || (s !== s.toLowerCase() && s !== s.toUpperCase())) return s; return s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, a, c) => a + c.toUpperCase()); };
const CITY = [
  [/^(?:khi|karachi|krachi|karachii)$/i, 'Karachi'], [/^(?:lhr|lahore|lahor)$/i, 'Lahore'], [/^(?:isb|islamabad|isl|islambad)$/i, 'Islamabad'],
  [/^(?:rwp|rawalpindi|pindi)$/i, 'Rawalpindi'], [/^(?:fsd|faisalabad|lyallpur|faislabad)$/i, 'Faisalabad'], [/^(?:mtn|multan)$/i, 'Multan'],
  [/^(?:psh|pesh|peshawar|pishawar)$/i, 'Peshawar'], [/^(?:qta|quetta)$/i, 'Quetta'], [/^(?:hyd|hyderabad)$/i, 'Hyderabad'], [/^(?:skt|sialkot)$/i, 'Sialkot'],
  [/^(?:grw|gujranwala)$/i, 'Gujranwala'], [/^sukkur$/i, 'Sukkur'], [/^(?:bwp|bahawalpur)$/i, 'Bahawalpur'], [/^(?:abbottabad|atd)$/i, 'Abbottabad'],
];
const cityOf = (c) => { const s = str(c, 60).replace(/[.!]+$/, ''); const hit = CITY.find(([re]) => re.test(s)); return hit ? hit[1] : nameCase(s); };

const VAGUE_TARGET = /^\s*(?:any|anything|any job|any work|any internship|a job|job|jobs|internship|an internship|work|something|something in \w+(?:\s\w+)?|anything in \w+(?:\s\w+)?|any job in \w+(?:\s\w+)?|any \w+ job|not sure|i don'?t know|don'?t know|koi bhi|kuch bhi|koi bhi job|whatever|anything good|good job|government job|private job|job in \w+)\s*[.!]*\s*$/i;
const vagueTarget = (t) => VAGUE_TARGET.test(String(t || ''));
// role chips per kit: a searchable title and one line
const ROLE_OF_KIT = {
  swe: ['software engineer intern', 'build web or mobile apps'], data: ['data analyst intern', 'clean data and build reports in Excel or SQL'],
  design: ['graphic designer intern', 'posters, social posts, app screens'], smm: ['social media marketing intern', 'plan and post content, track what works'],
  biz: ['business development intern', 'research markets and support sales plans'], acct: ['accounts intern', 'records, reconciliations, financial reports'],
  hr: ['hr intern', 'hiring, onboarding and staff records'], sales: ['sales intern', 'find and talk to customers'],
  writing: ['content writer intern', 'blogs, captions and web copy'], teach: ['teaching assistant', 'tutor and support students'],
  support: ['customer support associate', 'answer customers on chat and phone'],
};
const BY_FAMILY = { cs: ['swe', 'data', 'design'], business: ['smm', 'biz', 'acct'], design: ['design', 'smm', 'writing'], other: ['teach', 'writing', 'support'] };
const degreeText = (resume) => { const e = list(resume && resume.education)[0] || {}; return [str(e.degree), str(e.fieldOfStudy)].filter(Boolean).join(' '); };
function roleSuggestions(resume = {}, exclude = '', hint = '') {
  const { degreeFamily, kitFor } = require('../utils/roleKits');
  const deg = degreeText(resume);
  const keys = [];
  // a field the student named ("something in marketing"), then their own entries, then the degree
  const hinted = kitFor(hint);
  if (hinted) keys.push(hinted.key);
  try {
    const { entriesOf } = require('../utils/resumeQualityV3');
    const text = entriesOf(resume).map((x) => [x.title, ...x.lines, ...x.tools].join(' ')).join(' ');
    for (const k of Object.keys(ROLE_OF_KIT)) { const kit = kitFor(ROLE_OF_KIT[k][0]); if (text && kit && kit.keywords && kit.keywords.test(text) && keys.length < 2 && !keys.includes(kit.key)) keys.push(kit.key); }
  } catch (e2) { /* the degree only */ }
  for (const k of BY_FAMILY[deg ? degreeFamily(deg) : 'business'] || BY_FAMILY.business) if (!keys.includes(k)) keys.push(k);
  const ex = (kitFor(exclude) || {}).key;
  return keys.filter((k) => ROLE_OF_KIT[k] && k !== ex).slice(0, 3).map((k) => ({ title: ROLE_OF_KIT[k][0], line: ROLE_OF_KIT[k][1] }));
}
// the target doesn't fit: a degree we know, a role we know, and a different family (a choice the student may keep)
function targetMisfit(role, resume = {}) {
  const { degreeFamily, kitFor } = require('../utils/roleKits');
  const kit = kitFor(role);
  const deg = degreeText(resume);
  if (!kit || !deg) return false;
  const fam = degreeFamily(deg);
  if (fam === 'other') return false;
  const fits = { cs: ['swe', 'data', 'design', 'support', 'writing', 'teach'], business: ['smm', 'biz', 'acct', 'hr', 'sales', 'data', 'support', 'writing', 'teach'], design: ['design', 'smm', 'writing', 'teach'] }[fam] || [];
  return !fits.includes(kit.key);
}

const DEGREES = [
  [/^(?:bs|bsc|b\.?s\.?)\s*(?:\(?cs\)?|computer science|comp sci)$|^bscs$/i, 'BS Computer Science'], [/^(?:bs|bsc)\s*(?:se|software engineering)$|^bsse$/i, 'BS Software Engineering'],
  [/^(?:bs|bsc)\s*(?:it|information technology)$|^bsit$/i, 'BS Information Technology'], [/^(?:bs|bsc)\s*(?:ai|artificial intelligence)$/i, 'BS Artificial Intelligence'],
  [/^(?:bs|bsc)\s*(?:ds|data science)$/i, 'BS Data Science'], [/^(?:be|bsc|bs)\s*(?:ee|electrical(?: engineering)?)$/i, 'BE Electrical Engineering'],
  [/^(?:be|bsc|bs)\s*(?:me|mechanical(?: engineering)?)$/i, 'BE Mechanical Engineering'], [/^(?:be|bsc|bs)\s*(?:ce|civil(?: engineering)?)$/i, 'BE Civil Engineering'],
  [/^b\.?b\.?a\.?(?:\s*\(?hons?\)?)?$/i, 'BBA'], [/^m\.?b\.?a\.?$/i, 'MBA'], [/^b\.?\s*com\.?$|^bcom$/i, 'B.Com'], [/^m\.?\s*com\.?$|^mcom$/i, 'M.Com'],
  [/^(?:bs|bsc)\s*(?:acf|accounting(?: and| &)? finance)$/i, 'BS Accounting & Finance'], [/^(?:bs|bsc)\s*econ(?:omics)?$/i, 'BS Economics'],
  [/^(?:bs|bsc)\s*psych(?:ology)?$/i, 'BS Psychology'], [/^(?:bs|bsc)\s*(?:mass comm|media(?: studies)?|mass communication)$/i, 'BS Media Studies'],
  [/^m\.?b\.?b\.?s\.?$/i, 'MBBS'], [/^l\.?l\.?b\.?$/i, 'LLB'], [/^b\.?d\.?s\.?$/i, 'BDS'], [/^pharm[- ]?d$/i, 'Pharm-D'], [/^(?:ba|b\.a\.)$/i, 'BA'],
];
function degreeNormal(d) {
  const s = str(d, 120).replace(/[.!]+$/, '');
  const hit = DEGREES.find(([re]) => re.test(s));
  if (hit) return hit[1];
  return s.replace(/^(bs|bsc|be|ba|ms|msc|mba|bba|bcom|mphil|phd)\b/i, (m) => m.toUpperCase()).replace(/\b([a-z])/g, (m, c, i) => (i === 0 ? c.toUpperCase() : m));
}
// years that make sense: start before end, not before 1990, not more than 6 years ahead
function yearsCheck(d = {}, now = new Date()) {
  const y = (x) => (x ? new Date(x).getUTCFullYear() : null);
  const a = y(d.startDate); const b = y(d.endDate); const max = now.getUTCFullYear() + 6;
  if (a && (a < 1990 || a > now.getUTCFullYear() + 1)) return 'the start year looks off. type it like "2022 – 2026".';
  if (b && (b < 1990 || b > max)) return `the end year looks too far away. when do you expect to finish? e.g. "${now.getUTCFullYear() - 1} – ${now.getUTCFullYear() + 3}".`;
  if (a && b && a >= b) return 'the start year should come before the end year. e.g. "2022 – 2026".';
  return null;
}
// a grade worth listing: 3.0+/4, 70%+, A/B, first division. Below that it's left off, with a note (it can be added later)
function gradeCheck(grade) {
  const g = String(grade || '').trim();
  let m = g.match(/^(\d(?:\.\d{1,2})?)\s*\/\s*4(?:\.0+)?$/) || g.match(/^(\d(?:\.\d{1,2})?)$/);
  if (m && Number(m[1]) <= 4) return Number(m[1]) >= 3 ? 'list' : 'low';
  m = g.match(/^(\d{1,3}(?:\.\d+)?)\s*%$/);
  if (m) return Number(m[1]) >= 70 ? 'list' : 'low';
  if (/^[AB][+-]?$/i.test(g) || /^first division$/i.test(g)) return 'list';
  if (/^[C-F][+-]?$/i.test(g) || /^(?:second|third) division$/i.test(g)) return 'low';
  return 'list';
}

module.exports = {
  GUIDES, sectionOf, whyLine, guideCard, cardText, GUIDE_RE, isQuestion, questionTopic, answer, fallbackAnswer, improvedReasons,
  voice, emailSuggestion, emailCheck, phoneNormal, nameCase, cityOf, vagueTarget, roleSuggestions, targetMisfit, degreeNormal, yearsCheck, gradeCheck, ROLE_OF_KIT,
};
