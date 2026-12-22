// services/resumeAssist.js — resume coach v4 (flag resumeCoachV4, under resumeV2 + resumeCoach): "improve with AI".
// Server side only: the OpenAI key never goes to the app. English only.
//   bullets({ notes, section, title, role, exclude }) → { options: [3 lines], placeholders, ai: true }
//     rough notes ("worked at cafe, handled customers, cash") → 3 resume lines in action-verb style. Nothing invented:
//     a number that isn't in the notes becomes "[X]" for the student to fill in or remove; a line that adds a tool,
//     employer, name, date, link or claim the notes don't have is dropped. exclude: lines already shown ("more options").
//   summary({ resume, role }) → { options: [2 summaries], ai: true }  from the student's own resume only
//   skills({ resume, role, noAi }) → { suggestions: [names], ai: true|false }  the role kit's skills first (no AI needed),
//     then the AI's (noAi: the kit only), never one the student already has
//   Model: OPENAI_MODEL_ASSIST (default gpt-4o-mini). Timeout 12 s, no retry: a failure returns { ai: false } quickly and
//   the app says so; the student carries on by hand.
// Logs: counts only (kind, options kept, dropped, placeholders). Never the notes, the resume, a name, phone or e-mail.
'use strict';
const { checkText, numbersIn } = require('./resumeStudio/validator');
const { kitFor } = require('../utils/roleKits');
const { targetRoleOf } = require('../utils/resumeScoreV4');

const TIMEOUT_MS = 12000;
let client = null;
const ai = () => {
  if (client) return client;
  const OpenAI = require('openai');
  client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: TIMEOUT_MS, maxRetries: 0 });
  return client;
};
const model = () => process.env.OPENAI_MODEL_ASSIST || 'gpt-4o-mini';

const str = (v, max = 600) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);
const log = (kind, counts) => console.log(`[resume-assist] ${kind} ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')}`);

const RULES = [
  'Use ONLY the facts in the notes. Never add a tool, technology, employer, organisation, name, date, link, award or result',
  'that is not in the notes. Never invent a number: when a number would make the line stronger and the notes have none,',
  'write a placeholder in square brackets for the student to fill in, like "[X] customers" or "[X]%".',
  'No first person (no I, me, my). English only. Plain words a recruiter reads in seconds.',
].join(' ');

async function askJson(system, user, maxTokens) {
  const completion = await ai().chat.completions.create({
    model: model(),
    messages: [{ role: 'system', content: `${system} ${RULES} Reply with JSON only.` }, { role: 'user', content: JSON.stringify(user) }],
    response_format: { type: 'json_object' },
    max_tokens: maxTokens,
    temperature: 0.6,
  });
  try { return JSON.parse((completion.choices && completion.choices[0] && completion.choices[0].message && completion.choices[0].message.content) || '{}'); } catch (e) { return {}; }
}

// every number the notes don't have becomes "[X]" (years are left for the date check, which drops the line)
const NUM = /(\d[\d,]*(?:\.\d+)?)(\s?(?:%|percent))?\+?/g;
function placeholderNumbers(line, known) {
  let n = 0;
  const out = line.replace(NUM, (m, num, pct) => {
    const plain = num.replace(/,/g, '');
    if (/^(19|20)\d{2}$/.test(plain)) return m;
    const key = pct ? `${plain}%` : plain;
    if (known.has(key) || known.has(plain)) return m;
    n += 1;
    return pct ? '[X]%' : '[X]';
  });
  return { line: out, replaced: n };
}
const DROP = ['new_date', 'new_link', 'new_email', 'new_name', 'new_skill', 'new_claim', 'first_person'];
function clean(candidates, corpus, exclude, kind) {
  const known = numbersIn(corpus);
  const seen = new Set(list(exclude).map((x) => str(x).toLowerCase()));
  const kept = [];
  let dropped = 0;
  let placeholders = 0;
  for (const c of candidates) {
    let t = str(typeof c === 'string' ? c : c && c.text, 400).replace(/^[-•*▪◦]\s*/, '').replace(/^"|"$/g, '');
    if (!t) continue;
    const p = placeholderNumbers(t, known);
    t = p.line;
    const r = checkText(t, '', corpus, { kind });
    if (r.riskFlags.some((f) => DROP.indexOf(f.flag) >= 0) || seen.has(t.toLowerCase())) { dropped += 1; continue; }
    seen.add(t.toLowerCase());
    placeholders += p.replaced;
    kept.push(t);
  }
  return { kept, dropped, placeholders };
}

class AssistError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

/** rough notes → 3 resume lines */
async function bullets({ notes, section, title, role, exclude } = {}) {
  const n = str(notes, 1200);
  if (n.split(/\s+/).filter(Boolean).length < 2) throw new AssistError(400, 'NOTES_TOO_SHORT', 'write a few words about what you did first');
  const sec = section === 'projects' ? 'project' : section === 'activities' ? 'society or volunteer role' : 'job';
  const facts = { notes: n, [sec === 'project' ? 'project' : 'role']: str(title, 120), targetRole: str(role, 100) };
  const out = await askJson(
    `Turn a student's rough notes about one ${sec} into resume lines. Write 5 different options, each one line of 8 to 22 words, `
    + 'starting with a strong past-tense action verb (Served, Built, Organised), ending with a result or number where the notes allow. '
    + 'Each option should stand alone.',
    { ...facts, avoid: list(exclude).slice(0, 9).map((x) => str(x, 200)), format: { options: ['...', '...', '...', '...', '...'] } },
    450,
  );
  const corpus = [n, str(title, 120), str(role, 100)].join('\n');
  const c = clean(list(out.options), corpus, exclude, 'bullet');
  log('bullets', { options: Math.min(3, c.kept.length), dropped: c.dropped, placeholders: c.placeholders });
  return { options: c.kept.slice(0, 3), placeholders: c.placeholders > 0, ai: true };
}

/** coach polish: "make this professional": one saved entry's own words → 2–4 lines (never a new fact or number) */
const ENTRY_FIELDS = { projects: 'project', workExperience: 'job', experience: 'job', activities: 'society or volunteer role', volunteering: 'society or volunteer role' };
async function entry({ resume, field, entryId, role } = {}) {
  const M = require('../utils/entryMatch');
  const f = field === 'experience' ? 'workExperience' : field;
  if (!ENTRY_FIELDS[f]) throw new AssistError(400, 'BAD_FIELD', 'pick a project, job or society entry');
  const e = list(resume && resume[f]).find((x) => x && String(x._id) === String(entryId));
  if (!e) throw new AssistError(404, 'ENTRY_GONE', 'that entry isn\'t on your resume any more');
  const words = M.linesOfEntry(f, e);
  const tools = f === 'projects' ? M.techOf(e) : [];
  const title = M.titleOf(f, e);
  if (!words.join(' ').split(/\s+/).filter(Boolean).length) throw new AssistError(400, 'NOTES_TOO_SHORT', 'write a few words about what you did first');
  const target = str(role, 100) || targetRoleOf(resume || {});
  const out = await askJson(
    `Rewrite a student's own words about one ${ENTRY_FIELDS[f]} into 2 to 4 resume lines (8 to 22 words each), starting with a `
    + 'past-tense action verb. Cover what was built or done, the tools used, the student\'s own part, and a result. Use only what '
    + 'the words say: no new facts, tools, numbers or results. Where a result or number would go and none is given, write [X].',
    { [ENTRY_FIELDS[f] === 'project' ? 'project' : 'role']: str(title, 120), words: words.map((w) => str(w, 300)), tools, targetRole: target, format: { lines: ['...', '...', '...'] } },
    450,
  );
  const corpus = [words.join('\n'), title, tools.join(', '), target].join('\n');
  const c = clean(list(out.lines || out.options), corpus, [], 'bullet');
  log('entry', { lines: Math.min(4, c.kept.length), dropped: c.dropped, placeholders: c.placeholders });
  if (!c.kept.length) throw new AssistError(503, 'AI_UNAVAILABLE', 'AI help isn\'t available right now. You can keep writing yourself and try again in a minute.');
  return { lines: c.kept.slice(0, 4), placeholders: c.placeholders > 0, field: f, entryId: String(e._id), ai: true };
}

// the student's own facts, for the summary (no contact details are sent)
function factsOf(r) {
  const res = r || {};
  const lines = (x, k) => [str(x && x.description, 300)].concat(list(x && x[k]).map((l) => str(l, 200))).filter(Boolean);
  return {
    education: list(res.education).map((e) => [str(e && e.degree), str(e && e.fieldOfStudy), str(e && e.institution)].filter(Boolean).join(', ')).filter(Boolean),
    experience: list(res.workExperience).map((w) => ({ role: [str(w && w.position), str(w && w.company)].filter(Boolean).join(' at '), lines: lines(w, 'achievements') })),
    projects: list(res.projects).map((p) => ({ name: str(p && p.name), lines: lines(p, 'bullets'), tools: list(p && p.technologies).map((t) => str(t)) })),
    activities: list(res.activities).concat(list(res.volunteering)).map((a) => ({ role: [str(a && a.role), str(a && a.organisation)].filter(Boolean).join(', '), lines: lines(a, 'bullets') })),
    skills: list(res.skills).map((s) => str(typeof s === 'string' ? s : s && s.name)).filter(Boolean),
  };
}
const corpusOf = (facts, role) => JSON.stringify(facts).replace(/[{}[\]"]/g, ' ') + '\n' + str(role, 100);

/** 2 summaries from the student's own resume */
async function summary({ resume, role } = {}) {
  const facts = factsOf(resume);
  const target = str(role, 100) || targetRoleOf(resume || {});
  const has = facts.education.length + facts.experience.length + facts.projects.length + facts.activities.length;
  if (!has) throw new AssistError(400, 'NOT_ENOUGH', 'add your education or one project or job first, so the summary has something to say');
  const out = await askJson(
    'Write 2 different resume summaries for this student, each 2 to 3 sentences (about 40 to 70 words), aimed at the target role. '
    + 'Say what they study or do, their best evidence from the facts, and the role they want. Do not use placeholders in a summary: '
    + 'if there is no number, write no number.',
    { targetRole: target, facts, format: { options: ['...', '...'] } },
    450,
  );
  const corpus = corpusOf(facts, target);
  // a summary never carries a placeholder: an invented number drops the whole option
  const raw = list(out.options).map((x) => str(typeof x === 'string' ? x : x && x.text, 700));
  const known = numbersIn(corpus);
  const noNew = raw.filter((t) => [...numbersIn(t)].every((x) => known.has(x)));
  const c = clean(noNew, corpus, [], 'summary');
  log('summary', { options: Math.min(2, c.kept.length), dropped: c.dropped + (raw.length - noNew.length) });
  return { options: c.kept.slice(0, 2), ai: true };
}

/** skill chips: the role kit first, then the AI's */
// ---------- skills: 10–15 chips, grouped, each with a short "why" (coach fix) ----------
// The candidates (the role kit's core and next skills, tools named in the student's own entries, the AI's ideas, common
// skills for the degree's field) are merged and ranked by how well they match the profile: a skill the entries already
// show first, then what the role asks for, then the AI's, then the field's. Never one the resume already has, never
// one the app already showed ("more" sends those as exclude). With no AI (down, or over the day's cap) the same list
// comes from the kit, the entries and the field, so there are always 10+.
const SOFT_RE = /^(communication|teamwork|leadership|time management|problem solving|critical thinking|adaptability|creativity|attention to detail|presentation skills|public speaking|patience|empathy|organisation|organization|interpersonal skills|negotiation|persuasion|relationship building|mentoring|confidentiality|active listening|storytelling|collaboration)$/i;
const COMMON = {
  cs: ['Python', 'JavaScript', 'HTML', 'CSS', 'Git', 'SQL', 'Data Structures', 'Microsoft Excel', 'Problem Solving', 'Teamwork', 'Communication', 'Time Management'],
  business: ['Microsoft Excel', 'Microsoft PowerPoint', 'Market Research', 'Report Writing', 'Data Analysis', 'Google Sheets', 'Communication', 'Presentation Skills', 'Teamwork', 'Time Management', 'Problem Solving', 'Negotiation'],
  design: ['Canva', 'Adobe Photoshop', 'Adobe Illustrator', 'Figma', 'Typography', 'Branding', 'Creativity', 'Attention to Detail', 'Communication', 'Teamwork', 'Time Management', 'Presentation Skills'],
  other: ['Microsoft Excel', 'Microsoft Word', 'Microsoft PowerPoint', 'Google Sheets', 'Canva', 'Report Writing', 'Research', 'Communication', 'Teamwork', 'Time Management', 'Problem Solving', 'Presentation Skills'],
};
// any shape the AI (or an old client) sends → a skill name, or ''
const skillName = (x) => str(typeof x === 'string' ? x : x && typeof x === 'object' ? (x.name || x.skill || x.label || x.title || '') : '', 40).replace(/^[-•*\d.)\s]+/, '');
const okName = (n) => !!n && n.length >= 2 && n.split(/\s+/).length <= 4 && !/[{}[\]<>]|object Object/.test(n);
function groupOf(name) {
  if (SOFT_RE.test(name)) return 'soft';
  try { const m = require('../utils/skillTaxonomy').matchSkill(name); if (m && m.kind === 'exact') return m.skill.group === 'tools' ? 'tools' : m.skill.group === 'soft' ? 'soft' : 'technical'; } catch (e) { /* the list is optional */ }
  return /\b(excel|word|powerpoint|sheets|canva|figma|photoshop|illustrator|git|github|jira|trello|notion|slack|wordpress|tableau|power bi|quickbooks|tally|zendesk|freshdesk|zoom|capcut|vs code|postman|docker|sap)\b/i.test(name) ? 'tools' : 'technical';
}
function fieldOf(r) {
  const { degreeFamily } = require('../utils/roleKits');
  const deg = list(r.education).map((e) => [str(e && e.degree), str(e && e.fieldOfStudy)].join(' ')).join(' ');
  const fam = degreeFamily(deg);
  if (fam !== 'other') return fam;
  const t = list(r.projects).map((p) => [str(p && p.name), str(p && p.description), list(p && p.technologies).join(' ')].join(' ')).join(' ');
  return /\b(app|website|code|python|java|react|api|database|software)\b/i.test(t) ? 'cs' : 'other';
}
const FIELD_ROLE = { cs: 'software engineer', business: 'business analyst', design: 'graphic designer' };

/**
 * @returns {{ suggestions: string[], items: { name, group, why }[], groups: { technical, tools, soft }, ai: boolean, more: boolean }}
 */
async function skills({ resume, role, noAi, exclude, limit } = {}) {
  const r = resume || {};
  const target = str(role, 100) || targetRoleOf(r);
  const max = Math.max(10, Math.min(15, Number(limit) || 15));
  const have = new Set(list(r.skills).map((s) => skillName(s).toLowerCase()).filter(Boolean));
  const shown = new Set(list(exclude).map((s) => skillName(s).toLowerCase()).filter(Boolean));
  const field = fieldOf(r);
  const kit = kitFor(target) || kitFor(FIELD_ROLE[field] || '');
  const facts = factsOf(r);
  const certs = list(r.certifications).map((c) => [str(c && c.name), str(c && c.organization)].filter(Boolean).join(', ')).filter(Boolean);
  const profile = [facts.education.join(' '), ...facts.projects.map((p) => [p.name, p.lines.join(' '), p.tools.join(' ')].join(' ')),
    ...facts.experience.map((e) => [e.role, e.lines.join(' ')].join(' ')), ...facts.activities.map((a) => [a.role, a.lines.join(' ')].join(' ')), certs.join(' '), list(r.coursework).join(' ')].join('\n').toLowerCase();
  const cand = new Map();
  const add = (raw, points, why, group) => {
    const name = skillName(raw);
    if (!okName(name)) return;
    const k = name.toLowerCase();
    if (have.has(k) || shown.has(k)) return;
    const c = cand.get(k) || { name, group: group || groupOf(name), why: '', score: 0, order: cand.size };
    c.score += points;
    if (why && (!c.why || points >= 3)) c.why = str(why, 60);
    cand.set(k, c);
  };
  const shownIn = (name) => { const k = name.toLowerCase(); return k.length > 2 && new RegExp('(^|[^a-z0-9+#])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9+#])').test(profile); };
  // 1. tools the student's own entries name (the strongest match)
  facts.projects.forEach((p) => p.tools.forEach((t) => add(t, 4, `used in ${p.name || 'your project'}`)));
  // 2. the role's kit (its core, then its next skills); a kit skill the entries show scores higher
  const kitWhy = kit ? `${(target || kit.label).toLowerCase()} roles ask for it` : '';
  if (kit) {
    kit.core.forEach((n) => add(n, shownIn(n) ? 5 : 3, shownIn(n) ? 'your entries show it' : kitWhy));
    list(kit.more).forEach((n) => add(n, shownIn(n) ? 4 : 1.5, shownIn(n) ? 'your entries show it' : kitWhy));
  }
  // 3. the AI's ideas from the whole profile
  let ai = false;
  if (!noAi) {
    try {
      const out = await askJson(
        'Suggest 15 skills for this student: what the target role needs AND what their degree, experience, projects, certificates and activities show. '
        + 'Short skill names only (1 to 3 words). For each give its group (technical, tools or soft) and a short why (under 8 words, e.g. "used in your Quiz app", "web developer roles need it"). '
        + 'Do not repeat skills they already have. Never invent experience.',
        { targetRole: target, degree: facts.education, experience: facts.experience.map((x) => x.role), projects: facts.projects.map((p) => ({ name: p.name, tools: p.tools, lines: p.lines.slice(0, 2) })), certificates: certs.slice(0, 6), activities: facts.activities.map((a) => a.role).slice(0, 4), current: [...have].slice(0, 30), format: { skills: [{ name: '...', group: 'technical', why: '...' }] } },
        700,
      );
      let got = list(out.skills);
      if (!got.length) got = ['technical', 'tools', 'soft'].flatMap((g) => list(out[g]).map((n) => ({ name: n, group: g })));
      if (got.length === 1 && typeof got[0] === 'string' && got[0].includes(',')) got = got[0].split(',');
      got.forEach((x) => { const n = skillName(x); const g = x && typeof x === 'object' && ['technical', 'tools', 'soft'].includes(x.group) ? x.group : null; add(n, shownIn(n) ? 4 : 2, x && x.why ? x.why : 'fits your profile', g); });
      ai = true;
    } catch (e) {
      log('skills', { failed: 1, kit: kit ? kit.core.length : 0 });
    }
  }
  // 4. common skills for the degree's field: there are always 10+
  (COMMON[field] || COMMON.other).forEach((n) => add(n, shownIn(n) ? 3 : 0.5, shownIn(n) ? 'your entries show it' : 'common for your field'));
  COMMON.other.forEach((n) => add(n, 0.25, 'useful for most jobs'));
  const ranked = [...cand.values()].sort((x, y) => (y.score - x.score) || (x.order - y.order));
  const items = ranked.slice(0, max).map(({ name, group, why }) => ({ name, group, why }));
  const groups = { technical: [], tools: [], soft: [] };
  items.forEach((x) => groups[x.group].push(x.name));
  if (ai) log('skills', { suggestions: items.length, kit: kit ? kit.core.length : 0 });
  return { suggestions: items.map((x) => x.name), items, groups, ai, more: ranked.length > max };
}

module.exports = { bullets, entry, summary, skills, skillName, groupOf, placeholderNumbers, AssistError, TIMEOUT_MS, _setClient: (c) => { client = c; }, model };
