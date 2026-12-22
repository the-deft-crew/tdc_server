// services/resumeTidy.js (coach polish): the one-tap fixes that change the resume without AI.
//   mergePair(doc, field, ids)  "Legalsahulat appears twice → merge": the first keeps its place and gets the second's
//                               details and lines (exact repeats once); the second is removed
//   tidyCase(doc)               "write 2 names with capitals": company / job title / project / society / institute names
//                               typed in small letters get capitals (acronyms and brands like tdc stay as typed)
// Nothing is merged or changed by itself: only when the student taps the fix.
'use strict';

const M = require('../utils/entryMatch');

class TidyError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const list = (v) => (Array.isArray(v) ? v : []);
const plainOf = (e) => (e && typeof e.toObject === 'function' ? e.toObject() : { ...(e || {}) });

function mergePair(doc, fieldIn, ids) {
  const field = fieldIn === 'experience' ? 'workExperience' : fieldIn;
  if (M.DUP_FIELDS.indexOf(field) < 0) throw new TidyError(400, 'BAD_FIELD', 'that section can\'t be merged');
  const [a, b] = list(ids).map(String);
  const arr = doc[field];
  const ia = list(arr).findIndex((e) => e && String(e._id) === a);
  const ib = list(arr).findIndex((e) => e && String(e._id) === b);
  if (ia < 0 || ib < 0 || ia === ib) throw new TidyError(404, 'ENTRY_GONE', 'one of those entries isn\'t on your resume any more');
  const keep = arr[ia];
  const merged = M.mergeInto(field, plainOf(keep), plainOf(arr[ib]));
  for (const k of Object.keys(merged)) if (k !== '_id' && k !== 'id') keep[k] = merged[k];
  arr.splice(ib, 1);
  if (doc.markModified) doc.markModified(field);
  return { field, entryId: String(keep._id) };
}

const NAME_FIELDS = { workExperience: ['company', 'position'], projects: ['name'], activities: ['organisation', 'role'], volunteering: ['organisation', 'role'], education: ['institution', 'degree'] };
function tidyCase(doc) {
  let changed = 0;
  for (const field of Object.keys(NAME_FIELDS)) {
    list(doc[field]).forEach((e) => {
      if (!e) return;
      NAME_FIELDS[field].forEach((k) => {
        if (M.lowercaseName(e[k])) { e[k] = M.properCase(e[k]); changed += 1; }
      });
    });
    if (doc.markModified) doc.markModified(field);
  }
  return { changed };
}

module.exports = { mergePair, tidyCase, TidyError };
