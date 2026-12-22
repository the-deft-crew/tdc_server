// services/resumeMove.js — coach fix: an entry saved in the wrong section is moved (or deleted) by the student, from the
// chat's card buttons or the builder ("move to another section"). Nothing is ever moved automatically: old entries
// stay where they are until the student moves them.
//   moveEntry(doc, field, entryId, to) → { field, entry } (the new one) | { deleted: true }
//     field / to: projects | workExperience (or experience) | activities | volunteering | certifications | awards |
//     education; to "delete" removes it. Every word of the entry is kept (title, place, lines, dates); nothing is added.
'use strict';

const str = (v, max = 600) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);
const FIELD = {
  projects: 'projects', project: 'projects', experience: 'workExperience', workExperience: 'workExperience', activities: 'activities',
  volunteering: 'volunteering', certifications: 'certifications', awards: 'awards', education: 'education',
};
const SECTION = { projects: 'projects', workExperience: 'experience', activities: 'activities', volunteering: 'volunteering', certifications: 'certifications', awards: 'awards', education: 'education' };
const fieldOf = (x) => FIELD[String(x || '')] || null;
const linesIn = (t) => String(t || '').split('\n').map((l) => l.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);

class MoveError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

// what an entry says, whatever its section
function partsOf(field, e) {
  const dates = { startDate: e.startDate, endDate: e.endDate, current: e.current };
  if (field === 'projects') return { title: str(e.name, 120), sub: '', lines: [...list(e.bullets).map((l) => str(l, 400)), ...linesIn(e.description)].filter(Boolean), tools: list(e.technologies).map((t) => str(t, 60)).filter(Boolean), dates };
  if (field === 'workExperience') return { title: str(e.position, 120), sub: str(e.company, 120), lines: [...list(e.achievements).map((l) => str(l, 400)), ...linesIn(e.description)].filter(Boolean), tools: [], dates };
  if (field === 'activities' || field === 'volunteering') return { title: str(e.role, 120), sub: str(e.organisation || e.organization, 120), lines: [...list(e.bullets).map((l) => str(l, 400)), ...linesIn(e.description)].filter(Boolean), tools: [], dates };
  if (field === 'certifications') return { title: str(e.name, 160), sub: str(e.organization, 120), lines: [], tools: [], dates: { startDate: e.issueDate } };
  if (field === 'awards') return { title: str(e.title, 160), sub: str(e.issuer, 120), lines: [str(e.note || e.description, 400)].filter(Boolean), tools: [], dates: { startDate: e.date } };
  if (field === 'education') return { title: str(e.degree || e.fieldOfStudy, 120), sub: str(e.institution, 120), lines: linesIn(e.description), tools: [], dates };
  return { title: '', sub: '', lines: [], tools: [], dates: {} };
}
const keepDates = (d) => Object.fromEntries(Object.entries(d || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''));

function build(to, from, p) {
  const name = p.title || p.sub;
  const draftIfEmpty = (o, key) => (o[key] && (Array.isArray(o[key]) ? o[key].length : str(o[key])) ? o : { ...o, draft: true });
  if (to === 'projects') return draftIfEmpty({ name, description: p.lines.join('\n'), technologies: [...p.tools, ...(from === 'certifications' && p.sub ? [p.sub] : [])], ...keepDates(p.dates) }, 'description');
  if (to === 'workExperience') return draftIfEmpty({ position: from === 'projects' ? '' : p.title, company: from === 'projects' ? p.title : p.sub, achievements: p.lines, ...keepDates(p.dates) }, 'achievements');
  if (to === 'activities' || to === 'volunteering') return draftIfEmpty({ role: from === 'projects' ? '' : p.title, organisation: from === 'projects' ? p.title : p.sub, bullets: p.lines, ...keepDates(p.dates) }, 'bullets');
  if (to === 'certifications') return { name, organization: p.title ? p.sub : '' };
  if (to === 'awards') return { title: name, issuer: p.title ? p.sub : '', ...(p.lines[0] ? { note: p.lines[0] } : {}) };
  if (to === 'education') return { degree: p.title, institution: p.sub, ...(p.lines.length ? { description: p.lines.map((l) => `- ${l}`).join('\n') } : {}), ...keepDates(p.dates) };
  return null;
}

function moveEntry(doc, fieldIn, entryId, toIn) {
  const field = fieldOf(fieldIn);
  if (!field) throw new MoveError(400, 'BAD_FIELD', 'that section can\'t be moved');
  const arr = doc[field];
  const i = list(arr).findIndex((e) => String(e && e._id) === String(entryId));
  if (i < 0) throw new MoveError(404, 'ENTRY_GONE', 'that entry isn\'t on your resume any more');
  const e = arr[i];
  if (toIn === 'delete') { arr.splice(i, 1); if (doc.markModified) doc.markModified(field); return { deleted: true, field }; }
  const to = fieldOf(toIn);
  if (!to) throw new MoveError(400, 'BAD_TARGET', 'pick a section to move it to');
  if (to === field) return { field, entry: e, same: true };
  const p = partsOf(field, e.toObject ? e.toObject() : e);
  const fresh = build(to, field, p);
  if (!fresh || !(str(fresh.name) || str(fresh.position) || str(fresh.company) || str(fresh.role) || str(fresh.organisation) || str(fresh.title) || str(fresh.degree) || str(fresh.institution))) {
    throw new MoveError(400, 'EMPTY', 'that entry has nothing to move');
  }
  arr.splice(i, 1);
  doc[to].push(fresh);
  if (doc.markModified) { doc.markModified(field); doc.markModified(to); }
  return { field: to, entry: doc[to][doc[to].length - 1], from: field };
}

module.exports = { moveEntry, MoveError, fieldOf, partsOf, SECTION };
