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
async function skills({ resume, role, noAi } = {}) {
  const r = resume || {};
  const target = str(role, 100) || targetRoleOf(r);
  const have = new Set(list(r.skills).map((s) => str(typeof s === 'string' ? s : s && s.name).toLowerCase()).filter(Boolean));
  const kit = kitFor(target);
  const fromKit = kit ? kit.core.filter((s) => !have.has(s.toLowerCase())) : [];
  const facts = factsOf(r);
  if (noAi || (!target && !facts.experience.length && !facts.projects.length && !facts.education.length)) return { suggestions: fromKit.slice(0, 12), ai: false };
  let fromAi = [];
  let ai = false;
  try {
    const out = await askJson(
      'Suggest 10 skills that fit this student\'s target role, based on their degree, experience and projects. Short skill names only '
      + '(1 to 3 words), a mix of tools and abilities. Do not repeat skills they already have.',
      { targetRole: target, degree: facts.education, experience: facts.experience.map((x) => x.role), projects: facts.projects.map((p) => ({ name: p.name, tools: p.tools })), current: [...have].slice(0, 30), format: { skills: ['...'] } },
      250,
    );
    fromAi = list(out.skills).map((s) => str(s, 40)).filter((s) => s && s.split(/\s+/).length <= 4 && !have.has(s.toLowerCase()));
    ai = true;
  } catch (e) {
    log('skills', { failed: 1, kit: fromKit.length });
  }
  const seen = new Set();
  const suggestions = fromKit.concat(fromAi).filter((s) => { const k = s.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 12);
  if (ai) log('skills', { suggestions: suggestions.length, kit: fromKit.length });
  return { suggestions, ai };
}

module.exports = { bullets, summary, skills, placeholderNumbers, AssistError, TIMEOUT_MS, _setClient: (c) => { client = c; }, model };
