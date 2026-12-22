// services/coachAgent/lang.js — feat/coach-agent: what the student's message is written in, and voice clean-up.
//   languageOf(text)      → "en" | "roman" (Roman Urdu) | "script" (Urdu / Sindhi / other script)
//   clean(text, { voice }) → the text with spaces tidied; a voice answer also loses its filler words (umm, uh, matlab,
//                            yaani, you know, a "like," pause). Names, companies and tools are never touched.
'use strict';
const E = require('../../utils/resumeEnglish');

const FILLER_LATIN = /(^|[\s,.;!?])(?:u+m+|u+h+m*|h+m+|e+r+m+|a+h+|matlab|yaani|yani|you know|i mean)(?=$|[\s,.;!?])/gi;
const LIKE_PAUSE = /(^|[,.;]\s*)like\s*,\s*|,\s*like\s*(?=,)/gi; // "like," as a pause, never "I like React"
const FILLER_SCRIPT = /(^|\s)(?:مطلب|یعنی|يعني|اممم*|ام|اوں|هون)(?=\s|$|[،,.])/g;

function clean(text, { voice } = {}) {
  let t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 1500);
  if (!voice) return t;
  for (let i = 0; i < 2; i += 1) t = t.replace(FILLER_LATIN, '$1').replace(FILLER_SCRIPT, '$1').replace(LIKE_PAUSE, '$1');
  return t.replace(/\s+([,.;!?،])/g, '$1').replace(/([,.;،])(?:\s*[,.;،])+/g, '$1').replace(/^[\s,.;،]+/, '').replace(/\s{2,}/g, ' ').trim();
}

function languageOf(text) {
  const t = String(text || '');
  if (E.nonLatin(t)) return 'script';
  if (E.romanUrdu(t)) return 'roman';
  return 'en';
}

const englishText = (t) => !!String(t || '').trim() && !E.nonLatin(t) && !String(t).split('\n').some(E.romanUrdu);

module.exports = { clean, languageOf, englishText };
