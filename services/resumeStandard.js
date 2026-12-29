// services/resumeStandard.js — feat/resume-standard (coach chat v2, batch 1; flag coachChatV2, default off):
// the resume-standard check. The chat may be casual; the resume never is.
//
//   check(patch, resume, opts) → { ok, fixed, errors, warnings, fixes, suggestion }
//     patch: { skills?: [...] (the whole list), addSkills?: [...], summary?: text,
//              entries?: [{ field, entryId?, lines?: [...], title?: text }] }
//     resume: the resume as it is now (plain object): duplicates and the skill cap are judged against it
//     opts:   { source: "coach" | "builder", support?: { originals, facts }, language?: true }
//     fixed:  the patch after the safe fixes (canonical skill names in Title Case, duplicates gone, emoji gone,
//             spaces tidied, exact repeated lines gone). errors: [{ rule, field, index?, entryId?, detail? }].
//     ok = no errors. A caller saves `fixed` only when ok; nothing here saves anything.
//   Rules:
//     every text   not_english (another script) · roman_urdu · slang · chat_text · emoji (fixed: removed)
//     skills       canonical name from the skill list (+ utils/skillTaxonomyExtra), Title Case, duplicates by case,
//                  spacing, hyphen, alias and synonym ("Teamwork" = "Team Work" = "Team-work" = "team player")
//                  (fixed: dropped), skill_not_a_name (a sentence, a time, Roman Urdu), too_many_skills (over 15:
//                  suggestion { action: "replace_weakest", remove, add }; never dropped silently)
//     lines        no_action_verb (past tense; present tense for a current role), first_person, responsible_for,
//                  too_long (over 30 words or 220 characters), invented_fact (a number / name / tool the student
//                  didn't say: only with opts.support), near_duplicate (another line of the same entry says the same)
//     For the coach every rule is an error. For the builder (the student's own typing) the line-style rules and
//     near_duplicate are warnings: language, slang, chat text and the skill rules stay errors.
//
//   guardDoc(doc) — models/Resume.js, before each save (after the English guard, which owns translation):
//     enforce: doc.$locals.resumeStandard = enforceOn(doc, source) was called right after loading (coachChatV2 on):
//       only what this save adds is judged (an old line or skill never blocks a save); fixes applied; an error
//       → StandardError 422 RESUME_STANDARD, nothing saved.
//     otherwise (flag off, every student today): observe only. Nothing changes, nothing is thrown; the rule names
//       that would have failed are counted in one log line. No resume text is ever logged.
'use strict';
const E = require('../utils/resumeEnglish');
const M = require('../utils/entryMatch');
const X = require('../utils/skillTaxonomyExtra');
const T = require('../utils/skillTaxonomy');
const { SYNONYM_MAP } = require('../utils/skillNormalizer');
const V = require('./coachAgent/validate');
const { factsOk } = require('./resumeFactGuard');

const MAX_SKILLS = 15;
const MAX_WORDS = 30;
const MAX_CHARS = 220;
const LINE_FIELDS = ['workExperience', 'projects', 'activities', 'volunteering'];
const TITLE_OF = { workExperience: 'position', projects: 'name', activities: 'role', volunteering: 'role' };
const SECTIONS = ['skills', 'professionalSummary', ...LINE_FIELDS];
const BUILDER_WARN = new Set(['no_action_verb', 'first_person', 'responsible_for', 'too_long', 'near_duplicate', 'invented_fact', 'skill_spelling']);

const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();

// ---------- text ----------
// emoji and pictographs (© ® ™ are kept: brand marks), with their joiners and variation selectors
const EMOJI = /(?![©®™])[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]|[\u200D\uFE0E\uFE0F\u20E3]/gu;
const hasEmoji = (t) => { EMOJI.lastIndex = 0; const r = EMOJI.test(t); EMOJI.lastIndex = 0; return r; };
const stripEmoji = (t) => str(String(t || '').replace(EMOJI, ' '));

// chat words, whole words (case-insensitive) — not words with a resume meaning ("R", "Go", "cool" in "cooling")
const SLANG = new Set(['bro', 'bruh', 'dude', 'yaar', 'yar', 'bhai', 'bhaiya', 'lol', 'lmao', 'rofl', 'omg', 'wtf', 'btw', 'idk', 'imo', 'imho', 'tbh', 'ngl', 'fyi', 'haha', 'hahaha', 'hehe', 'plz', 'pls', 'thx', 'thnx', 'gonna', 'wanna', 'gotta', 'kinda', 'sorta', 'ya', 'yeah', 'yep', 'nope', 'ok', 'okay', 'acha', 'theek', 'jani', 'xd', 'asap']);
const SLANG_CASED = /(^|[^A-Za-z])(u|ur)(?=$|[^A-Za-z])/; // "u", "ur" written as words in small letters
const CHAT = [
  /^\s*(hi|hello|hey|salam|assalam\w*|aoa)(\s*[,!.]|\s*$|\s+(there|everyone|all|sir|madam|guys)\b)/i,
  /\?/,                               // a question
  /!{2,}|\.{3,}|…/,                   // "!!", "..."
  /\b(hire me|thank you|thanks|please|contact me|dm me|inbox me)\b/i,
  /([a-z])\1\1/,                      // "sooo", "yesss" (small letters only: "III", "www." are fine)
];
const isChat = (t) => !/\bwww\.|https?:/.test(t) && CHAT.some((re) => re.test(t));
const isSlang = (t) => {
  const words = String(t || '').toLowerCase().match(/[a-z']+/g) || [];
  return words.some((w) => SLANG.has(w)) || SLANG_CASED.test(String(t || ''));
};

// short Roman Urdu the shared check (utils/resumeEnglish, made for whole lines) can miss: "mai hi deti hoon",
// "sbko mai hi samjhata hoon". Only words that are not also English words ("main", "hi", "par" are left out).
const RU_WORDS = new Set(['mai', 'mein', 'hoon', 'hun', 'hai', 'hain', 'tha', 'thay', 'thi', 'ki', 'ke', 'ko', 'se', 'ne', 'pe', 'aur', 'bhi', 'kia', 'kiya', 'karta', 'karti', 'krta', 'krti', 'deti', 'deta', 'sab', 'sbko', 'sbka', 'sabko', 'mene', 'maine', 'hum', 'wo', 'yeh', 'nahi', 'liye', 'wala', 'wali', 'kaam', 'theek', 'diya', 'banaya', 'banai', 'hota', 'hoti', 'samjhata', 'samjhati', 'bithaya', 'baant', 'jora', 'peeche', 'bhaga', 'rhi', 'rha', 'raha', 'rahi', 'kon', 'kaun']);
const shortRomanUrdu = (s) => (String(s || '').toLowerCase().match(/[a-z]+/g) || []).filter((w) => RU_WORDS.has(w)).length >= 2;

/** the rules every resume text passes; → [rule, ...] */
function textIssues(t, { language = true } = {}) {
  const s = str(t);
  if (!s) return [];
  const why = [];
  if (language && E.nonLatin(s)) why.push('not_english');
  else if (language && (E.romanUrdu(s) || shortRomanUrdu(s))) why.push('roman_urdu');
  if (isSlang(s)) why.push('slang');
  if (isChat(s)) why.push('chat_text');
  return why;
}

// ---------- skills ----------
const skillKey = (name) => {
  const m = matchName(name);
  return m.canonical ? `k:${m.canonical.toLowerCase()}` : `n:${T.norm(String(name || '').replace(/[-_/]+/g, ' ')).replace(/\s+/g, '')}`;
};
const SMALL = new Set(['and', 'or', 'of', 'to', 'in', 'on', 'for', 'the', 'a', 'an', 'with', 'at', 'by']);
function titleCase(name) {
  const s = str(name);
  if (/[A-Z]/.test(s.slice(1)) || /[A-Z]{2}/.test(s)) return s; // "iOS", "Node.js", "SEO": as typed
  return s.split(' ').map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}
// → { canonical, group, kind: "exact" | "synonym" | "close" | "none", close? }
function matchName(name) {
  const plain = str(String(name || '').replace(/[-_]+/g, ' '));
  if (!plain) return { kind: 'none' };
  const m = X.matchAny(plain);
  if (m.kind === 'exact') return { kind: 'exact', canonical: m.skill.name, group: m.skill.stored };
  const syn = SYNONYM_MAP[String(name || '').toLowerCase().replace(/\s+/g, ' ').trim()] || SYNONYM_MAP[plain.toLowerCase()];
  if (syn) {
    const again = T.skillByName(syn);
    return { kind: 'synonym', canonical: again ? again.name : syn, group: again ? again.stored : '' };
  }
  if (m.kind === 'close') return { kind: 'close', close: m.skill.name };
  return { kind: 'none' };
}
const notAName = (s) => /\d{1,2}[:.]\d{2}/.test(s) || s.split(' ').length > 4 || /[.!?,;]$/.test(s) || /(^|[^a-z])(i|me|my|we|our)([^a-z]|$)/i.test(s);

/**
 * skills: the whole new list (strings or { name, level, group, category }); base: the skills before this change.
 * → { skills (fixed), errors, warnings, fixes, suggestion }
 */
function checkSkills(skills, { base = [], resume = null, source = 'coach', language = true } = {}) {
  const errors = []; const warnings = []; const fixes = []; let suggestion = null;
  const baseKeys = new Set(list(base).map((s) => skillKey(typeof s === 'string' ? s : s && s.name)));
  const seen = new Map();
  const out = [];
  list(skills).forEach((raw, index) => {
    const item = typeof raw === 'string' ? { name: raw } : { ...(raw || {}) };
    let name = str(item.name);
    if (hasEmoji(name)) { name = stripEmoji(name); fixes.push({ rule: 'emoji', field: 'skills', index }); }
    if (!name) { fixes.push({ rule: 'empty', field: 'skills', index }); return; }
    const key = skillKey(name);
    if (seen.has(key)) { fixes.push({ rule: 'duplicate_skill', field: 'skills', index, detail: out[seen.get(key)].name }); return; }
    const isNew = !baseKeys.has(key);
    const m = matchName(name);
    if (m.canonical) {
      if (m.canonical !== name) fixes.push({ rule: 'canonical_name', field: 'skills', index });
      item.name = m.canonical;
      if (!item.group && m.group) item.group = m.group;
    } else {
      const why = isNew ? [...textIssues(name, { language }), ...(notAName(name) ? ['skill_not_a_name'] : [])] : [];
      if (why.length) { why.forEach((rule) => errors.push({ rule, field: 'skills', index })); return; }
      const tc = titleCase(name);
      if (tc !== name) fixes.push({ rule: 'title_case', field: 'skills', index });
      item.name = tc;
      if (isNew && m.kind === 'close') warnings.push({ rule: 'skill_spelling', field: 'skills', index, detail: m.close });
    }
    item._new = isNew;
    seen.set(key, out.length);
    out.push(item);
  });
  const limit = Math.max(MAX_SKILLS, list(base).length);
  if (out.length > limit) {
    const added = out.filter((s) => s._new).map((s) => s.name);
    const keep = out.filter((s) => !s._new);
    const weakest = weakestSkill(keep.length ? keep : out, resume);
    errors.push({ rule: 'too_many_skills', field: 'skills', detail: `${out.length}/${MAX_SKILLS}` });
    suggestion = { action: 'replace_weakest', remove: weakest, add: added[0] || null, max: MAX_SKILLS,
      message: `A resume lists at most ${MAX_SKILLS} skills. Replace "${weakest}"${added[0] ? ` with "${added[0]}"` : ''}?` };
  }
  out.forEach((s) => { delete s._new; });
  // a likely spelling is a warning for both ("did you mean …?"); every other skill rule is an error
  return { skills: out, errors, warnings, fixes, suggestion };
}

// the skill that helps least: no evidence in the entries, not for the target role, not on the skill list; last first
function weakestSkill(skills, resume) {
  const r = resume || {};
  const text = ` ${T.norm(LINE_FIELDS.flatMap((f) => list(r[f]).flatMap((e) => M.linesOfEntry(f, e))).join(' '))} `;
  let kit = null;
  try { kit = require('../utils/roleKits').kitFor(str(r.targetJob && r.targetJob.jobTitle) || str(r.personalInfo && r.personalInfo.title)); } catch { kit = null; }
  const core = new Set(list(kit && kit.core).map((n) => n.toLowerCase()));
  let worst = null;
  list(skills).forEach((s, i) => {
    const name = str(s && s.name);
    if (!name) return;
    const known = !!matchName(name).canonical;
    const score = (text.includes(` ${T.norm(name)} `) ? 3 : 0) + (core.has(name.toLowerCase()) ? 2 : 0) + (known ? 1 : 0);
    if (!worst || score < worst.score || (score === worst.score && i > worst.i)) worst = { score, i, name };
  });
  return worst ? worst.name : null;
}

// ---------- lines ----------
const IRREGULAR_NOW = new Set(['build', 'lead', 'write', 'teach', 'run', 'make', 'sell', 'set', 'win', 'give', 'keep', 'take', 'grow', 'draw', 'drive', 'shoot', 'cut', 'manage', 'serve', 'handle', 'create', 'design', 'develop', 'organise', 'organize', 'coordinate', 'support', 'assist', 'plan', 'prepare', 'tutor', 'train', 'mentor', 'conduct', 'maintain', 'monitor', 'answer', 'help', 'host']);
function presentVerb(line) {
  const w = str(line).split(' ')[0] || '';
  if (!/^[A-Z]/.test(w)) return false;
  const lower = w.toLowerCase();
  if (IRREGULAR_NOW.has(lower)) return true;
  const stem = lower.replace(/s$/, '');
  return IRREGULAR_NOW.has(stem) || V.VERBS.has(`${stem}ed`) || V.VERBS.has(`${stem}d`) || V.VERBS.has(`${stem.replace(/y$/, 'i')}ed`);
}
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'at', 'by', 'from', 'as', 'into', 'their', 'its', 'all']);
const stem = (w) => (w.length <= 3 ? w : w.replace(/ies$/, 'y').replace(/(ing|ed)$/, '').replace(/([^s])s$/, '$1').replace(/e$/, ''));
const tokens = (t) => new Set(T.norm(t).split(' ').filter((w) => w && !STOP.has(w)).map(stem));
function similar(a, b) {
  const A = tokens(a); const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both += 1;
  return both / (A.size + B.size - both);
}
const NEAR = 0.7;
const lineKey = (t) => T.norm(t);

/** one line of an entry; → [rule, ...] */
function lineIssues(line, { current = false, support = null, language = true } = {}) {
  const t = str(line);
  if (!t) return [];
  const why = textIssues(t, { language });
  const words = t.split(' ').length;
  if (words > MAX_WORDS || t.length > MAX_CHARS) why.push('too_long');
  if (/(^|[^a-z])(i|me|my|mine|i'm|i've|we|our)([^a-z]|$)/i.test(t.replace(/\bI\.T\.?\b/g, ''))) why.push('first_person');
  if (/\bresponsible for\b/i.test(t)) why.push('responsible_for');
  if (!V.actionVerb(t) && !(current && presentVerb(t))) why.push('no_action_verb');
  if (support && (list(support.originals).length || list(support.facts).length)) {
    const f = factsOk(t, { originals: list(support.originals), facts: list(support.facts) });
    if (!f.ok && f.why.some((w) => w !== 'first_person')) why.push('invented_fact');
  }
  return [...new Set(why)];
}

/**
 * the lines of one entry. lines: the entry's lines after the change; baseLines: its lines before (never re-judged).
 * → { lines (fixed), errors, warnings, fixes }
 */
function checkLines(lines, { field, entryId = null, baseLines = [], current = false, support = null, source = 'coach', language = true } = {}) {
  const errors = []; const warnings = []; const fixes = [];
  const push = (rule, index, detail) => {
    const item = { rule, field, index, ...(entryId ? { entryId: String(entryId) } : {}), ...(detail ? { detail } : {}) };
    (source === 'builder' && BUILDER_WARN.has(rule) ? warnings : errors).push(item);
  };
  const baseSet = new Set(list(baseLines).map(lineKey));
  const out = [];
  const keys = new Set();
  list(lines).forEach((raw, index) => {
    let t = str(raw);
    if (hasEmoji(t)) { t = stripEmoji(t); fixes.push({ rule: 'emoji', field, index }); }
    if (!t) return;
    const k = lineKey(t);
    if (keys.has(k)) { fixes.push({ rule: 'duplicate_line', field, index }); return; }
    keys.add(k);
    if (!baseSet.has(k)) {
      lineIssues(t, { current, support, language }).forEach((rule) => push(rule, index));
      const twin = out.find((o) => similar(o, t) >= NEAR) || list(baseLines).find((o) => lineKey(o) !== k && similar(o, t) >= NEAR);
      if (twin) push('near_duplicate', index);
    }
    out.push(t);
  });
  return { lines: out, errors, warnings, fixes };
}

// ---------- the whole check ----------
const entryOf = (resume, field, id) => list(resume && resume[field]).find((e) => e && String(e._id) === String(id)) || null;

function check(patch = {}, resume = {}, opts = {}) {
  const source = opts.source === 'builder' ? 'builder' : 'coach';
  const language = opts.language !== false;
  const support = opts.support || null;
  const p = patch || {};
  const r = resume || {};
  const fixed = {};
  const errors = []; const warnings = []; const fixes = []; let suggestion = null;
  const take = (res) => { errors.push(...res.errors); warnings.push(...res.warnings); fixes.push(...res.fixes); };

  if (p.skills !== undefined || p.addSkills !== undefined) {
    const now = list(r.skills);
    const next = p.skills !== undefined ? list(p.skills) : [...now, ...list(p.addSkills)];
    const res = checkSkills(next, { base: now, resume: r, source, language });
    take(res);
    suggestion = res.suggestion;
    fixed.skills = res.skills;
  }
  if (p.summary !== undefined) {
    let s = str(p.summary);
    if (hasEmoji(s)) { s = stripEmoji(s); fixes.push({ rule: 'emoji', field: 'professionalSummary' }); }
    const old = str(r.professionalSummary && r.professionalSummary.summary);
    if (s && s !== old) {
      const why = textIssues(s, { language });
      if (/(^|[^a-z])(i|me|my|i'm|i've)([^a-z]|$)/i.test(s)) why.push('first_person');
      why.forEach((rule) => (source === 'builder' && BUILDER_WARN.has(rule) ? warnings : errors).push({ rule, field: 'professionalSummary' }));
    }
    fixed.summary = s;
  }
  if (p.entries !== undefined) {
    fixed.entries = list(p.entries).map((e) => {
      const field = e && e.field;
      if (!LINE_FIELDS.includes(field)) { errors.push({ rule: 'bad_field', field: String(field || '') }); return e; }
      const old = e.entryId ? entryOf(r, field, e.entryId) : null;
      const out = { ...e };
      if (e.title !== undefined) {
        let t = str(e.title);
        if (hasEmoji(t)) { t = stripEmoji(t); fixes.push({ rule: 'emoji', field }); }
        if (t && t !== str(old && old[TITLE_OF[field]])) textIssues(t, { language }).forEach((rule) => errors.push({ rule, field, ...(e.entryId ? { entryId: String(e.entryId) } : {}) }));
        out.title = M.properCase(t);
      }
      if (e.lines !== undefined) {
        const res = checkLines(e.lines, { field, entryId: e.entryId, baseLines: old ? M.linesOfEntry(field, old) : [], current: !!(e.current || (old && old.current)), support, source, language });
        take(res);
        out.lines = res.lines;
      }
      return out;
    });
  }
  return { ok: errors.length === 0, fixed, errors, warnings, fixes, suggestion };
}

/** every section of a whole resume, as if it were all new (the fixture report; observe mode) */
function checkResume(resume, opts = {}) {
  const r = resume || {};
  const entries = LINE_FIELDS.flatMap((field) => list(r[field]).map((e) => ({ field, entryId: e && e._id, current: !!(e && e.current), lines: M.linesOfEntry(field, e) })));
  return check({ skills: list(r.skills), summary: str(r.professionalSummary && r.professionalSummary.summary), entries }, { skills: [] }, opts);
}

// ---------- the save hook ----------
class StandardError extends Error {
  constructor(errors, suggestion) {
    super(suggestion ? suggestion.message : 'part of this change doesn\'t meet the resume standard');
    this.status = 422;
    this.code = 'RESUME_STANDARD';
    this.rules = [...new Set(list(errors).map((x) => x.rule))];
    this.errors = list(errors).map(({ rule, field, index, entryId }) => ({ rule, field, index, entryId }));
    this.suggestion = suggestion || null;
  }
}

const plainOf = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject({ depopulate: true }) : doc || {});

/** call right after loading, before the change: what the resume had (never re-judged), and enforce on this save */
function enforceOn(doc, source = 'coach', extra = {}) {
  const r = plainOf(doc);
  const base = { skills: list(r.skills).map((s) => ({ name: s && s.name })), lines: {} };
  for (const f of LINE_FIELDS) for (const e of list(r[f])) if (e && e._id) base.lines[`${f}:${e._id}`] = M.linesOfEntry(f, e);
  base.summary = str(r.professionalSummary && r.professionalSummary.summary);
  doc.$locals = doc.$locals || {};
  doc.$locals.resumeStandard = { mode: 'enforce', source: source === 'builder' ? 'builder' : 'coach', base, support: extra.support || null };
  return doc.$locals.resumeStandard;
}

/** is coachChatV2 on for this user ({ id, role })? */
function flagOn(user) {
  try { return require('../config/featureFlags').isEnabled('coachChatV2', user); } catch { return false; }
}
/** the agent knows only the user id: the role is read once (a small read, only for the coach agent) */
async function enforceForUser(doc, userId, source = 'coach') {
  try {
    const User = require('../models/User');
    const u = await User.findById(userId).select('role').lean();
    if (flagOn({ id: String(userId), role: (u && u.role) || 'student' })) return enforceOn(doc, source);
  } catch (e) { console.warn(`[resume-standard] flag check failed=1 type=${(e && e.name) || 'Error'}`); }
  return null;
}

let observed = 0;
function observe(obj, keys) {
  const part = {};
  for (const k of keys) part[k] = obj[k];
  const res = checkResume({ ...part, targetJob: obj.targetJob }, { source: 'builder', language: false });
  const all = [...res.errors, ...res.warnings];
  if (!all.length) return;
  const counts = {};
  for (const x of all) counts[x.rule] = (counts[x.rule] || 0) + 1;
  observed += 1;
  console.log(`[resume-standard] observe rules=${Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(',')}`);
}

async function guardDoc(doc) {
  const keys = SECTIONS.filter((k) => doc.isNew || (typeof doc.isModified === 'function' && doc.isModified(k)));
  if (!keys.length) return { checked: 0 };
  const mode = doc.$locals && doc.$locals.resumeStandard;
  const obj = plainOf(doc);
  if (!mode || mode.mode !== 'enforce') {
    try { observe(obj, keys); } catch (e) { console.warn(`[resume-standard] observe failed=1 type=${(e && e.name) || 'Error'}`); }
    return { checked: 0 };
  }
  const base = mode.base || { skills: [], lines: {} };
  const patch = {};
  if (keys.includes('skills')) patch.skills = list(obj.skills);
  if (keys.includes('professionalSummary')) patch.summary = str(obj.professionalSummary && obj.professionalSummary.summary);
  const entries = [];
  for (const f of LINE_FIELDS) if (keys.includes(f)) for (const e of list(obj[f])) entries.push({ field: f, entryId: e && e._id, current: !!(e && e.current), lines: M.linesOfEntry(f, e), _old: base.lines[`${f}:${e && e._id}`] || [] });
  if (entries.length) patch.entries = entries;
  // judged against what the resume had: the old skills, the summary and each entry's old lines
  const before = { skills: base.skills, professionalSummary: { summary: base.summary } };
  for (const e of entries) { before[e.field] = before[e.field] || []; before[e.field].push({ _id: e.entryId, current: e.current, ...M.withLines(e.field, {}, e._old) }); }
  const res = check(patch, before, { source: mode.source, support: mode.support, language: false });
  if (!res.ok) throw new StandardError(res.errors, res.suggestion);
  // the fixes, written back
  if (res.fixed.skills && res.fixes.some((x) => x.field === 'skills')) doc.set('skills', res.fixed.skills);
  if (res.fixed.summary !== undefined && res.fixes.some((x) => x.field === 'professionalSummary')) doc.set('professionalSummary.summary', res.fixed.summary);
  list(res.fixed.entries).forEach((fe, i) => {
    const e = entries[i];
    if (!fe || !fe.lines || fe.lines.length === e.lines.length && fe.lines.every((l, j) => l === e.lines[j])) return;
    const sub = list(doc[e.field]).find((x) => String(x._id) === String(e.entryId));
    if (sub && typeof sub.set === 'function') for (const [k, v] of Object.entries(M.withLines(e.field, sub.toObject(), fe.lines))) sub.set(k, v);
  });
  return { checked: 1, fixes: res.fixes.length, warnings: res.warnings.length };
}

module.exports = {
  check, checkResume, checkSkills, checkLines, lineIssues, textIssues, matchName, weakestSkill, guardDoc, enforceOn, enforceForUser, flagOn,
  StandardError, MAX_SKILLS, titleCase, similar, _observed: () => observed,
};
