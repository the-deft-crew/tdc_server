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
// Casual and peer-style, like a senior student ("class mein presentation kon deta hai?", "to yehi likho na"): tum / تم /
// تون, never aap / آپ / توهان. A formal student (formalOf) gets the polite form, with no emoji.
const Q = {
  target_role: {
    en: 'What job are you going for? An internship, your first job?', roman_ur: 'Kaunsi job ka soch rahe ho? Internship ya pehli job?', ur: 'کون سی جاب کا سوچ رہے ہو؟ انٹرنشپ یا پہلی جاب؟', sd: 'ڪهڙي نوڪري جو سوچي رهيو آهين؟ انٽرنشپ يا پهرين نوڪري؟',
    formal: { en: 'What kind of role are you applying for?', roman_ur: 'Aap kis tarah ki job ke liye apply kar rahe hain?', ur: 'آپ کس طرح کی جاب کے لیے اپلائی کر رہے ہیں؟', sd: 'توهان ڪهڙي نوڪري لاءِ اپلائي ڪري رهيا آهيو؟' },
  },
  education: {
    en: 'Where are you studying? Which degree?', roman_ur: 'Kahan parh rahe ho? Kaunsi degree?', ur: 'کہاں پڑھ رہے ہو؟ کون سی ڈگری؟', sd: 'ڪٿي پڙهين ٿو؟ ڪهڙي ڊگري؟',
    formal: { en: 'Where are you studying, and for which degree?', roman_ur: 'Aap kahan parh rahe hain, aur kaunsi degree?', ur: 'آپ کہاں پڑھ رہے ہیں، اور کون سی ڈگری؟', sd: 'توهان ڪٿي پڙهو ٿا، ۽ ڪهڙي ڊگري؟' },
  },
  projects: {
    en: 'Made anything for class or just for fun? 🙂', roman_ur: 'Class ke liye ya shauq se kuch banaya hai? 🙂', ur: 'کلاس کے لیے یا شوق سے کچھ بنایا ہے؟ 🙂', sd: 'ڪلاس لاءِ يا شوق سان ڪجهه ٺاهيو اٿئي؟ 🙂',
    formal: { en: 'Have you built anything, for a class or on your own?', roman_ur: 'Kya aap ne koi project banaya hai, class ke liye ya apna?', ur: 'کیا آپ نے کوئی پروجیکٹ بنایا ہے، کلاس کے لیے یا اپنا؟', sd: 'ڇا توهان ڪو پروجيڪٽ ٺاهيو آهي، ڪلاس لاءِ يا پنهنجو؟' },
  },
  experience: {
    en: 'Ever worked anywhere? Part-time or the family shop counts too.', roman_ur: 'Kabhi kahin kaam kiya? Part-time ya ghar ki dukaan bhi chalegi.', ur: 'کبھی کہیں کام کیا؟ پارٹ ٹائم یا گھر کی دکان بھی چلے گی۔', sd: 'ڪڏهن ڪٿي ڪم ڪيو اٿئي؟ پارٽ ٽائيم يا گهر جو دڪان به هلندو.',
    formal: { en: 'Have you worked anywhere, including part-time or a family business?', roman_ur: 'Kya aap ne kahin kaam kiya hai? Part-time ya family business bhi shamil hai.', ur: 'کیا آپ نے کہیں کام کیا ہے؟ پارٹ ٹائم یا خاندانی کاروبار بھی شامل ہے۔', sd: 'ڇا توهان ڪٿي ڪم ڪيو آهي؟ پارٽ ٽائيم يا خانداني ڪاروبار به شامل آهي.' },
  },
  activities: {
    en: 'Any society, club or event you helped out with? 🎉', roman_ur: 'Kisi society, club ya event mein haath bataya? 🎉', ur: 'کسی سوسائٹی، کلب یا ایونٹ میں ہاتھ بٹایا؟ 🎉', sd: 'ڪنهن سوسائٽي، ڪلب يا ايونٽ ۾ هٿ ونڊايو؟ 🎉',
    formal: { en: 'Have you been part of a society, club or event?', roman_ur: 'Kya aap kisi society, club ya event ka hissa rahe hain?', ur: 'کیا آپ کسی سوسائٹی، کلب یا ایونٹ کا حصہ رہے ہیں؟', sd: 'ڇا توهان ڪنهن سوسائٽي، ڪلب يا ايونٽ جو حصو رهيا آهيو؟' },
  },
  soft_skills: {
    en: 'Who usually does the presentations in your class? 🙂', roman_ur: 'Class mein presentation kon deta hai? 🙂', ur: 'کلاس میں پریزنٹیشن کون دیتا ہے؟ 🙂', sd: 'ڪلاس ۾ پريزنٽيشن ڪير ڏيندو آهي؟ 🙂',
    formal: { en: 'Who usually gives the presentations in your class?', roman_ur: 'Aap ki class mein presentations aam taur par kaun deta hai?', ur: 'آپ کی کلاس میں پریزنٹیشن عام طور پر کون دیتا ہے؟', sd: 'توهان جي ڪلاس ۾ پريزنٽيشن عام طور ڪير ڏيندو آهي؟' },
  },
  skills: {
    en: 'Which apps do you actually use? Excel, Canva, anything?', roman_ur: 'Kaunse apps chalate ho? Excel, Canva, kuch bhi?', ur: 'کون سی ایپس چلاتے ہو؟ ایکسل، کینوا، کچھ بھی؟', sd: 'ڪهڙيون ايپس هلائيندو آهين؟ ايڪسل، ڪينوا، ڪجهه به؟',
    formal: { en: 'Which apps or tools do you use, such as Excel or Canva?', roman_ur: 'Aap kaunse apps ya tools istemal karte hain, jaise Excel ya Canva?', ur: 'آپ کون سی ایپس یا ٹولز استعمال کرتے ہیں، جیسے ایکسل یا کینوا؟', sd: 'توهان ڪهڙيون ايپس يا ٽولز استعمال ڪندا آهيو، جيئن ايڪسل يا ڪينوا؟' },
  },
  summary: {
    en: 'Want me to write a short intro line for the top?', roman_ur: 'Upar ke liye ek chhoti intro line likh doon?', ur: 'اوپر کے لیے ایک چھوٹی سی تعارفی لائن لکھ دوں؟', sd: 'مٿي لاءِ هڪ ننڍي تعارفي لائين لکي ڏيان؟',
    formal: { en: 'Shall I write a short summary for the top of your resume?', roman_ur: 'Kya main aap ke resume ke liye ek mukhtasar summary likh doon?', ur: 'کیا میں آپ کے ریزیومے کے لیے ایک مختصر خلاصہ لکھ دوں؟', sd: 'ڇا مان توهان جي ريزيومي لاءِ هڪ مختصر خلاصو لکي ڏيان؟' },
  },
  improve: {
    en: 'What else did you do in {title}?', roman_ur: '{title} mein aur kya kiya tha?', ur: '{title} میں اور کیا کیا تھا؟', sd: '{title} ۾ ٻيو ڇا ڪيو هئي؟',
    formal: { en: 'What else did you do in {title}?', roman_ur: '{title} mein aap ne aur kya kiya tha?', ur: '{title} میں آپ نے اور کیا کیا تھا؟', sd: '{title} ۾ توهان ٻيو ڇا ڪيو هو؟' },
  },
  done: {
    en: 'Looking good 👍 Anything else you want on it?', roman_ur: 'Resume set lag raha hai 👍 Aur kuch daalna hai?', ur: 'ریزیومے اچھا لگ رہا ہے 👍 اور کچھ ڈالنا ہے؟', sd: 'ريزيومي سٺو لڳي رهيو آهي 👍 ٻيو ڪجهه وجهڻو آهي؟',
    formal: { en: 'Your resume covers the basics. Is there anything else you would like to add?', roman_ur: 'Aap ke resume ki buniyadi cheezein mukammal hain. Kuch aur shamil karna hai?', ur: 'آپ کے ریزیومے کی بنیادی چیزیں مکمل ہیں۔ کچھ اور شامل کرنا ہے؟', sd: 'توهان جي ريزيومي جون بنيادي شيون مڪمل آهن. ٻيو ڪجهه شامل ڪرڻو آهي؟' },
  },
  // the chips are there but the AI's line was replaced: offer them in the student's words
  chips: {
    en: 'These fit you, add them? 👇', roman_ur: 'To yehi likho na, add kar doon? 👇', ur: 'تو یہی لکھو نا، شامل کر دوں؟ 👇', sd: 'ته اهو ئي لکو نه، شامل ڪري ڇڏيان؟ 👇',
    formal: { en: 'These skills fit what you described. Shall I add them?', roman_ur: 'Yeh skills aap ki baat se milti hain. Kya main shamil kar doon?', ur: 'یہ مہارتیں آپ کی بات سے ملتی ہیں۔ کیا میں شامل کر دوں؟', sd: 'هي صلاحيتون توهان جي ڳالهه سان ملن ٿيون. ڇا مان شامل ڪريان؟' },
  },
};
const ACK = { en: 'Got it 👍', roman_ur: 'Sahi 👍', ur: 'ٹھیک ہے 👍', sd: 'ٺيڪ 👍', formal: { en: 'Thank you.', roman_ur: 'Shukriya.', ur: 'شکریہ۔', sd: 'مهرباني.' } };
const noEmoji = (t) => str(String(t).replace(/(?![©®™])[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ''));
const pick = (row, l, formal) => noEmojiIf(formal, (formal && row.formal ? row.formal[l] : row[l]) || row.en);
const noEmojiIf = (formal, t) => (formal ? noEmoji(t) : t);
function question(goal, lang, resume, { formal } = {}) {
  const l = LANGS.includes(lang) ? lang : 'en';
  if (String(goal).startsWith('improve:')) {
    const [, f, id] = String(goal).split(':');
    const e = list(resume && resume[f]).find((x) => x && String(x._id) === id);
    return pick(Q.improve, l, formal).replace('{title}', (e && (M.keyOf(f, e) || M.titleOf(f, e))) || (l === 'en' ? 'it' : '…'));
  }
  return pick(Q[goal] || Q.done, l, formal);
}
const ack = (lang, formal) => pick(ACK, LANGS.includes(lang) ? lang : 'en', formal);
const chipsLine = (lang, formal) => pick(Q.chips, LANGS.includes(lang) ? lang : 'en', formal);
// "got it" + the next question; one emoji at most (the question's own, else the okay's)
function nextLine(goal, lang, resume, formal) {
  const q = question(goal, lang, resume, { formal });
  const a = /\p{Extended_Pictographic}/u.test(q) ? noEmoji(ack(lang, formal)) : ack(lang, formal);
  return `${a} ${q}`.replace(/\s+/g, ' ').trim();
}

// ---------- the reply ----------
const EMOJI = /(?![©®™])\p{Extended_Pictographic}/gu;
// the polite "you": a casual student never gets it (peer style), a formal one may
const POLITE = { roman_ur: /\b(aap|ap ne|aapne|aapka|aapki|aapke|apka|apki|apke|janab)\b/i, ur: /(^|[\s،,.؟!])آپ(?=$|[\s،,.؟!])/, sd: /(^|[\s،,.؟!])توهان(?=$|[\s،,.؟!])/ };
/** what's wrong with a reply, as rule names: reply_empty, reply_length, reply_emoji, reply_language, reply_tone_aap */
function replyIssues(text, lang, { formal = false } = {}) {
  const t = String(text || '').trim();
  if (!t) return ['reply_empty'];
  const why = [];
  if (t.length > 240 || t.split('\n').filter((l) => l.trim()).length > 2) why.push('reply_length');
  if ((t.match(EMOJI) || []).length > (formal ? 0 : 2)) why.push('reply_emoji');
  const latin = t.replace(EMOJI, '').replace(/[0-9\s.,!?;:'"()؟،۔-]/g, '');
  let langOk;
  if (lang === 'ur' || lang === 'sd') langOk = ARABIC.test(t) && !DEVANAGARI.test(t);
  else if (lang === 'roman_ur') langOk = !ARABIC.test(t) && !DEVANAGARI.test(t) && /[a-z]/i.test(latin);
  else langOk = !ARABIC.test(t) && !DEVANAGARI.test(t) && !E.romanUrdu(t);
  if (!langOk) why.push('reply_language');
  if (!formal && POLITE[lang] && POLITE[lang].test(t)) why.push('reply_tone_aap');
  return why;
}
const replyOk = (text, lang, opts) => replyIssues(text, lang, opts).length === 0;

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
      put({ kind: 'entry', key, field: s.field, entryId: String(s.entryId), after: clone(after), label: (card && card.label) || (after ? `${M.titleOf(s.field, after) || 'entry'}` : 'remove an entry'), turn: s.turn, isNew: !was });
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
// Batch 4: an entry also carries its field, name and lines (the app's card: Add / Edit / Skip; Edit fills the box)
const entryView = (x) => (x.kind === 'entry' && x.after ? { field: x.field, title: M.titleOf(x.field, x.after) || '', lines: list(M.linesOfEntry(x.field, x.after)).slice(0, 6), isNew: !!x.isNew } : {});
const publicItem = (x) => ({ id: x.id, kind: x.kind, label: x.label, section: x.kind === 'skill' ? 'skills' : x.field ? require('./tools').SECTION_OF[x.field] : x.path, evidence: x.evidence || undefined, suggestion: x.suggestion || undefined, ...entryView(x) });

module.exports = { detectLanguage, formalOf, isSkip, goalsOf, goalOk, question, ack, nextLine, chipsLine, replyOk, replyIssues, Q, chipOk, saidBy, applyItems, itemsOf, checkItems, confirmItems, touchedOf, publicItem, SHOWS, LANGS };
