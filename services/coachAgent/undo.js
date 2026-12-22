// services/coachAgent/undo.js — feat/coach-agent: undo one turn's changes (the changes card's Undo).
//   undoSteps(resume, steps, { force }) → { resume, conflicts, undone }
// Each step holds only what it touched: an entry before / after (or a field such as the summary or skills). An entry is
// put back only while it still looks the way the coach left it (same title, lines, dates, tech, link, grade); if the
// student changed it since, the undo stops with a conflict ("this was changed after; undo anyway?") and nothing changes,
// unless force. Plain objects only (no DB).
'use strict';
const { sigOf, clone } = require('./tools');

const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
function setPath(o, p, v) { const ks = p.split('.'); let x = o; ks.slice(0, -1).forEach((k) => { if (x[k] == null || typeof x[k] !== 'object') x[k] = {}; x = x[k]; }); x[ks[ks.length - 1]] = clone(v); }
const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
const norm = (v) => JSON.parse(JSON.stringify(v == null ? null : v));
// the saved copy has defaults the coach's copy didn't (ids, empty fields): skills compare by name, contact by the keys set
function looksSame(path, now, after) {
  if (path === 'skills') return same((now || []).map((x) => String((x && x.name) || '').toLowerCase()), (after || []).map((x) => String((x && x.name) || '').toLowerCase()));
  if (after && typeof after === 'object' && !Array.isArray(after)) return Object.keys(after).every((k) => same((now || {})[k] == null || (now || {})[k] === '' ? null : (now || {})[k], after[k] === '' ? null : after[k]));
  return same(now === '' ? null : now, after === '' ? null : after);
}

function undoSteps(resume, steps, { force } = {}) {
  const r = clone(resume) || {};
  let conflicts = 0; let undone = 0;
  for (const s of [...steps].reverse()) {
    if (s.entryId) {
      const arr = Array.isArray(r[s.field]) ? r[s.field] : (r[s.field] = []);
      const i = arr.findIndex((e) => e && String(e._id) === String(s.entryId));
      if (!s.before) { // added: take it away
        if (i < 0) continue;
        if (!force && sigOf(s.field, arr[i]) !== s.sig) { conflicts += 1; continue; }
        arr.splice(i, 1); undone += 1;
      } else if (!s.after) { // deleted / moved away: put it back where it was
        if (i >= 0) continue;
        arr.splice(Math.min(Number(s.index) || 0, arr.length), 0, clone(s.before)); undone += 1;
      } else {
        if (i < 0) { conflicts += 1; continue; }
        if (!force && sigOf(s.field, arr[i]) !== s.sig) { conflicts += 1; continue; }
        arr[i] = clone(s.before); undone += 1;
      }
    } else if (s.path) {
      const now = norm(getPath(r, s.path));
      if (!force && !looksSame(s.path, now, norm(s.after))) { conflicts += 1; continue; }
      setPath(r, s.path, s.before);
      if (s.path === 'targetJob.jobTitle') r.targetRole = s.before || '';
      undone += 1;
    }
  }
  if (conflicts && !force) return { resume: clone(resume), conflicts, undone: 0 }; // all or nothing
  return { resume: r, conflicts, undone };
}

module.exports = { undoSteps };
