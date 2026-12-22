// services/resumeEnglishGuard.js — fix/coach-input: the last check before any resume is written.
// The resume is always English. Urdu / Sindhi / Arabic / Devanagari script and Roman Urdu are fine as input to the coach,
// never in a resume field. Every resume write goes through here (models/Resume.js runs it before each save, so the
// builder, the coach chat, quick saves, the confirm card, "make this professional", tailoring and duplicates all do):
//   - text in another script: translated to English with the AI (names written in English letters). AI down or the
//     answer still not English → nothing is saved: NOT_ENGLISH (422) "please write this part in English or try again".
//   - Roman Urdu in a line (summary, bullets, descriptions): rewritten to professional English. AI down → the line is
//     kept as a "needs fix" draft (the entry is marked needsFix; the score holds it under "ready to send" and shows the
//     fix; the PDF leaves the line out), never counted as final.
// Only the sections this save changes are checked. Nothing of the text is logged.
const E = require("../utils/resumeEnglish");

const PROMPT = [
  "Translate each text into professional resume English.",
  "The texts are parts of a student's resume, written in Urdu, Sindhi, Roman Urdu (Urdu in English letters) or another language.",
  "Keep every name of a person, university, school, company, organisation and city, written in English letters",
  "(e.g. Mehran University, Karachi); keep every number exactly. Keep line breaks and a leading \"- \" on each line.",
  "A line that describes what the student did becomes a short resume line starting with an action verb.",
  "A title, degree, institute or skill stays short (just the English name).",
  "Reply as {\"english\": [...]} with exactly one English text per input text, in the same order.",
].join(" ");

class EnglishError extends Error {
  constructor(sections) {
    super(E.NOT_ENGLISH_MESSAGE);
    this.status = 422;
    this.code = "NOT_ENGLISH";
    this.sections = sections;
  }
}

/** texts → English texts (throws if the AI is down or any answer is still not English) */
async function toEnglish(texts, opts = {}) {
  const coach = require("./resumeCoach");
  const out = await coach.askJson(PROMPT, { texts }, Math.min(1800, 200 + texts.join(" ").length * 2), { route: "english", temperature: 0.2, ...opts });
  const english = Array.isArray(out && out.english) ? out.english : null;
  if (!english || english.length !== texts.length) throw new Error("bad translation");
  return english.map((t, i) => {
    const s = typeof t === "string" ? t.trim() : "";
    if (!s && String(texts[i]).trim()) throw new Error("empty translation");
    if (E.nonLatin(s) || s.split("\n").some(E.romanUrdu)) throw new Error("still not English");
    return s;
  });
}

const getAt = (obj, path) => path.reduce((o, k) => (o == null ? o : o[k]), obj);

/**
 * The guard for a Resume document (models/Resume.js, before each save).
 * Translates in place; throws EnglishError when text in another script can't be translated.
 */
async function guardDoc(doc) {
  const keys = E.CONTENT.filter((k) => doc.isNew || (doc.isModified && doc.isModified(k)));
  if (!keys.length) return { changed: 0 };
  const obj = typeof doc.toObject === "function" ? doc.toObject({ depopulate: true }) : doc;
  const part = {};
  keys.forEach((k) => { if (obj[k] != null) part[k] = obj[k]; });
  const found = E.notEnglish(part);
  if (!found.length) return { changed: 0 };
  let english = null;
  try {
    english = await toEnglish(found.map((f) => f.text), { userId: doc.user ? String(doc.user) : undefined });
  } catch (e) {
    console.warn(`[resume-english] translate failed=1 type=${(e && e.name) || "Error"} fields=${found.length}`);
    const script = found.filter((f) => f.kind === "script");
    if (script.length) throw new EnglishError([...new Set(script.map((f) => E.sectionLabel(f.field)))]);
    // Roman Urdu only: kept as a draft to fix, never final
    for (const f of found) {
      if (typeof f.path[1] !== "number") continue; // the summary: kept, flagged by the score, left off the PDF
      const entry = getAt(doc, f.path.slice(0, 2));
      if (entry && typeof entry.set === "function" && entry.schema && entry.schema.path("needsFix")) entry.set("needsFix", true);
    }
    return { changed: 0, drafts: found.length };
  }
  found.forEach((f, i) => doc.set(f.path.join("."), english[i]));
  return { changed: found.length };
}

/** the guard for Resume.updateOne / findOneAndUpdate: the update's resume text (top level or $set) */
async function guardUpdate(query) {
  const update = query && typeof query.getUpdate === "function" ? query.getUpdate() : null;
  if (!update || typeof update !== "object") return { changed: 0 };
  const targets = [];
  const look = (bag) => {
    if (!bag || typeof bag !== "object") return;
    Object.keys(bag).forEach((k) => {
      const top = k.split(".")[0];
      if (!E.CONTENT.includes(top)) return;
      // a path inside a section: judged as that section, with the last key deciding if it's a line
      const rest = k.split(".").slice(1);
      const wrapped = rest.reduceRight((v, key) => (/^\d+$/.test(key) ? Object.assign([], { [Number(key)]: v }) : { [key]: v }), bag[k]);
      E.notEnglish({ [top]: wrapped }).forEach((f) => targets.push({ bag, key: k, sub: f.path.slice(1 + rest.length), f }));
    });
  };
  look(update);
  look(update.$set);
  if (!targets.length) return { changed: 0 };
  let english;
  try { english = await toEnglish(targets.map((t) => t.f.text)); } catch (e) {
    console.warn(`[resume-english] translate failed=1 type=${(e && e.name) || "Error"} fields=${targets.length}`);
    const script = targets.filter((t) => t.f.kind === "script");
    if (script.length) throw new EnglishError([...new Set(script.map((t) => E.sectionLabel(t.f.field)))]);
    return { changed: 0, drafts: targets.length };
  }
  targets.forEach((t, i) => {
    if (!t.sub.length) { t.bag[t.key] = english[i]; return; }
    const parent = t.sub.slice(0, -1).reduce((o, k) => (o == null ? o : o[k]), t.bag[t.key]);
    if (parent != null) parent[t.sub[t.sub.length - 1]] = english[i];
  });
  return { changed: targets.length };
}

/** one text from the app's "tap to translate" (POST /resume/ai/translate) */
async function translateOne(text, opts = {}) {
  const t = String(text || "").slice(0, 1500);
  if (!E.nonLatin(t) && !t.split("\n").some(E.romanUrdu)) return t;
  const [english] = await toEnglish([t], opts);
  return english;
}

module.exports = { guardDoc, guardUpdate, translateOne, toEnglish, EnglishError, PROMPT };
