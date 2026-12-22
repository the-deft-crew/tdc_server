// utils/entryMatch.js (coach polish): one file, the same on the server and in the app (app/src/utils/entryMatch.js).
// Finds the same entry told twice, merges two entries, reads an entry's lines, tidies names and checks technologies.
//   titleOf(field, e)                     → the entry's name ("Legalsahulat", "tdc company, Intern")
//   findMatch(field, list, entry, skipId) → the entry already there that is the same one (or null)
//   duplicatesOf(resume)                  → [{ field, ids: [a, b], title }] (pairs of the same entry)
//   mergeInto(field, keep, other)         → keep + other's details and lines (exact repeats removed)
//   linesOfEntry(field, e)                → the entry's lines (a project's bullets, else its description's lines)
//   withLines(field, e, lines)            → the fields to set: bullets / achievements, and a project's description mirror
//   properCase(text)                      → "tdc company" → "tdc Company"; acronyms and brands as typed
//   lowercaseName(text)                   → true when a name was typed all in small letters
//   techOf(project)                       → its technologies without the project's own name ("Raftar", "raftar app")
'use strict';

const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const norm = (s) => str(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
const squash = (s) => norm(s).replace(/\s+/g, '');
const BULLET_MARK = /^\s*(?:[-•*▪◦]|\d+[.)])\s*/;

const LINE_KEY = { workExperience: 'achievements', experience: 'achievements', projects: 'bullets', activities: 'bullets', volunteering: 'bullets', education: 'achievements' };
const FIELD = { experience: 'workExperience' };
const fieldOf = (f) => FIELD[f] || f;

function titleOf(field, e) {
  const x = e || {};
  switch (fieldOf(field)) {
    case 'projects': return str(x.name);
    case 'workExperience': return [str(x.company), str(x.position)].filter(Boolean).join(', ');
    case 'activities': case 'volunteering': return [str(x.organisation), str(x.role)].filter(Boolean).join(', ');
    case 'certifications': return str(x.name);
    case 'awards': return str(x.title);
    case 'education': return [str(x.institution), str(x.degree)].filter(Boolean).join(', ');
    default: return str(x.name || x.title);
  }
}
// the part that names the entry (a project's name, a job's company, a society's name)
function keyOf(field, e) {
  const x = e || {};
  switch (fieldOf(field)) {
    case 'projects': return str(x.name);
    case 'workExperience': return str(x.company) || str(x.position);
    case 'activities': case 'volunteering': return str(x.organisation) || str(x.role);
    case 'education': return str(x.institution) || str(x.degree);
    case 'awards': return str(x.title);
    default: return str(x.name);
  }
}

const STOP = new Set(['the', 'a', 'an', 'of', 'for', 'and', 'my', 'app', 'application', 'website', 'web', 'project', 'system', 'at', 'in']);
const words = (s) => norm(s).split(' ').filter((w) => w && !STOP.has(w));

// the same name: equal once spaces and case go ("Legal Sahulat" = "legalsahulat"), one inside the other
// ("Raftar" / "Raftar app"), or most of the meaningful words shared
function sameName(a, b) {
  const x = squash(a); const y = squash(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y; const long = short === x ? y : x;
  // "raftar" / "raftarapplication"; never a bare generic word ("website" / "website redesign")
  if (short.length >= 4 && long.indexOf(short) === 0 && words(short === x ? a : b).length) return true;
  const wa = words(a); const wb = words(b);
  if (!wa.length || !wb.length) return false;
  const common = wa.filter((w) => wb.indexOf(w) >= 0).length;
  return common >= 1 && common / Math.min(wa.length, wb.length) >= 0.99 && common / Math.max(wa.length, wb.length) >= 0.5;
}

function findMatch(field, items, entry, skipId) {
  const f = fieldOf(field);
  const k = keyOf(f, entry);
  if (!k) return null;
  return list(items).find((x) => {
    if (!x || (skipId != null && String(x._id) === String(skipId)) || x === entry) return false;
    if (!sameName(keyOf(f, x), k)) return false;
    // a job / society: a different role at the same place is a different entry only when both roles are named
    if (f === 'workExperience' || f === 'activities' || f === 'volunteering') {
      const r1 = norm(f === 'workExperience' ? x.position : x.role); const r2 = norm(f === 'workExperience' ? entry.position : entry.role);
      if (r1 && r2 && !sameName(r1, r2)) return false;
    }
    if (f === 'education') { const d1 = norm(x.degree); const d2 = norm(entry.degree); if (d1 && d2 && !sameName(d1, d2)) return false; }
    return true;
  }) || null;
}

const DUP_FIELDS = ['projects', 'workExperience', 'activities', 'volunteering', 'certifications', 'awards', 'education'];
function duplicatesOf(resume) {
  const out = [];
  const r = resume || {};
  for (const f of DUP_FIELDS) {
    const items = list(r[f]).filter(Boolean);
    const used = new Set();
    items.forEach((a, i) => {
      if (used.has(i)) return;
      for (let j = i + 1; j < items.length; j += 1) {
        if (used.has(j)) continue;
        if (findMatch(f, [items[j]], a)) { used.add(j); out.push({ field: f, ids: [a._id ? String(a._id) : null, items[j]._id ? String(items[j]._id) : null], title: keyOf(f, a) || titleOf(f, a) }); break; }
      }
    });
  }
  return out;
}

// an entry's lines: its list (bullets / achievements) and its description's lines, exact repeats once
function linesOfEntry(field, e) {
  const x = e || {};
  const key = LINE_KEY[fieldOf(field)] || 'bullets';
  const out = [];
  const seen = new Set();
  const add = (l) => { const t = str(String(l || '').replace(BULLET_MARK, '')); const n = norm(t); if (t && n && !seen.has(n)) { seen.add(n); out.push(t); } };
  list(x[key]).forEach(add);
  str(x.description).split(/\n+/).forEach(add);
  return out;
}
// the fields that hold these lines: a project keeps its description in step for older apps
function withLines(field, e, lines) {
  const f = fieldOf(field);
  const ls = list(lines).map((l) => str(l)).filter(Boolean);
  const key = LINE_KEY[f] || 'bullets';
  if (f === 'projects') return { bullets: ls, description: ls.join('\n') };
  if (f === 'education') return { description: ls.join('\n') };
  return { [key]: ls, description: '' };
}

function mergeInto(field, keep, other) {
  const f = fieldOf(field);
  const a = { ...(keep || {}) }; const b = other || {};
  for (const k of Object.keys(b)) {
    if (k === '_id' || k === 'id' || k === 'bullets' || k === 'achievements' || k === 'description' || k === 'technologies' || k === 'needsFix' || k === 'draft') continue;
    const v = b[k];
    if ((a[k] == null || a[k] === '' || (Array.isArray(a[k]) && !a[k].length)) && v != null && v !== '') a[k] = v;
  }
  const lines = linesOfEntry(f, a);
  const seen = new Set(lines.map(norm));
  linesOfEntry(f, b).forEach((l) => { const n = norm(l); if (!seen.has(n)) { seen.add(n); lines.push(l); } });
  Object.assign(a, withLines(f, a, lines));
  if (f === 'projects' || list(a.technologies).length || list(b.technologies).length) {
    const t = []; const ts = new Set();
    list(a.technologies).concat(list(b.technologies)).forEach((x) => { const n = norm(x); if (n && !ts.has(n)) { ts.add(n); t.push(str(x)); } });
    if (t.length || f === 'projects') a.technologies = t;
  }
  if (a.needsFix && !(b.needsFix)) a.needsFix = !!(a.needsFix && linesOfEntry(f, keep).length >= lines.length);
  if (a.draft && lines.length) a.draft = undefined;
  return a;
}

// names: each small-letter word gets a capital; acronyms (no vowel: tdc, mba), brands, words with digits or capitals
// already, and short joining words stay as typed
const KEEP = new Set(['tdc', 'iphone', 'ios', 'ebay', 'npm', 'mern', 'mean', 'php', 'sql', 'api', 'apis', 'ui', 'ux', 'ai', 'ml', 'hr', 'it', 'qa', 'seo', 'rag', 'llm']);
const SMALL = new Set(['of', 'and', 'at', 'the', 'in', 'for', 'to', 'on', 'with', 'a', 'an', 'by', 'from', 'or']);
function properCase(text) {
  const s = str(text);
  if (!s || /[A-Z]/.test(s)) return s; // typed with capitals already ("Library app", "tdc Company"): kept as typed
  let first = true;
  return s.replace(/[A-Za-z][A-Za-z0-9'’.-]*/g, (w) => {
    const lower = w.toLowerCase();
    const wasFirst = first; first = false;
    if (w !== lower) return w; // has a capital already: as typed
    if (KEEP.has(lower.replace(/[.'’-]/g, '')) || /\d/.test(w) || !/[aeiouy]/.test(lower)) return w;
    if (!wasFirst && SMALL.has(lower)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  });
}
// only a name typed all in lowercase ("tdc company"); sentence case ("Food drive") is fine on a resume
const lowercaseName = (text) => { const s = str(text); return !!s && /[a-z]/.test(s) && !/[A-Z]/.test(s) && properCase(s) !== s; };

// a project's technologies, without any that is the project itself ("Raftar", "raftar application")
function techOf(p) {
  const name = squash(p && p.name);

  return list(p && p.technologies).map((t) => str(typeof t === 'string' ? t : t && t.name)).filter(Boolean).filter((t) => {
    const x = squash(t);
    if (!x) return false;
    return !(name && (x === name || x.indexOf(name) >= 0));
  });
}

module.exports = { titleOf, keyOf, sameName, findMatch, duplicatesOf, linesOfEntry, withLines, mergeInto, properCase, lowercaseName, techOf, norm, LINE_KEY, DUP_FIELDS };
