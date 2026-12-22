// services/coachAgent/compact.js — feat/coach-agent: what the model sees of the resume and the chat, kept small.
//   refsOf(resume)              → { byRef: { p1: { field, id } }, refOf(field, id) }  short names: p projects, w jobs,
//                                 e education, a activities, v volunteering, c certificates, aw awards (in resume order)
//   compactResume(resume, opts) → a small object: target role, track, which contact details are set (never the values),
//                                 the summary (trimmed), skills, and each entry by ref (title, dates, tech, bullets trimmed)
//   history(messages, summary)  → the last 8 messages as chat turns (the student's original + its English), plus a short
//                                 running summary of the older ones (built from the changes, no AI)
'use strict';
const M = require('../../utils/entryMatch');

const SECTIONS = [['projects', 'p'], ['workExperience', 'w'], ['education', 'e'], ['activities', 'a'], ['volunteering', 'v'], ['certifications', 'c'], ['awards', 'aw']];
const SECTION_NAME = { projects: 'project', workExperience: 'job', education: 'education', activities: 'activity', volunteering: 'volunteering', certifications: 'certificate', awards: 'award' };
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const cut = (s, n) => { const t = str(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function refsOf(resume) {
  const byRef = {}; const back = {};
  for (const [field, p] of SECTIONS) {
    list(resume && resume[field]).forEach((e, i) => {
      const ref = `${p}${i + 1}`;
      const id = e && e._id != null ? String(e._id) : null;
      byRef[ref] = { field, id, index: i };
      if (id) back[`${field}:${id}`] = ref;
    });
  }
  return { byRef, refOf: (field, id) => back[`${field}:${String(id)}`] || null };
}

const month = (d) => { if (!d) return ''; const x = new Date(d); return Number.isNaN(x.getTime()) ? '' : x.toISOString().slice(0, 7); };
function datesOf(field, e) {
  if (field === 'certifications') return month(e.issueDate);
  if (field === 'awards') return month(e.date);
  const s = month(e.startDate); const end = e.current ? 'present' : month(e.endDate);
  return s || end ? `${s || '?'} – ${end || '?'}` : '';
}

function entryOf(field, e) {
  const x = e || {};
  const o = { title: cut(M.titleOf(field, x), 80) || '(no name)', type: SECTION_NAME[field] };
  const d = datesOf(field, x); o.dates = d || 'none';
  if (field === 'projects') { const t = M.techOf(x); if (t.length) o.tech = t.slice(0, 10); if (str(x.url)) o.link = cut(x.url, 60); }
  if (field === 'education') { if (str(x.fieldOfStudy)) o.field = cut(x.fieldOfStudy, 60); if (x.gpa != null || str(x.grade)) o.grade = 'set'; }
  if (field === 'workExperience' && str(x.location)) o.location = cut(x.location, 40);
  const lines = M.linesOfEntry(field, x);
  if (lines.length) o.bullets = lines.slice(0, 6).map((l) => cut(l, 110));
  if (x.draft) o.draft = true;
  if (x.needsFix) o.needsFix = true;
  return o;
}

function compactResume(resume, { working, track } = {}) {
  const r = resume || {};
  const pi = r.personalInfo || {};
  const { byRef } = refsOf(r);
  const entries = {};
  for (const [ref, { field, index }] of Object.entries(byRef)) entries[ref] = entryOf(field, r[field][index]);
  const set = (v) => (str(v) ? 'set' : 'missing');
  return {
    target_role: cut((r.targetJob && r.targetJob.jobTitle) || r.targetRole, 80) || 'not set',
    track: track || (r.settings && r.settings.track) || (list(r.workExperience).length ? 'experienced' : 'fresher'),
    contact: { name: set(pi.firstName), email: set(pi.email), phone: set(pi.phone), city: set(pi.city || pi.location), linkedin: set(pi.linkedin), github: set(pi.github), portfolio: set(pi.portfolio) },
    summary: cut(r.professionalSummary && r.professionalSummary.summary, 240) || 'none',
    skills: list(r.skills).map((s) => str(s && (s.name || s))).filter(Boolean).slice(0, 40),
    languages: list(r.languages).map((l) => str(l && l.name)).filter(Boolean),
    entries,
    working_entry: working || 'none',
  };
}

// the last 8 messages; older ones are only in the running summary
const KEEP = 8;
function history(messages, summary) {
  const all = list(messages).filter((m) => m && m.agent && str(m.text));
  const recent = all.slice(-KEEP);
  const out = recent.map((m) => (m.from === 'me'
    ? { role: 'user', content: m.english && str(m.english) !== str(m.text) ? `${cut(m.text, 700)}\n(English: ${cut(m.english, 700)})` : cut(m.text, 900) }
    : { role: 'assistant', content: cut(m.text, 500) }));
  return { messages: out, summary: all.length > KEEP && str(summary) ? cut(summary, 700) : '' };
}

// the running summary: the turn's change labels appended, oldest dropped past 700 characters
function addToSummary(summary, labels) {
  const add = list(labels).filter(Boolean).join('; ');
  if (!add) return str(summary);
  const s = str(summary) ? `${str(summary)}; ${add}` : add;
  return s.length > 700 ? s.slice(s.length - 700).replace(/^[^;]*;\s*/, '') : s;
}

module.exports = { refsOf, compactResume, history, addToSummary, entryOf, datesOf, SECTIONS, SECTION_NAME, KEEP };
