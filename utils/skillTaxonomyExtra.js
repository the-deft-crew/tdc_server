// utils/skillTaxonomyExtra.js — feat/resume-standard (coach chat v2, batch 1): skills the shared list (utils/skillTaxonomy.js)
// doesn't have yet. SERVER ONLY for now: utils/skillTaxonomy.js is shared with the app byte for byte (a test checks the
// copies are identical), so these lines move into it in the same batch that updates the app's copy.
//   Already in the shared list (not repeated here): Presentation Skills, Interpersonal Skills, Attention to Detail.
//   Same format as the shared list: name | group | aliases (comma) | roles (comma)
//   matchAny(text) → the shared matchSkill first, then these (exact / alias / squeezed, then a close spelling)
'use strict';
const T = require('./skillTaxonomy');

const RAW = `
Delegation|soft|delegating,task delegation,delegation skills|biz,hr,swe,smm
Coordination|soft|coordinating,team coordination,coordination skills|biz,hr,smm,sales
Working Under Pressure|soft|work under pressure,working under deadlines,pressure handling,performing under pressure,handling pressure|smm,biz,swe,design,hr,sales,support
Verbal Communication|soft|oral communication,spoken communication,verbal skills|biz,hr,sales,support,teach
Peer Tutoring|soft|peer teaching,tutoring classmates,peer mentoring|teach
`;

const SKILLS = RAW.trim().split('\n').map((line) => {
  const [name, group, aliases, roles] = line.split('|');
  return { name, group, stored: T.STORED[group], aliases: (aliases || '').split(',').map((a) => a.trim()).filter(Boolean), roles: (roles || '').split(',').filter(Boolean) };
});
const BY_KEY = new Map();
for (const s of SKILLS) for (const k of [s.name, ...s.aliases]) { const key = T.norm(k); if (!BY_KEY.has(key)) BY_KEY.set(key, s); }

function matchExtra(text) {
  const key = T.norm(text);
  if (!key) return { kind: 'none' };
  if (BY_KEY.has(key)) return { kind: 'exact', skill: BY_KEY.get(key) };
  const squeezed = key.replace(/[\s-]+/g, '');
  for (const [k, s] of BY_KEY) if (k.replace(/[\s-]+/g, '') === squeezed) return { kind: 'exact', skill: s };
  return { kind: 'none' };
}

/** the shared list first; an extra skill wins over a "close" guess of the shared list */
function matchAny(text) {
  const shared = T.matchSkill(text);
  if (shared.kind === 'exact') return shared;
  const extra = matchExtra(text);
  if (extra.kind === 'exact') return extra;
  return shared;
}

module.exports = { SKILLS, matchAny, matchExtra };
