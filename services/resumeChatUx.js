// services/resumeChatUx.js (feat/coach-v3-ux): what the redesigned coach chat shows around the conversation, built from
// the same V3 quality and gaps (nothing new is scored here):
//   progressOf(st, resume, quality)  { score, label, sections: [{ key, label, status: done | todo | na, step }], question }
//                                    label: 0–39 getting started, 40–59 getting there, 60–79 good, 80+ strong
//   tipsOf(st, resume)               every missing item and recruiter tip, most useful first: { key, entryId, text, why,
//                                    required } ("next best fix" = the first; "fix it" opens the chat on that key)
//   chipsFor(st, resume)             quick replies for the question asked now (typing still works)
//   budgetOf(st)                     the questions before "finish or keep improving": fresher ~8, experienced ~10
//   finishCardOf(st, resume, session, quality, gaps)  the finish screen: score before → after, what was added, the top
//                                    1–2 things still worth doing
'use strict';
const str = (v, max = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);

const friendlyLabel = (score) => (score >= 80 ? 'strong' : score >= 60 ? 'good' : score >= 40 ? 'getting there' : 'getting started');
const budgetOf = (st) => (st && st.track === 'experienced' ? 10 : 8);

const waived = (r, key) => list(r && r.settings && r.settings.waived).includes(key);
function progressOf(st, resume, quality) {
  const Q = require('../utils/resumeQualityV3');
  const r = resume || {};
  const es = Q.entriesOf(r);
  const solid = (sec) => es.some((e) => e.section === sec && e.lines.some(Q.contributionLine));
  const edu = list(r.education)[0];
  const status = (done, na) => (done ? 'done' : na ? 'na' : 'todo');
  const sections = [
    { key: 'role', label: 'role', step: 'summary', status: status(!!Q.targetRoleOf(r)) },
    { key: 'education', label: 'education', step: 'education', status: status(!!(edu && str(edu.institution) && (str(edu.degree) || str(edu.fieldOfStudy)))) },
    { key: 'projects', label: 'projects', step: 'projects', status: status(solid('projects'), waived(r, 'projects')) },
    { key: 'experience', label: 'experience', step: 'experience', status: status(solid('experience') || solid('activities'), waived(r, 'experience')) },
    { key: 'summary', label: 'summary', step: 'summary', status: status(str(r.professionalSummary && r.professionalSummary.summary, 2000).length >= 120) },
  ];
  const score = quality && typeof quality.score === 'number' ? quality.score : 0;
  return { score, label: friendlyLabel(score), sections, question: { n: Math.max(0, Number(st && st.qn) || 0), of: budgetOf(st), extended: !!(st && st.extended) } };
}

function tipsOf(st, resume, strength) {
  const rep = strength || require('./resumeChat').strengthOf(st, resume);
  const seen = new Set();
  return [...list(rep.gaps).filter((g) => g.section !== 'page'), ...list(rep.suggestions).filter((g) => g.section !== 'page')]
    .filter((g) => { const k = `${g.key}:${g.entryId || ''}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((g) => ({ key: g.key, entryId: g.entryId || null, text: str(g.text, 160), why: str(g.why || '', 200), required: !!g.required }));
}

// target roles the role kits know (a chip each); the student can type any other
const ROLE_CHIPS = ['social media marketing intern', 'software engineer intern', 'data analyst intern', 'graphic designer intern', 'business development intern', 'hr intern', 'accounts intern', 'content writer intern'];
const YEAR_CHIPS = (now = new Date()) => { const y = now.getUTCFullYear(); return [`${y - 3} – ${y + 1}`, `${y - 2} – ${y + 2}`, `${y - 1} – ${y + 3}`, `${y} – ${y + 4}`]; };
// feat/coach-guide: the chips a step set itself (role choices, "keep this one", "add now / later", "try again") come
// first; every question also gets "how to write this" (the guide card)
function chipsFor(st, resume) {
  if (!st || st.topic === 'done') return [];
  if (Array.isArray(st.chipsNow) && st.chipsNow.length) return st.chipsNow.slice(0, 6);
  const base = baseChips(st, resume);
  const how = st.v3 && st.topic !== 'finish' && st.phase !== 'keep' && st.phase !== 'keep_summary' && require('./coachGuide').sectionOf(st.topic) ? ['how to write this'] : [];
  return [...base, ...how];
}
function baseChips(st, resume) {
  const t = st.topic; const p = st.phase;
  if (t === 'finish') return ['finish', 'keep improving'];
  if (t === 'target') return ROLE_CHIPS.slice(0, 5);
  if (t === 'education' && p === 'years') return [...YEAR_CHIPS(), 'skip'];
  if (t === 'education' && p === 'study') return ['skip'];
  if (['projects', 'experience', 'activities'].includes(t)) {
    if (p === 'entry') return [t === 'projects' ? "i don't have one" : 'no', 'skip'];
    if (p === 'more') return ['yes', 'no'];
    if (p === 'result' || p === 'tools' || p === 'dates') return ['skip'];
    if (p === 'keep') return [];
    return ['skip'];
  }
  if (t === 'summary') return ['write my summary for me', 'skip'];
  if (t === 'skills' && st.v3) {
    // feat/coach-guide: a quick chip step: the role kit's skills the student hasn't listed (they're asked where they used each)
    if (p === 'skill_suggest' || p === 'skill_regroup') return ['yes', 'skip'];
    let core = [];
    try { const kit = require('../utils/roleKits').kitFor(require('../utils/resumeQualityV3').targetRoleOf(resume || {})); core = kit ? kit.core : []; } catch (e) { core = []; }
    const have = new Set(list(resume && resume.skills).map((x) => str(x && x.name).toLowerCase()));
    return [...core.filter((n) => !have.has(n.toLowerCase())).slice(0, 4), 'skip'];
  }
  return ['skip'];
}

// feat/coach-guide: "what was added" is the resume now minus the resume when the chat began (entries, lines, skills),
// so edits and removals after the chat change it; chats from before this (no baseline) count the chat's cards
const ADDED = [['education', 'education'], ['workExperience', 'experience'], ['projects', 'projects'], ['activities', 'activities'], ['volunteering', 'volunteering'], ['certifications', 'certifications'], ['awards', 'awards'], ['languages', 'languages'], ['bullets', 'lines'], ['skills', 'skills'], ['summary', 'summary']];
const WORTH = ['languages', 'certifications', 'awards'];
function addedOf(st, resume, session) {
  if (st && st.baseline) {
    const now = require('./resumeChat').countsOf(resume || {});
    return ADDED.map(([k, section]) => ({ section, n: Math.max(0, (now[k] || 0) - (st.baseline[k] || 0)) })).filter((x) => x.n > 0);
  }
  const added = {};
  for (const m of list(session && session.messages)) {
    const c = m && m.card;
    if (!c || c.section === 'known' || c.section === 'target') continue;
    added[c.section] = (added[c.section] || 0) + 1;
  }
  return Object.entries(added).map(([section, n]) => ({ section, n }));
}
function finishCardOf(st, resume, session, quality, gaps) {
  const after = quality && typeof quality.score === 'number' ? quality.score : 0;
  const before = typeof (st && st.scoreStart) === 'number' ? st.scoreStart : after;
  const next = tipsOf(st, resume, { gaps: list(gaps), suggestions: [] }).slice(0, 2);
  const G = require('./coachGuide').GUIDES;
  const worthAdding = st && st.v3 ? WORTH.filter((k) => !list(resume && resume[k]).length && !waived(resume, k)).map((k) => ({ key: k, label: G[k].title, why: G[k].why })) : [];
  return { before, after, beforeLabel: friendlyLabel(before), afterLabel: friendlyLabel(after), added: addedOf(st, resume, session), next, worthAdding };
}

module.exports = { friendlyLabel, budgetOf, progressOf, tipsOf, chipsFor, finishCardOf, ROLE_CHIPS };
