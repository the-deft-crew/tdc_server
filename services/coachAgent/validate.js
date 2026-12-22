// services/coachAgent/validate.js — feat/coach-agent: the checks every tool call passes before it touches the resume.
//   bulletIssues(line, support)  → reasons a bullet can't be saved: not English, first person, no action verb at the
//                                  start, "responsible for", too long, or a fact the student never said (factsOk:
//                                  numbers, names, tools, links, results)
//   supported(value, support)    → was this name / tool / link said by the student (or already on the resume)?
//   dateOf(text)                 → { date: ISO } | { current: true } | null   ("2024", "2024-03", "Mar 2024", "present")
//   yearSaid(text, support)      → the year is in what the student said
//   gradeAsked(turnText)         → the student is talking about a grade now (the only time one may be added)
// Rejections are named only (rule codes); no student text is logged.
'use strict';
const M = require('../../utils/entryMatch');
const { factsOk, latinDigits } = require('../resumeFactGuard');
const { englishText } = require('./lang');

const VERBS = new Set(['achieved', 'analysed', 'analyzed', 'arranged', 'assisted', 'built', 'coached', 'collaborated', 'collected', 'completed', 'conducted', 'coordinated', 'created', 'delivered', 'designed', 'developed', 'drafted', 'edited', 'engaged', 'established', 'evaluated', 'executed', 'facilitated', 'founded', 'gathered', 'guided', 'handled', 'helped', 'hosted', 'identified', 'implemented', 'improved', 'increased', 'initiated', 'integrated', 'introduced', 'launched', 'led', 'maintained', 'managed', 'marketed', 'mentored', 'monitored', 'negotiated', 'operated', 'organised', 'organized', 'planned', 'prepared', 'presented', 'produced', 'programmed', 'promoted', 'raised', 'recruited', 'represented', 'researched', 'resolved', 'reviewed', 'ran', 'scheduled', 'served', 'set', 'sold', 'solved', 'started', 'streamlined', 'supervised', 'supported', 'taught', 'tested', 'trained', 'translated', 'tutored', 'volunteered', 'won', 'wrote', 'made', 'drew', 'gave', 'kept', 'took', 'cut', 'grew', 'shipped', 'deployed', 'automated', 'optimised', 'optimized', 'configured', 'debugged', 'documented', 'connected', 'added', 'used', 'worked', 'taught', 'cooked', 'cleaned', 'drove', 'packed', 'donated', 'captained', 'competed', 'debated', 'directed', 'co-founded', 'co-led', 'co-organised', 'co-organized', 'enabled', 'secured', 'reduced', 'boosted', 'generated', 'earned', 'awarded', 'ranked', 'placed', 'answered', 'assembled', 'audited', 'authored', 'compiled', 'contributed', 'crafted', 'curated', 'defined', 'demonstrated', 'distributed', 'drove', 'expanded', 'fixed', 'formatted', 'hired', 'illustrated', 'installed', 'interviewed', 'migrated', 'modelled', 'modeled', 'moderated', 'painted', 'photographed', 'processed', 'published', 'rebuilt', 'redesigned', 'refactored', 'replaced', 'restored', 'scaled', 'scraped', 'shot', 'sourced', 'standardised', 'styled', 'surveyed', 'tracked', 'trained', 'updated', 'upgraded', 'wired']);

const FIRST_PERSON = /(^|[^a-z])(i|me|my|mine|i'm|i've|we|our)([^a-z]|$)/i;
const RESPONSIBLE = /\bresponsible for\b/i;
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const squash = (s) => M.norm(s).replace(/\s+/g, '');

const actionVerb = (line) => {
  const w = str(line).split(/\s+/)[0] || '';
  const lower = w.toLowerCase().replace(/[^a-z-]/g, '');
  if (!/^[A-Z]/.test(w)) return false;
  return VERBS.has(lower) || (/ed$/.test(lower) && lower.length > 4);
};

function supportText(support) {
  return latinDigits([...list(support.originals), ...list(support.facts)].map(str).join('\n'));
}

function bulletIssues(line, support) {
  const t = str(line);
  const why = [];
  if (!t) return ['empty'];
  if (!englishText(t)) why.push('not_english');
  if (t.length > 220) why.push('too_long');
  if (FIRST_PERSON.test(t.replace(/\bI\.T\.?\b/g, ''))) why.push('first_person');
  if (RESPONSIBLE.test(t)) why.push('responsible_for');
  if (!actionVerb(t)) why.push('no_action_verb');
  const f = factsOk(t, { originals: list(support.originals), facts: list(support.facts) });
  for (const w of f.why) if (w !== 'first_person' && !why.includes(w)) why.push(w);
  return why;
}

// a name / tool / link the student said: inside their words once spaces and case go, or each long word of it there
function supported(value, support) {
  const v = str(value);
  if (!v) return true;
  const all = supportText(support);
  const hay = squash(all);
  const key = squash(v).replace(/(?:js|app|application|website)$/, '');
  if (key && hay.includes(key)) return true;
  const words = M.norm(v).split(' ').filter((w) => w.length >= 3 && !['the', 'and', 'for', 'app', 'website', 'company', 'project', 'system', 'limited', 'ltd', 'pvt', 'private'].includes(w));
  const normAll = ` ${M.norm(all)} `;
  return words.length > 0 && words.every((w) => normAll.includes(` ${w} `) || normAll.includes(` ${w}s `) || hay.includes(w));
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function dateOf(text) {
  const t = str(latinDigits(text)).toLowerCase();
  if (!t) return null;
  if (/^(present|now|current|ongoing|till now|today)$/.test(t)) return { current: true };
  let m = t.match(/^(\d{4})(?:[-/.](\d{1,2}))?$/);
  if (m) { const y = Number(m[1]); const mo = m[2] ? Number(m[2]) : 1; if (y >= 1970 && y <= 2035 && mo >= 1 && mo <= 12) return { date: new Date(Date.UTC(y, mo - 1, 1)).toISOString(), year: y }; return null; }
  m = t.match(/^([a-z]{3,9})\.?\s+(\d{4})$/);
  if (m && MONTHS[m[1].slice(0, m[1] === 'sept' ? 4 : 3)]) { const y = Number(m[2]); if (y >= 1970 && y <= 2035) return { date: new Date(Date.UTC(y, MONTHS[m[1].slice(0, 3)] - 1, 1)).toISOString(), year: y }; }
  return null;
}
const yearSaid = (year, support) => {
  const all = supportText(support);
  const y = String(year);
  return all.includes(y) || all.includes(`'${y.slice(2)}`);
};

const GRADE_WORDS = /\b(?:cgpa|gpa|grade|grades|percentage|marks|division|percent|%)|\d\.\d{1,2}\b/i;
const gradeAsked = (turnText) => GRADE_WORDS.test(latinDigits(turnText));

module.exports = { bulletIssues, supported, dateOf, yearSaid, gradeAsked, actionVerb, VERBS, englishText, str, list, squash };
