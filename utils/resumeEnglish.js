// utils/resumeEnglish.js — fix/coach-input: the resume itself is always English.
// Shared by the server and the app byte for byte (server: utils/resumeEnglish.js, app: app/src/utils/resumeEnglish.js).
// Urdu script, Sindhi script and Roman Urdu are fine as INPUT (typed or spoken to the coach), never on the resume:
//   - nonLatin(text): a letter of another script (Urdu / Sindhi / Arabic, Devanagari, and the other common scripts)
//   - romanUrdu(text): a line written in Roman Urdu ("maine ek shopify store banaya"): 2+ common Roman Urdu words that
//     make up at least a fifth of the line, or "ke liye". Names ("Mehran University", "Karachi") never match.
//   - notEnglish(resume): every text on the resume that isn't English, with where it is (the score's fix, the guard)
//   - englishOnly(resume): a copy for printing with those lines left out (the PDF and the preview never print them)
// No AI here: the server's save guard (services/resumeEnglishGuard.js) translates; the app shows the note.

const R = require('./resumeRender');
const { nonLatin, scriptOf, romanUrdu, notEnglish, englishOnly, CONTENT, LINE_KEY } = R.english; // the core lives in the renderer (it must stay import-free)

const SECTION_LABEL = { personalInfo: 'your details', professionalSummary: 'summary', targetJob: 'the job you want', targetJobs: 'the job you want', workExperience: 'experience', education: 'education', projects: 'projects', skills: 'skills', certifications: 'certificates', awards: 'awards', languages: 'languages', activities: 'activities', volunteering: 'volunteering', achievements: 'achievements', coursework: 'coursework', interests: 'interests', references: 'references' };

const NOT_ENGLISH_TEXT = "this line isn't in English";
const NOT_ENGLISH_MESSAGE = 'please write this part in English or try again';
const sectionLabel = (f) => SECTION_LABEL[f] || 'your resume';

module.exports = { nonLatin, scriptOf, romanUrdu, notEnglish, englishOnly, sectionLabel, NOT_ENGLISH_TEXT, NOT_ENGLISH_MESSAGE, CONTENT, LINE_KEY };
