// utils/sectionCheck.js — does an entry belong in its section? (coach fix: "a project saved as a certificate")
// Shared by the server and the app byte for byte (server: utils/sectionCheck.js, app: app/src/utils/sectionCheck.js;
// tests check they are identical). No AI: plain word rules, the same answer on the phone and the server.
//   certLike(name, issuer)  a certificate or course: a course-like name, a known platform, or an issuer with a name
//                           that doesn't read like something built ("Shopify store for my cousin" is not a certificate)
//   awardLike(title, issuer) an award, prize, position, scholarship or competition
//   projectLike(text)        something the student built or made (a store, an app, a website, a report …)
//   jobLike(text)            a job, internship, tutoring or freelance work
//   misplacedOf(resume)      → [{ field, entryId, title, to }]: certificates / awards that read like a project or a job.
//                           They don't count on the score; the builder and the chat offer "move to …".
'use strict';

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const list = (v) => (Array.isArray(v) ? v : []);

const CERT_WORDS = /\b(certificat\w*|certified|course|courses|diploma|bootcamp|boot camp|workshop|training|nanodegree|specialization|specialisation|programme|program|seminar|licen[cs]e|exam|foundations?|fundamentals|essentials|101|masterclass|short course|online class|level \d|ielts|toefl|gre|gmat|acca|icap|cfa|pmp|ccna|comptia)\b/i;
const PLATFORMS = /\b(coursera|udemy|edx|google|microsoft|aws|amazon|cisco|hubspot|linkedin learning|digiskills|ibm|meta|oracle|khan academy|futurelearn|alison|simplilearn|udacity|datacamp|codecademy|freecodecamp|great learning|skillshare|nust|pitb|navttc|british council|salesforce|tableau|semrush|kaggle|harvard|stanford|mit|cs50|sololearn|w3schools|hackerrank)\b/i;
const AWARD_WORDS = /\b(award\w*|prize|winner|won|runner[- ]up|position|medal|scholarship|dean'?s (?:list|honou?r)|honou?rs?|merit|competition|olympiad|hackathon|contest|champion\w*|trophy|rank(?:ed)?|first|second|third|1st|2nd|3rd|top \d+|distinction|shield|recognition)\b/i;
const BUILT_NOUN = /\b(website|web ?site|web app|app|application|game|bot|chatbot|blog|portfolio|store|shop|e-?commerce|dashboard|system|platform|tool|prototype|api|database|model|robot|plugin|extension|landing page|campaign|brand|logo|survey|report|research|thesis|fyp|final year project)\b/i;
const BUILD_VERB = /\b(built|build|made|make|created|developed|designed|coded|programmed|launched|set up|setup|wrote|ran|started|banaya|banai|banaye|bnaya)\b/i;
const JOB_RE = /\b(worked|working|work at|work for|job|intern(?:ed|ship)?|part[- ]time|full[- ]time|freelanc\w*|fiverr|upwork|tutor(?:ed|ing)?|taught|teaching assistant|employee|employed|naukri|kaam kiya)\b|\b(?:engineer|developer|intern|manager|assistant|associate|analyst|officer|executive|designer|teacher|tutor|consultant|coordinator|accountant|representative|specialist|lead)\s+(?:at|@)\s+\w|[-–]\s*(?:present|now|current)\b/i;

const certLike = (name, issuer) => {
  const n = str(name); const i = str(issuer);
  if (!n) return false;
  if (CERT_WORDS.test(n) || PLATFORMS.test(n) || PLATFORMS.test(i)) return true;
  if (n.split(/\s+/).length > 10) return false;
  return !!i && !BUILT_NOUN.test(n) && !JOB_RE.test(n);
};
const awardLike = (title, issuer) => {
  const t = str(title);
  if (!t) return false;
  if (AWARD_WORDS.test(t)) return true;
  if (t.split(/\s+/).length > 10) return false;
  return !!str(issuer) && !BUILT_NOUN.test(t) && !JOB_RE.test(t);
};
const projectLike = (text) => { const t = str(text); return !!t && (BUILT_NOUN.test(t) && (BUILD_VERB.test(t) || !CERT_WORDS.test(t))); };
const jobLike = (text) => JOB_RE.test(str(text));

function misplacedOf(resume) {
  const r = resume || {};
  const out = [];
  const to = (text) => (projectLike(text) ? 'projects' : jobLike(text) ? 'workExperience' : null);
  list(r.certifications).forEach((c) => {
    if (!c || certLike(c.name, c.organization)) return;
    const where = to(str(c.name) + ' ' + str(c.organization));
    if (where) out.push({ field: 'certifications', entryId: c._id ? String(c._id) : null, title: str(c.name), to: where });
  });
  list(r.awards).forEach((a) => {
    if (!a || awardLike(a.title, a.issuer)) return;
    const where = to(str(a.title) + ' ' + str(a.issuer));
    if (where) out.push({ field: 'awards', entryId: a._id ? String(a._id) : null, title: str(a.title), to: where });
  });
  return out;
}

module.exports = { certLike, awardLike, projectLike, jobLike, misplacedOf, CERT_WORDS, AWARD_WORDS, BUILT_NOUN, BUILD_VERB, JOB_RE, PLATFORMS };
