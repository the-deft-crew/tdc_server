// services/coachAgent/chatV2.js — coach chat v2 (flag coachChatV2, default off): the parts of the conversational coach that
// need no AI. DB-free, plain objects only.
//   detectLanguage(text)        → "en" | "roman_ur" | "ur" | "sd" (Sindhi by its own letters: ڪ ڳ ڱ ڻ ٿ ٻ ڄ ڀ ڦ ڍ ڊ ڏ ڌ ٺ ٽ ڇ ڃ)
//   formalOf(text, lang)        → true when the student writes formally (the coach then drops the emoji and the slang)
//   isSkip(text)                → "skip", "next", "chhoro", "rehne do", "چھوڑو", "ڇڏيو"… (always works, no AI)
//   goalsOf(resume, skipped)    → { open: [goal…], filled: [key…] }: what the resume is missing or weak at, in order
//   question(goal, lang)        → the fixed real-life question for a goal, in the student's language (skip / fallback)
//   chipOk(chip, said, asked)   → a skill chip is kept only when its evidence is the student's own words (any language)
//                                 and those words show the skill (or name it); → { ok, label, group, why }
//   replyOk(reply, lang)        → 1–2 short lines in the student's language and script, at most 2 emoji
//   itemsOf(...) / applyItems(resume, items) / confirmItems(...) → the pending suggestions (nothing saved until a tap)
'use strict';
const E = require('../../utils/resumeEnglish');
const M = require('../../utils/entryMatch');
const S = require('../resumeStandard');
const { clone } = require('./tools');

const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const LANGS = ['en', 'roman_ur', 'ur', 'sd'];

// ---------- the student's language ----------
const SINDHI_ONLY = /[ڪڳڱڻٿٻڄڀڦڍڊڏڌٺٽڇڃ]/;
const ARABIC = /[\u0600-\u06FF\u0750-\u077F]/;
const DEVANAGARI = /[\u0900-\u097F]/;
// chat words that are Roman Urdu and not English (wider than the resume check: this only picks the reply's language)
const CHAT_RU = new Set(['kya', 'kia', 'kyun', 'kyu', 'kaise', 'kese', 'kab', 'kahan', 'kidhar', 'likhun', 'likhoon', 'likhu', 'batao', 'bataen', 'bataye', 'karun', 'karoon', 'krun', 'acha', 'achha', 'accha', 'ji', 'jee', 'haan', 'han', 'nahi', 'nai', 'theek', 'thik', 'mai', 'mein', 'hoon', 'hun', 'hai', 'hain', 'tha', 'thay', 'thi', 'bhi', 'aur', 'yaar', 'bhai', 'matlab', 'kuch', 'koi', 'sab', 'sbko', 'sabko', 'mera', 'meri', 'mujhe', 'humne', 'maine', 'mene', 'kiya', 'diya', 'wala', 'wali']);
/** prior: the language of the chat so far (a short message with no clear language keeps it) */
function detectLanguage(text, prior = null) {
  const t = String(text || '');
  if (SINDHI_ONLY.test(t)) return 'sd';
  if (ARABIC.test(t) || DEVANAGARI.test(t)) return 'ur';
  if (E.romanUrdu(t) || S.textIssues(t).includes('roman_urdu')) return 'roman_ur';
  const words = t.toLowerCase().match(/[a-z']+/g) || [];
  const ru = words.filter((w) => CHAT_RU.has(w)).length;
  if (ru >= 2 || (ru >= 1 && words.length <= 3)) return 'roman_ur';
  if (words.length <= 3 && LANGS.includes(prior) && prior !== 'en') return prior;
  return 'en';
}
function formalOf(text, lang) {
  const t = str(text);
  if (lang === 'ur' || lang === 'sd') return /(^|\s)(آپ|جناب|توهان)(\s|$)/.test(t) && !/[!?]{2,}/.test(t);
  if (lang === 'roman_ur') return /\b(aap|janab|sir|madam)\b/i.test(t) && !S.textIssues(t).includes('slang');
  // English: written like a letter: a capital first, full sentences, no slang / chat / emoji
  return t.split(' ').length >= 6 && /^[A-Z]/.test(t) && /[.]$/.test(t) && !S.textIssues(t).some((r) => r === 'slang' || r === 'chat_text') && !/\bi\b/.test(t);
}

const SKIP = /^(?:skip|next|pass|later|no|nope|nah|baad (?:mein|me)|chhoro|chhodo|chodo|chhod do|rehne do|rehnay do|nahi|nai|pata nahi|nahi pata|no idea|aage|agla|اگلا|چھوڑو|چھوڑ دیں|رہنے دو|بعد میں|نہیں|ڇڏيو|ڇڏ|ٻيو|نه)[\s.!؟?]*$/i;
const isSkip = (text) => SKIP.test(str(text).toLowerCase());

// ---------- the goals: what the resume is missing or weak at ----------
const LINE_FIELDS = ['workExperience', 'projects', 'activities', 'volunteering'];
const softOf = (s) => { const m = S.matchName(s && s.name); return (s && s.group) === 'soft' || m.group === 'soft'; };
function goalsOf(resume, skipped = []) {
  const r = resume || {};
  const skip = new Set(list(skipped));
  const experienced = r.settings && r.settings.track === 'experienced';
  const has = (f) => list(r[f]).filter((e) => e && M.titleOf(f, e)).length;
  const skills = list(r.skills).filter((s) => str(s && s.name));
  const filledTest = {
    target_role: !!str(r.targetJob && r.targetJob.jobTitle),
    education: list(r.education).some((e) => str(e && e.institution)),
    experience: has('workExperience') > 0,
    projects: has('projects') > 0,
    activities: has('activities') + has('volunteering') > 0,
    soft_skills: skills.filter(softOf).length >= 3,
    skills: skills.filter((s) => !softOf(s)).length >= 3,
    summary: str(r.professionalSummary && r.professionalSummary.summary).length >= 60,
  };
  const order = experienced
    ? ['target_role', 'education', 'experience', 'projects', 'skills', 'soft_skills', 'activities', 'summary']
    : ['target_role', 'education', 'projects', 'activities', 'soft_skills', 'skills', 'experience', 'summary'];
  const open = []; const filled = [];
  for (const k of order) (filledTest[k] ? filled : open).push(k);
  // a weak entry (fewer than 2 lines): improving it is a goal of its own, after the missing sections it belongs with
  const weak = [];
  for (const f of LINE_FIELDS) for (const e of list(r[f])) if (e && M.titleOf(f, e) && M.linesOfEntry(f, e).length < 2) weak.push(`improve:${f}:${e._id}`);
  const summaryAt = open.indexOf('summary');
  const all = summaryAt < 0 ? [...open, ...weak] : [...open.slice(0, summaryAt), ...weak, 'summary'];
  return { open: all.filter((g) => !skip.has(g)), filled, skipped: [...skip] };
}
const goalOk = (goal, goals) => goal === 'done' || list(goals.open).includes(goal);

// ---------- the fixed questions (skip, a broken reply, the follow-up limit) ----------
const Q = {
  target_role: { en: 'What kind of job or internship are you aiming for?', roman_ur: 'Kis tarah ki job ya internship dhoond rahe ho?', ur: 'آپ کس طرح کی جاب یا انٹرنشپ ڈھونڈ رہے ہیں؟', sd: 'توهان ڪهڙي نوڪري يا انٽرنشپ ڳولي رهيا آهيو؟' },
  education: { en: 'Where are you studying, and which degree?', roman_ur: 'Kahan parh rahe ho, aur kaunsi degree?', ur: 'آپ کہاں پڑھ رہے ہیں، اور کون سی ڈگری؟', sd: 'توهان ڪٿي پڙهو ٿا، ۽ ڪهڙي ڊگري؟' },
  projects: { en: 'Have you built anything, for class or on your own? 🙂', roman_ur: 'Koi project banaya hai? Class ka ya apna? 🙂', ur: 'کوئی پروجیکٹ بنایا ہے؟ کلاس کا یا اپنا؟ 🙂', sd: 'ڪو پروجيڪٽ ٺاهيو اٿو؟ ڪلاس جو يا پنهنجو؟ 🙂' },
  experience: { en: 'Have you worked anywhere, even part-time or in a family business?', roman_ur: 'Kahin kaam kiya hai? Part-time ya ghar ke business mein bhi chalega.', ur: 'کہیں کام کیا ہے؟ پارٹ ٹائم یا گھر کے کاروبار میں بھی چلے گا۔', sd: 'ڪٿي ڪم ڪيو اٿو؟ پارٽ ٽائيم يا گهر جي ڪاروبار ۾ به هلندو.' },
  activities: { en: 'Any society, club or event you helped run?', roman_ur: 'Kisi society, club ya event mein hissa liya?', ur: 'کسی سوسائٹی، کلب یا ایونٹ میں حصہ لیا؟', sd: 'ڪنهن سوسائٽي، ڪلب يا ايونٽ ۾ حصو ورتو؟' },
  soft_skills: { en: 'Who usually gives the presentations in your class? 🙂', roman_ur: 'Class mein presentation kon deta hai? 🙂', ur: 'کلاس میں پریزنٹیشن کون دیتا ہے؟ 🙂', sd: 'ڪلاس ۾ پريزنٽيشن ڪير ڏيندو آهي؟ 🙂' },
  skills: { en: 'Which apps or tools do you use, like Excel or Canva?', roman_ur: 'Kaunse apps ya tools use karte ho? Excel, Canva?', ur: 'آپ کون سے ایپس یا ٹولز استعمال کرتے ہیں؟ ایکسل، کینوا؟', sd: 'توهان ڪهڙا ايپس يا ٽولز استعمال ڪندا آهيو؟ ايڪسل، ڪينوا؟' },
  summary: { en: 'Want me to write a short summary for the top of your resume?', roman_ur: 'Resume ke upar ek chhoti summary likh doon?', ur: 'ریزیومے کے اوپر ایک مختصر خلاصہ لکھ دوں؟', sd: 'ريزيومي جي مٿان هڪ ننڍو خلاصو لکي ڏيان؟' },
  improve: { en: 'Tell me one more thing you did in {title}?', roman_ur: '{title} mein aur kya kiya tha?', ur: '{title} میں اور کیا کیا تھا؟', sd: '{title} ۾ ٻيو ڇا ڪيو هو؟' },
  done: { en: 'Your resume covers the basics 👍 Anything else you want to add?', roman_ur: 'Resume ke basics ho gaye 👍 Aur kuch add karna hai?', ur: 'ریزیومے کی بنیادی چیزیں مکمل ہیں 👍 اور کچھ شامل کرنا ہے؟', sd: 'ريزيومي جون بنيادي شيون مڪمل آهن 👍 ٻيو ڪجهه شامل ڪرڻو آهي؟' },
};
const ACK = { en: 'Okay 👍', roman_ur: 'Theek hai 👍', ur: 'ٹھیک ہے 👍', sd: 'ٺيڪ آهي 👍' };
const noEmoji = (t) => str(String(t).replace(/(?![©®™])[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ''));
function question(goal, lang, resume, { formal } = {}) {
  const l = LANGS.includes(lang) ? lang : 'en';
  let t;
  if (String(goal).startsWith('improve:')) {
    const [, f, id] = String(goal).split(':');
    const e = list(resume && resume[f]).find((x) => x && String(x._id) === id);
    t = Q.improve[l].replace('{title}', (e && (M.keyOf(f, e) || M.titleOf(f, e))) || (l === 'en' ? 'it' : '…'));
  } else t = (Q[goal] || Q.done)[l];
  return formal ? noEmoji(t) : t;
}
const ack = (lang, formal) => (formal ? noEmoji(ACK[lang] || ACK.en) : ACK[lang] || ACK.en);
// "okay" + the next question; one emoji at most (the question's own, else the okay's)
function nextLine(goal, lang, resume, formal) {
  const q = question(goal, lang, resume, { formal });
  const a = /\p{Extended_Pictographic}/u.test(q) ? noEmoji(ack(lang, formal)) : ack(lang, formal);
  return `${a} ${q}`.replace(/\s+/g, ' ').trim();
}

// ---------- the reply ----------
const EMOJI = /(?![©®™])\p{Extended_Pictographic}/gu;
function replyOk(text, lang) {
  const t = String(text || '').trim();
  if (!t || t.length > 240 || t.split('\n').filter((l) => l.trim()).length > 2) return false;
  if ((t.match(EMOJI) || []).length > 2) return false;
  const latin = t.replace(EMOJI, '').replace(/[0-9\s.,!?;:'"()؟،۔-]/g, '');
  if (lang === 'ur' || lang === 'sd') return ARABIC.test(t) && !DEVANAGARI.test(t);
  if (lang === 'roman_ur') return !ARABIC.test(t) && !DEVANAGARI.test(t) && /[a-z]/i.test(latin);
  return !ARABIC.test(t) && !DEVANAGARI.test(t) && !E.romanUrdu(t);
}

// ---------- skill chips: evidence in the student's own words, any language ----------
// what shows a skill, in English, Roman Urdu, Urdu and Sindhi (the student's words, or the question they answered)
const SHOWS = {
  'Presentation Skills': /present|slides?\b|پریزنٹیشن|پريزنٽيشن/i,
  'Public Speaking': /speech|stage|taqreer|tqreer|تقریر|تقرير|اسٹیج/i,
  'Verbal Communication': /present|explain|samjha|smjha|baat|bol|speak|بات|بول|سمجھا|ڳالهه|سمجها/i,
  Communication: /present|explain|samjha|baat|bol|speak|email|بات|بول|ڳالهه/i,
  Delegation: /baant|bant|divide|assign|delegat|kaam (?:de|di)|task|تقسیم|ونڊ|ورها/i,
  Coordination: /meeting|coordinat|peech|follow|jama|ikattha|organi[sz]|اکٹھ|میٹنگ|گڏ|ميٽنگ/i,
  'Time Management': /deadline|time pe|on time|submit|\d{1,2}[:.]\d{2}|waqt|schedule|وقت|ٽائيم|ڊيڊلائن/i,
  'Working Under Pressure': /last minute|aakhri|akhri|\d{1,2}[:.]5\d|pressure|deadline|raat|دباؤ|آخری|آخري|رات/i,
  Teamwork: /group|team|sbka|sab ka|sabka|mil ke|saath|part|ٹیم|گروپ|ٽيم|گروپ|گڏجي/i,
  'Attention to Detail': /spelling|check|galti|ghalti|mistake|proofread|theek ki|sahi ki|غلطی|اسپیلنگ|غلطي|چيڪ/i,
  'Interpersonal Skills': /guest|mehmaan|mehman|log|uncle|aunty|customer|client|people|مہمان|مهمان|لوگ|ماڻهو/i,
  'Problem Solving': /sort|solve|masla|hal|fix|handle|مسئلہ|حل|مسئلو/i,
  'Peer Tutoring': /samjha|smjha|parha|padha|tutor|teach|explain|سمجھا|پڑھا|سمجها|سيکار|پڙهاي/i,
  Leadership: /lead|leader|head|captain|sambhal|in charge|incharge|قیادت|سنڀال|اگواڻ/i,
  Organisation: /organi[sz]|arrange|plan|intezam|انتظام|بندوبست/i,
  Mentoring: /mentor|guide|samjha|سمجھا/i,
};
const normSaid = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}:\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
// the evidence is the student's own words: inside one of their messages, or every word of it said by them
function saidBy(evidence, said) {
  const ev = normSaid(evidence);
  if (ev.length < 3) return false;
  const all = list(said).map(normSaid);
  if (all.some((s) => s.includes(ev))) return true;
  const words = ev.split(' ').filter((w) => w.length >= 2);
  const pool = new Set(all.join(' ').split(' '));
  return words.length >= 2 && words.filter((w) => pool.has(w)).length / words.length >= 0.85;
}
/** chip → { ok, label, group, evidence, why } (why: a rule name only) */
function chipOk(chip, said, asked = '') {
  const c = chip || {};
  const label = str(c.label).slice(0, 40);
  const evidence = str(c.evidence).slice(0, 200);
  if (!label) return { ok: false, why: 'empty' };
  if ((c.section || 'skills') !== 'skills') return { ok: false, why: 'section' };
  if (!evidence || !saidBy(evidence, said)) return { ok: false, why: 'evidence_not_said' };
  const m = S.matchName(label);
  const name = m.canonical || label;
  if (!m.canonical) {
    // not on the skill list: only a skill the student named themselves, in English letters
    if (S.textIssues(label).length || !list(said).some((s) => normSaid(s).includes(normSaid(label)))) return { ok: false, why: 'unknown_skill' };
    return { ok: true, label: S.titleCase(label), group: '', evidence };
  }
  const shows = SHOWS[name];
  const named = list(said).some((s) => normSaid(s).includes(normSaid(name)));
  if (!named && !(shows && shows.test(`${evidence} ${asked}`))) return { ok: false, why: 'evidence_does_not_show' };
  return { ok: true, label: name, group: m.group || '', evidence };
}

// ---------- pending items: the suggestions waiting for a tap ----------
// item: { id, kind: "entry" | "path" | "skill", key, label, field?, entryId?, path?, after, evidence?, turn }
const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
function setPath(o, p, v) { const ks = p.split('.'); let x = o; ks.slice(0, -1).forEach((k) => { if (x[k] == null || typeof x[k] !== 'object') x[k] = {}; x = x[k]; }); x[ks[ks.length - 1]] = clone(v); }
const skillKey = (n) => `skill:${(S.matchName(n).canonical || str(n)).toLowerCase()}`;

/** the resume as it would be with these items applied (accepted ones only, when a list is given) */
function applyItems(resume, items) {
  const r = clone(resume) || {};
  for (const it of list(items).filter((x) => x.kind !== 'skill')) {
    if (it.kind === 'entry') {
      const arr = Array.isArray(r[it.field]) ? r[it.field] : (r[it.field] = []);
      const i = arr.findIndex((e) => e && String(e._id) === String(it.entryId));
      if (it.after == null) { if (i >= 0) arr.splice(i, 1); }
      else if (i >= 0) arr[i] = clone(it.after);
      else arr.push(clone(it.after));
    } else if (it.kind === 'path') {
      setPath(r, it.path, it.after);
      if (it.path === 'targetJob.jobTitle') r.targetRole = it.after || '';
    }
  }
  const skills = list(r.skills).slice();
  const have = new Set(skills.map((s) => skillKey(s && s.name)));
  for (const it of list(items).filter((x) => x.kind === 'skill')) {
    if (have.has(it.key)) continue;
    have.add(it.key);
    skills.push({ name: it.label, ...(it.group ? { group: it.group } : {}) });
  }
  r.skills = skills;
  return r;
}

/**
 * the turn's changes (made on the resume with the pending items applied) and its chips → the new pending list.
 * One item per thing changed: a later change to the same entry / field replaces the earlier suggestion.
 */
function itemsOf({ saved, pending = [], out, chips = [], cards = [], nextId }) {
  const items = list(pending).map((x) => ({ ...x }));
  const byKey = new Map(items.map((x, i) => [x.key, i]));
  const put = (it) => {
    if (byKey.has(it.key)) items[byKey.get(it.key)] = { ...items[byKey.get(it.key)], ...it, id: items[byKey.get(it.key)].id };
    else { byKey.set(it.key, items.length); items.push({ ...it, id: nextId() }); }
  };
  const drop = (key) => { if (!byKey.has(key)) return; items.splice(byKey.get(key), 1); byKey.clear(); items.forEach((x, i) => byKey.set(x.key, i)); };
  const cardOf = (s) => list(cards).find((c) => (s.entryId ? String(c.entryId) === String(s.entryId) : c.path === s.path)) || null;
  for (const s of list(out && out.steps)) {
    if (s.entryId) {
      const key = `entry:${s.field}:${s.entryId}`;
      const after = list(out.resume[s.field]).find((e) => e && String(e._id) === String(s.entryId)) || null;
      const was = list(saved[s.field]).find((e) => e && String(e._id) === String(s.entryId)) || null;
      if (JSON.stringify(after) === JSON.stringify(was)) { drop(key); continue; }
      const card = cardOf(s);
      put({ kind: 'entry', key, field: s.field, entryId: String(s.entryId), after: clone(after), label: (card && card.label) || (after ? `${M.titleOf(s.field, after) || 'entry'}` : 'remove an entry'), turn: s.turn });
    } else if (s.path) {
      const key = `path:${s.path}`;
      const after = clone(getPath(out.resume, s.path));
      if (JSON.stringify(after) === JSON.stringify(getPath(saved, s.path))) { drop(key); continue; }
      const card = cardOf(s);
      put({ kind: 'path', key, path: s.path, after, label: (card && card.label) || s.path, turn: s.turn });
    }
  }
  const onResume = new Set(list(saved.skills).map((x) => skillKey(x && x.name)));
  for (const c of list(chips)) {
    const key = skillKey(c.label);
    if (onResume.has(key)) continue;
    put({ kind: 'skill', key, label: c.label, group: c.group || '', evidence: c.evidence, section: 'skills' });
  }
  return items;
}

/** the resume-standard check (coach rules) on the pending items; → { items (kept), dropped: [rule…], suggestion } */
function checkItems(saved, items) {
  const kept = []; const dropped = []; let suggestion = null;
  for (const it of list(items)) {
    let res = null;
    if (it.kind === 'skill') res = S.check({ addSkills: [it.label] }, saved, { source: 'coach' });
    else if (it.kind === 'entry' && it.after && LINE_FIELDS.includes(it.field)) {
      const old = list(saved[it.field]).find((e) => e && String(e._id) === String(it.entryId));
      res = S.check({ entries: [{ field: it.field, entryId: it.entryId, current: !!it.after.current, lines: M.linesOfEntry(it.field, it.after) }] }, { [it.field]: old ? [old] : [] }, { source: 'coach' });
    } else if (it.kind === 'path' && it.path === 'professionalSummary.summary') res = S.check({ summary: it.after }, saved, { source: 'coach' });
    if (!res || res.ok) { kept.push(it); continue; }
    // the skill cap: the suggestion goes with the item (never dropped silently: the student picks what to replace)
    if (res.errors.every((e) => e.rule === 'too_many_skills')) { suggestion = res.suggestion; kept.push({ ...it, suggestion: res.suggestion }); continue; }
    dropped.push(...res.errors.map((e) => e.rule));
  }
  return { items: kept, dropped, suggestion };
}

/** the items the student tapped "yes" on, put on the saved resume; → { resume, steps (for undo), applied } */
function confirmItems(saved, items, acceptIds, turn) {
  const ids = new Set(list(acceptIds).map(String));
  const take = list(items).filter((x) => ids.has(String(x.id)));
  const resume = applyItems(saved, take);
  const steps = [];
  for (const it of take) {
    if (it.kind === 'entry') {
      const before = list(saved[it.field]).find((e) => e && String(e._id) === String(it.entryId)) || null;
      const index = list(saved[it.field]).findIndex((e) => e && String(e._id) === String(it.entryId));
      steps.push({ id: `${turn}.${steps.length + 1}`, turn, tool: 'confirm', field: it.field, entryId: it.entryId, before: clone(before), after: clone(it.after), index: index < 0 ? list(resume[it.field]).length - 1 : index });
    } else if (it.kind === 'path') steps.push({ id: `${turn}.${steps.length + 1}`, turn, tool: 'confirm', path: it.path, before: clone(getPath(saved, it.path)), after: clone(it.after) });
  }
  if (take.some((x) => x.kind === 'skill')) steps.push({ id: `${turn}.${steps.length + 1}`, turn, tool: 'confirm', path: 'skills', before: clone(list(saved.skills)), after: clone(resume.skills) });
  return { resume, steps, applied: take };
}

const touchedOf = (items) => [...new Set(list(items).map((x) => (x.kind === 'entry' ? x.field : x.kind === 'skill' ? 'skills' : x.path.split('.')[0])))];
const publicItem = (x) => ({ id: x.id, kind: x.kind, label: x.label, section: x.kind === 'skill' ? 'skills' : x.field ? require('./tools').SECTION_OF[x.field] : x.path, evidence: x.evidence || undefined, suggestion: x.suggestion || undefined });

module.exports = { detectLanguage, formalOf, isSkip, goalsOf, goalOk, question, ack, nextLine, replyOk, chipOk, saidBy, applyItems, itemsOf, checkItems, confirmItems, touchedOf, publicItem, SHOWS, LANGS };
