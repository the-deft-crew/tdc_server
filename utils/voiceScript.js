// utils/voiceScript.js (coach input, 22 Dec): the voice answer's language and script.
//   VOICE_LANGS                 the languages the app's chip offers: en, ur (Urdu script), sd (Sindhi, Arabic script)
//   langOf(raw)                 "en" | "ur" | "sd" | null (anything else: no language, as older apps send)
//   PROMPTS[lang]               a short sentence in that script: Whisper writes in the script of its prompt
//   hasDevanagari(text)         true when Hindi letters came back
//   toArabicScript(text, lang)  Devanagari → Urdu / Sindhi letters (the safety net when the model still wrote Hindi
//                               letters for a chosen ur / sd). Letter by letter: close, not perfect; the student
//                               checks the text in the box before sending.
'use strict';

const VOICE_LANGS = ['en', 'ur', 'sd'];
const langOf = (raw) => { const l = String(raw || '').trim().toLowerCase(); return VOICE_LANGS.indexOf(l) >= 0 ? l : null; };

const PROMPTS = {
  en: 'I built a website for my class project. I am a computer science student.',
  ur: 'میں نے اپنی کلاس کے لیے ایک ویب سائٹ بنائی۔ میں کمپیوٹر سائنس کا طالب علم ہوں۔',
  sd: 'مون پنهنجي ڪلاس لاءِ هڪ ويب سائيٽ ٺاهي. مان ڪمپيوٽر سائنس جو شاگرد آهيان.',
};

const DEVANAGARI = /[\u0900-\u097F]/;
const hasDevanagari = (text) => DEVANAGARI.test(String(text || ''));

// consonants (with the nukta forms), vowels, matras and signs
const CONS = {
  'क': 'ک', 'ख': 'کھ', 'ग': 'گ', 'घ': 'گھ', 'ङ': 'ن', 'च': 'چ', 'छ': 'چھ', 'ज': 'ج', 'झ': 'جھ', 'ञ': 'ن',
  'ट': 'ٹ', 'ठ': 'ٹھ', 'ड': 'ڈ', 'ढ': 'ڈھ', 'ण': 'ن', 'त': 'ت', 'थ': 'تھ', 'द': 'د', 'ध': 'دھ', 'न': 'ن',
  'प': 'پ', 'फ': 'پھ', 'ब': 'ب', 'भ': 'بھ', 'म': 'م', 'य': 'ی', 'र': 'ر', 'ल': 'ل', 'व': 'و', 'श': 'ش',
  'ष': 'ش', 'स': 'س', 'ह': 'ہ', 'क़': 'ق', 'ख़': 'خ', 'ग़': 'غ', 'ज़': 'ز', 'ड़': 'ڑ', 'ढ़': 'ڑھ', 'फ़': 'ف', 'य़': 'ی',
};
const VOWELS = { 'अ': 'ا', 'आ': 'آ', 'इ': 'ا', 'ई': 'ای', 'उ': 'ا', 'ऊ': 'او', 'ए': 'اے', 'ऐ': 'اے', 'ओ': 'او', 'औ': 'او', 'ऋ': 'ر' };
// a vowel letter inside a word (after another letter) is carried by the hamza: वेबसाइट → ویبسائٹ, बनाई → بنائی
const MID_VOWELS = { 'अ': 'ا', 'आ': 'آ', 'इ': 'ئ', 'ई': 'ئی', 'उ': 'ؤ', 'ऊ': 'ؤ', 'ए': 'ئے', 'ऐ': 'ئے', 'ओ': 'او', 'औ': 'او', 'ऋ': 'ر' };
const MATRAS = { 'ा': 'ا', 'ि': '', 'ी': 'ی', 'ु': '', 'ू': 'و', 'े': 'ے', 'ै': 'ے', 'ो': 'و', 'ौ': 'و', 'ृ': 'ر', 'ॅ': 'ے', 'ॉ': 'ا' };
const SIGNS = { '्': '', 'ं': 'ں', 'ँ': 'ں', 'ः': 'ہ', '़': '', '।': '۔', '॥': '۔' };
const DIGITS = '०१२३४५६७८९';

function toArabicScript(text, lang) {
  const s = String(text || '').normalize('NFC');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (CONS[two]) { out += CONS[two]; i++; continue; }
    const c = s[i];
    if (CONS[c] !== undefined) out += CONS[c];
    else if (VOWELS[c] !== undefined) out += /[\u0621-\u064A\u0671-\u06D3]$/.test(out) ? MID_VOWELS[c] : VOWELS[c];
    else if (MATRAS[c] !== undefined) out += MATRAS[c];
    else if (SIGNS[c] !== undefined) {
      // a nasal mark inside a word is a full n; at the end of a word, the noon ghunna
      if (c === 'ं' && /[\u0900-\u097F]/.test(s[i + 1] || '')) out += 'ن';
      else out += SIGNS[c];
    } else if (DIGITS.indexOf(c) >= 0) out += String(DIGITS.indexOf(c));
    else out += c;
  }
  // the bari ye ے only ends a word; inside a word it is ی
  out = out.replace(/ے(?=[\u0621-\u064A\u0671-\u06D3])/g, 'ی');
  // Urdu writes the word-final he as ہ and the full stop as ۔; Sindhi uses ه and a plain full stop
  if (lang === 'sd') out = out.replace(/ہ/g, 'ه').replace(/ی/g, 'ي').replace(/ک/g, 'ڪ').replace(/۔/g, '.');
  return out;
}

module.exports = { VOICE_LANGS, langOf, PROMPTS, hasDevanagari, toArabicScript };
