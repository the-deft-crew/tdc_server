// services/resumeClassify.js — coach fix: every chat answer is sorted into the section it belongs to BEFORE anything is
// saved. The question that was asked is only a hint ("the certificate question answered with a project" goes to
// projects, never to certificates).
//   - the AI verdict rides on the chat's own translation call (resumeChat.triage asks for sections and parts too), so
//     sorting costs no extra AI call; word rules (English and Roman Urdu) back it up, and decide alone when the AI is
//     down or says nothing
//   classify({ english, original, topic, ai }) → { section, confidence: "high" | "medium" | "low", parts, candidates }
//     section: projects | experience | activities | volunteering | certifications | awards | education | skills |
//              languages | summary | null (stay with the question) | "unclear"
//     parts:   [{ section, text }] the other pieces of a mixed answer (each saved to its own section)
//   high: save straight away (a one-line "saved in projects" + undo / move); medium: the "here's what i'll add" card;
//   unclear: one short question with buttons.
'use strict';
const { certLike, awardLike, projectLike, CERT_WORDS, PLATFORMS } = require('../utils/sectionCheck');

const str = (v, max = 600) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);

// the AI's words for a section → ours
const KIND = {
  education: 'education', experience: 'experience', internship: 'experience', job: 'experience', work: 'experience',
  project: 'projects', projects: 'projects', certificate: 'certifications', certification: 'certifications', certifications: 'certifications', course: 'certifications',
  activity: 'activities', activities: 'activities', society: 'activities', volunteering: 'volunteering', volunteer: 'volunteering',
  award: 'awards', awards: 'awards', skill: 'skills', skills: 'skills', language: 'languages', languages: 'languages',
  summary: 'summary', not_resume: 'not_resume', unclear: 'unclear',
};
const kindOf = (k) => KIND[String(k || '').toLowerCase().trim()] || null;
// the chat's topics → the section an answer to it fills
const TOPIC_SECTION = {
  education: 'education', experience: 'experience', projects: 'projects', activities: 'activities', volunteering: 'volunteering',
  certifications: 'certifications', awards: 'awards', languages: 'languages', skills: 'skills', summary: 'summary',
};
const ENTRY_SECTIONS = ['projects', 'experience', 'activities', 'volunteering', 'certifications', 'awards', 'education'];
const LABEL = {
  projects: 'a project', experience: 'a job or internship', activities: 'a society or club', volunteering: 'volunteering',
  certifications: 'a course or certificate', awards: 'an award', education: 'education', skills: 'a skill', languages: 'a language',
};
const SECTION_NAME = {
  projects: 'projects', experience: 'experience', activities: 'activities', volunteering: 'volunteering', certifications: 'certificates',
  awards: 'awards', education: 'education', skills: 'skills', languages: 'languages', summary: 'summary',
};

// ---------- word rules (on the English translation and on the original, for Roman Urdu) ----------
const RULES = [
  ['projects', /\b(?:i|we|maine|mene|humne|hum ne)\s+(?:have\s+)?(?:\w+\s+){0,2}(?:made|built|build|created|developed|designed|coded|programmed|launched|set up|make)\b[^.]*\b(?:website|web\s?site|app|application|game|bot|chatbot|blog|portfolio|store|shop|tool|system|model|dashboard|project|page|prototype|api|database|robot|campaign|survey|report)\b|\bmy\s+(?:project|website|app|portfolio|store)\b|\b(?:final[- ]year|fyp|semester|class|course|group)\s+project\b|\b(?:website|app|store|game|bot|dashboard|portfolio|project)\b[^.]{0,60}\b(?:banaya|banai|banaye|bnaya|bnai|develop ki(?:ya|a)?|design ki(?:ya|a)?)\b|\b(?:banaya|banai|bnaya)\b[^.]{0,40}\b(?:website|app|store|game|bot|dashboard|project)\b/i],
  ['experience', /\b(?:i\s+)?(?:worked|work|working|interned|interning)\s+(?:at|for|as|in|with)\b|\binternship\b|\bpart[- ]time\s+(?:job|work)\b|\bi\s+(?:freelance|freelanced|tutor|tutored|teach|taught)\b|\b(?:teaching assistant|intern at|job at|job as)\b|\b(?:naukri|kaam kiya|kaam karta|kaam karti|job ki|internship ki|parhaya|tuition (?:di|deta|deti|parhai))\b|\bfiverr\b|\bupwork\b|\b(?:engineer|developer|intern|manager|assistant|associate|analyst|officer|executive|designer|teacher|tutor|consultant|coordinator|accountant|representative|specialist|lead)\s+(?:at|@)\s+\w|[-–]\s*(?:present|now|current)\b/i],
  ['volunteering', /\bvolunteer(?:ed|ing)?\b|\b(?:ngo|charity|welfare|blood drive|donation drive|ration drive|flood relief)\b/i],
  ['activities', /\b(?:society|club|organi[sz]ed\s+(?:a|an|the)?\s*\w*\s*(?:event|drive|session|workshop|hackathon|seminar|trip)|class\s+rep(?:resentative)?|general secretary|president of|team captain|captain of|debating|debate team|mun\b|model united nations)\b/i],
  ['certifications', /\b(?:i\s+(?:did|took|completed|finished|passed|earned|got|have)\s+(?:a|an|the|my)?\s*(?:\w+\s+){0,4}(?:course|certificate|certification|workshop|bootcamp|diploma|training)|certificate\s+(?:in|from|of)|certified\s+in|coursera|udemy|edx|digiskills|google\s+(?:\w+\s+){0,3}certificate|(?:course|certificate|diploma)\s+(?:kiya|kia|liya|li|mila|complete ki(?:ya|a)?))\b/i],
  ['awards', /\b(?:i\s+won|won\s+(?:a|an|the|first|second|third|1st|2nd|3rd)|awarded|award|scholarship|dean'?s\s+list|first\s+position|second\s+position|third\s+position|gold\s+medal|silver\s+medal|runner[- ]up|jeeta|jeeti|inaam|position li)\b/i],
  ['languages', /\b(?:english|urdu|punjabi|sindhi|pashto|balochi|saraiki|arabic|french|german|chinese|turkish|persian|hindi)\b[^.]{0,30}\b(?:fluent|native|basic|intermediate|beginner|mother tongue|speak|bol(?:ta|ti|lete)?)\b|\b(?:fluent|native)\s+(?:in\s+)?(?:english|urdu|punjabi|sindhi|pashto|arabic)\b/i],
];
// an education answer: a degree or a school, said as such (so "BS CS at FAST, I made a website" stays education)
const EDU_STRONG = /\b(?:bs|bsc|ba|bba|mba|bcom|ms|msc|mphil|phd|be|bds|mbbs|llb|pharm-?d|degree|bachelor'?s?|master'?s?|diploma in|matric|intermediate|o[- ]?levels?|a[- ]?levels?|fsc|ics|f\.?sc|i\.?com)\b(?:[^.]{0,40}\b(?:at|from|in|se)\b)?|\b(?:studying|study|parh(?:ta|ti|rha|rhi|raha|rahi))\b[^.]{0,40}\b(?:university|uni|college|institute|school)\b/i;
const SKILL_LIST = /^[\w .+#/&()-]{1,40}(?:\s*(?:,|;|\band\b|\baur\b)\s*[\w .+#/&()-]{1,40}){1,14}[.!]?$/i;

const ruleSections = (english, original) => {
  const found = [];
  for (const t of [english, original]) for (const [sec, re] of RULES) if (re.test(String(t || '')) && !found.includes(sec)) found.push(sec);
  if (found.includes('volunteering') && found.includes('activities')) found.splice(found.indexOf('activities'), 1);
  return found;
};
const eduStrong = (english, original) => EDU_STRONG.test(String(english || '')) || EDU_STRONG.test(String(original || ''));

// does the answer fit the question's own section (the checks before saving)
function fitsTopic(section, english, original) {
  const t = `${english || ''} ${original || ''}`;
  if (section === 'certifications') return CERT_WORDS.test(t) || PLATFORMS.test(t) || (certLike(str(english, 120), '') && !projectLike(t));
  if (section === 'awards') return awardLike(str(english, 120), '') && !projectLike(t);
  return true;
}

/**
 * @param {object} o  english (the translation), original (what the student typed), topic (the question's topic),
 *                    ai: the triage verdict { sections: [{ section, text }] } (or nothing when the AI is down)
 */
function classify({ english, original, topic, ai } = {}) {
  const asked = TOPIC_SECTION[topic] || null;
  const rules = ruleSections(english, original);
  const aiParts = list(ai && ai.sections).map((p) => ({ section: kindOf(p && (p.section || p.kind)), text: str(p && (p.text || p.english), 600) }))
    .filter((p) => p.section);
  const aiMain = aiParts[0] ? aiParts[0].section : null;
  const distinct = [...new Set(aiParts.map((p) => p.section).filter((s) => ENTRY_SECTIONS.includes(s) || s === 'skills' || s === 'languages'))];
  const out = (section, confidence, parts = [], candidates = []) => ({ section, confidence, parts, candidates, rules, ai: aiMain });

  // a plain skills list at the skills question stays a skills answer
  if (asked === 'skills' && SKILL_LIST.test(str(english || original, 400)) && !rules.some((s) => ENTRY_SECTIONS.includes(s))) return out(null, 'high');
  if (aiMain === 'not_resume') return out(null, 'high');

  // a mixed answer (the AI split it): the part that answers the question stays with it, the others go to their sections
  if (distinct.length >= 2) {
    const main = distinct.includes(asked) ? asked : (rules.find((s) => distinct.includes(s)) || distinct[0]);
    const parts = aiParts.filter((p) => p.section !== main && distinct.includes(p.section) && p.text);
    return out(main === asked ? null : main, 'high', parts);
  }

  // education: a degree said as such stays education, whatever else the rules see
  if (asked === 'education' && eduStrong(english, original) && (!aiMain || aiMain === 'education')) return out(null, 'high');

  const ruleOther = rules.find((s) => s !== asked && (ENTRY_SECTIONS.includes(s) || s === 'languages')) || null;
  const ruleAsked = asked && rules.includes(asked);
  const fits = asked ? fitsTopic(asked, english, original) : true;

  if (aiMain && aiMain !== 'unclear') {
    if (aiMain === asked || (asked === 'experience' && aiMain === 'experience')) {
      // the AI says it answers the question; a certificate / award must still look like one
      if (fits || ruleAsked) return out(null, 'high');
      if (ruleOther) return out(ruleOther, 'high'); // it fails the section's check and the rules say where it goes
      return out('unclear', 'low', [], candidatesOf(asked, rules, aiMain));
    }
    if (aiMain === 'summary' || aiMain === 'skills') {
      if (!asked || asked === aiMain || asked === 'summary' || asked === 'skills') return out(null, 'high');
      if (ruleOther) return out(ruleOther, 'medium');
      return fits ? out(null, 'medium') : out('unclear', 'low', [], candidatesOf(asked, rules, aiMain));
    }
    // the AI puts it elsewhere: sure when the rules agree, or when it can't be the question's section
    if (rules.includes(aiMain) || !fits) return out(aiMain, 'high');
    if (ruleAsked) return out(null, 'medium'); // the rules say it answers the question: the student confirms the AI's idea
    return out(aiMain, 'medium');
  }
  if (aiMain === 'unclear') {
    if (ruleOther && !ruleAsked) return out(ruleOther, 'medium');
    if (fits && (ruleAsked || !rules.length)) return asked === 'certifications' || asked === 'awards' ? out('unclear', 'low', [], candidatesOf(asked, rules, null)) : out(null, 'high');
    return out('unclear', 'low', [], candidatesOf(asked, rules, null));
  }
  // no AI verdict (the AI is down, or an older model reply): the rules alone
  if (ruleOther && !ruleAsked) return out(ruleOther, 'high');
  if (!fits) return out('unclear', 'low', [], candidatesOf(asked, rules, null));
  return out(null, 'high');
}

function candidatesOf(asked, rules, aiMain) {
  const c = [];
  for (const s of [aiMain, ...rules, asked, 'projects', 'experience', 'certifications']) if (s && LABEL[s] && !c.includes(s)) c.push(s);
  return c.slice(0, 3);
}
// a button's text → its section ("a project" → projects)
function sectionOfChoice(text) {
  const t = str(text).toLowerCase().replace(/[.!?]+$/, '');
  for (const [s, l] of Object.entries(LABEL)) if (t === l || t === s || t === SECTION_NAME[s]) return s;
  for (const s of Object.keys(LABEL)) if (new RegExp(`\\b${s.replace(/s$/, '')}`).test(t)) return s;
  if (/\b(job|internship|work)\b/.test(t)) return 'experience';
  if (/\b(course|certificate)\b/.test(t)) return 'certifications';
  if (/\b(society|club)\b/.test(t)) return 'activities';
  return null;
}

module.exports = { classify, ruleSections, fitsTopic, sectionOfChoice, kindOf, LABEL, SECTION_NAME, TOPIC_SECTION, ENTRY_SECTIONS, RULES };
