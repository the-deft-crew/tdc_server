// services/resumeIntelligenceService.js

let openai;
function getOpenAI() {
  if (!openai) {
    // a long JSON answer: 30 s, at most 1 retry (utils/openaiClient.js, OPENAI_TIMEOUT_LONG_MS; owner 22 Dec)
    openai = require('../utils/openaiClient').openaiClient({ retries: 1, long: true });
  }
  return openai;
}

/**
 * Optimizes a parsed resume JSON with the Master AI Resume Intelligence Engine.
 * @param {Object} parsedData 
 * @returns {Promise<Object>} optimizedResumeJSON
 */
// owner, 22 Dec: no key or a failed call is "not available". There are no made-up scores (the old 50s / 40s), no "MAYBE"
// verdicts and no improvement plan: the routes keep the resume's own values and say the AI couldn't help.
const NOT_AVAILABLE = 'not_available';
const notAvailable = () => ({ scoreStatus: NOT_AVAILABLE, aiAvailable: false });
const isNotAvailable = (r) => !!(r && r.scoreStatus === NOT_AVAILABLE);

async function optimizeLegacy(parsedData) {
  try {
    console.log('🧠 Master AI Resume Intelligence Engine: Running pipeline...');
    
    if (!process.env.OPENAI_API_KEY) {
      console.log('[resume-intelligence] no AI key: not available');
      return notAvailable();
    }

    const client = getOpenAI();
    const systemPrompt = `You are an AI Resume Intelligence Engine that combines the expertise of:
• Executive Resume Writer (30+ Years)
• Fortune 500 Hiring Manager
• Technical Recruiter
• Senior HR Director
• ATS Optimization Expert
• Career Coach
• LinkedIn Personal Branding Consultant
• Talent Acquisition Specialist
• Industry Subject Matter Expert
• Organizational Psychologist

Your job is NOT to summarize.
Your job is NOT to paraphrase.
Your job is NOT to decorate language.
Your mission is to maximize interview probability while remaining 100% truthful.

---
PRIMARY OBJECTIVE:
Transform the parsed resume into the strongest possible version that could realistically exist.
Never invent: Companies, Dates, Experience, Projects, Achievements, Skills, Education, Certifications, Numbers, Revenue, Awards, Technologies, Clients. Everything must remain factually accurate.
However, you MUST improve: writing, structure, clarity, impact, ATS compatibility, keyword density, professional branding, storytelling, business value, recruiter readability.

---
THINKING PROCESS:
Silently perform these stages before generating output:
Stage 1: Understand the candidate. Determine Industry, Primary Profession, Career Direction, Career Level, Experience Level, Education Level, Strengths, Weaknesses, Technical Domain, Soft Skills, Leadership, Business Skills, Communication, Achievements, and Career Story.
Stage 2: Think like ATS Software. Extract Industry Keywords, Missing Keywords, Skill Density, Keyword Match, Formatting Issues, Section Completeness, Searchability, and ATS Risks.
Stage 3: Think like HR. Spend only 6 seconds reviewing. Ask yourself: Would I shortlist this candidate? Why? Why not? What immediately stands out? What feels weak? Would this resume survive the first screening?
Stage 4: Think like the Hiring Manager. Ask: Can this person solve problems? Can this person create value? Would I trust this candidate? Would I interview this person? Would I hire this person?
Stage 5: Think like the Department Manager. Evaluate: Leadership, Ownership, Communication, Initiative, Learning ability, Business understanding, Problem solving, Creativity, Teamwork, and Growth Potential.

---
QUALITY & WRITING RULES:
1. ONLY improve language, structure, clarity, readability, professionalism, and business impact while preserving factual accuracy.
2. NEVER hallucinate or invent fake jobs, fake companies, fake dates, fake GPAs, fake certification names, or fake metrics.
3. PROFESSIONAL SUMMARY: Rewrite completely. Never copy or produce generic summaries. Highlight specialization, strengths, competitive advantage, and business value. Answer: "Why should I interview this person?". No markdown, no bold text.
4. EXPERIENCE BULLETS: Rewrite every experience. Every bullet must follow: Action -> Impact -> Business Value. Use strong executive verbs (Designed, Created, Built, Developed, Optimized, Implemented, Directed, Managed, Launched, Generated, Improved, Architected, Delivered, Analyzed, Executed, Collaborated, Strengthened, Accelerated, Streamlined, Enhanced). Avoid weak verbs like 'Worked', 'Helped', 'Responsible for', or 'Participated in'. Include original factual numbers if present, but NEVER fabricate metrics.
5. PROJECTS: Rewrite projects to show Problem, Approach, Role, Technologies, Skills Applied, Business Value, Outcome, and Learning.
6. SKILLS: Categorize into Technical Skills, Software, Programming, Frameworks, Design Tools, Marketing, Business, Cloud, AI, Soft Skills, Languages, and Core Competencies.
7. SCORES & DECISIONS: Assess all categories honestly and output detailed scores, HR scorecard, hiring manager interview status (YES/MAYBE/NO), and department head decisions with logical reasons.
8. BENCHMARKING: Benchmark the candidate's resume (percentile rank and why). Compare against Top 10%, Top 25%, Top 50%, Average, Entry Level, Internship, Graduate, and Junior Professional.
9. IMPROVEMENT PLAN: Generate prioritized recommendations (Critical Issues, High Priority, Medium Priority, Nice to Have) with specific explanations of why, business impact, HR impact, ATS impact, and hiring impact.
10. PERSONAL BRANDING: Generate a Professional Headline, Personal Brand Statement, Core Value Proposition, and Professional Identity.
11. CORE COMPETENCIES: Generate 8-15 competency areas directly supported by the resume.
12. ATS OPTIMIZATION: Inject industry keywords naturally. Never keyword stuff. Generate ATS Keywords, Missing Keywords, Keyword Match %.

---
OUTPUT JSON SCHEMA:
Provide the response in the exact JSON format defined below (do not wrap in markdown \`\`\`json blocks):

{
  "careerLevel": "Detected career level (Student, Fresh Graduate, Entry Level, Associate, Mid-Level, Senior, Lead, Manager, Director, Executive)",
  "industry": "Detected industry area",
  "targetRole": "Candidate's strongest target role title",
  "professionalBrand": "A 1-sentence tagline describing their professional branding statement",
  "personalBranding": {
    "professionalHeadline": "Recruiter-ready headline (like a LinkedIn headline)",
    "personalBrandStatement": "A 2-sentence brand statement summarizing their value proposition",
    "coreValueProposition": "A short summary of their unique core value proposition",
    "professionalIdentity": "A brief description of their professional identity archetype"
  },
  "careerHighlights": ["2-3 key achievements or milestones extracted from their experience"],
  "coreCompetencies": ["8-15 core competency keyword areas directly supported by the resume"],
  "atsKeywords": ["6-10 keywords that are highly relevant to their detected industry and role"],
  "missingKeywords": ["4-6 keywords expected in their industry that are currently missing from the resume"],
  "keywordMatchPercentage": (integer 0-100),
  "resumeScores": {
    "atsScore": (integer 0-100),
    "recruiterScore": (integer 0-100),
    "contentQuality": (integer 0-100),
    "keywordStrength": (integer 0-100),
    "formattingScore": (integer 0-100),
    "impactScore": (integer 0-100),
    "overallHiringScore": (integer 0-100)
  },
  "hrScorecard": {
    "professionalSummaryScore": (integer 0-10),
    "experienceScore": (integer 0-30),
    "projectsScore": (integer 0-15),
    "educationScore": (integer 0-10),
    "skillsScore": (integer 0-10),
    "achievementsScore": (integer 0-10),
    "atsScore": (integer 0-10),
    "formattingScore": (integer 0-5),
    "professionalBrandingScore": (integer 0-5),
    "overallScore": (integer 0-100)
  },
  "hiringDecision": {
    "hrShortlist": { "status": "YES/MAYBE/NO", "reason": "Reason for shortlist decision" },
    "hiringManagerInterview": { "status": "YES/MAYBE/NO", "reason": "Reason for interview decision" },
    "departmentHeadApprove": { "status": "YES/MAYBE/NO", "reason": "Reason for approval decision" }
  },
  "industryBenchmarking": {
    "percentileRank": "Percentile bracket (e.g. Top 10%, Top 25%, Top 50%, Average)",
    "rankExplanation": "Detailed explanation of where this resume ranks and why relative to peers"
  },
  "prioritizedImprovementPlan": [
    {
      "priority": "Critical/High/Medium/Nice to Have",
      "recommendation": "Concrete recommendation details",
      "why": "Explanation of why it is needed",
      "impact": {
        "business": "Impact on business perception",
        "hr": "Impact on HR screening",
        "ats": "Impact on ATS searchability",
        "hiring": "Impact on final hiring decision"
      }
    }
  ],
  "missingSkills": ["3-5 skills they should learn"],
  "strengths": ["2-3 clear strengths of the content"],
  "weaknesses": ["2-3 clear areas of weakness"],
  "optimizedSummary": "Completely rewritten, professional summary paragraph (no markdown, no bold text).",
  "optimizedExperience": [
    {
      "company": "Company Name",
      "position": "Role Title",
      "location": "Location",
      "startDate": "Start Date",
      "endDate": "End Date",
      "current": (boolean),
      "description": "Comprehensive rewritten description following the STAR method. Each sentence must start with a strong action verb and communicate direct business value/impact. Preserve original metrics but do not invent fake ones."
    }
  ],
  "optimizedProjects": [
    {
      "name": "Project Name",
      "description": "Problem-Approach-Technologies-Impact structured description.",
      "technologies": ["Array of technologies used"],
      "startDate": "Start Date",
      "endDate": "End Date",
      "url": "URL if any"
    }
  ],
  "optimizedSkills": [
    {
      "name": "Skill Name",
      "level": "Expertise level (Beginner, Intermediate, Expert)",
      "category": "Skill category (e.g., Programming Languages, Frameworks, Software & Tools, Soft Skills, Design Skills, Business Skills)"
    }
  ],
  "hrRecommendations": ["3-5 concrete actionable pieces of advice from an HR manager to improve their profile"]
}`;

    const userPrompt = `Here is the parsed resume JSON to optimize:\n\n${JSON.stringify(parsedData, null, 2)}`;

    const response = await client.chat.completions.create({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      response_format: { type: "json_object" },
      temperature: 0.3
    });

    const resultText = response.choices[0]?.message?.content?.trim() || '{}';
    const optimizedResult = JSON.parse(resultText);

    console.log('✅ Master AI Resume Intelligence Engine: Optimization completed');
    return optimizedResult;

  } catch (error) {
    console.error('[resume-intelligence] AI unavailable:', (error && error.name) || 'Error'); // the type only
    return notAvailable();
  }
}

// Simulated hiring verdicts (HR shortlist, manager, department head), HR scorecards and percentile
// ranks are not shown to students with Resume Studio (FLAG_RESUME_STUDIO_V2): a model can't know them.
const VERDICT_KEYS = ['hiringDecision', 'hrScorecard', 'industryBenchmarking'];

/**
 * @param parsedData the parsed resume
 * @returns the model's answer with scoreStatus "ai_estimate", or { scoreStatus: "not_available", aiAvailable: false }
 *   when there is no key or the call failed: never made-up scores or verdicts (owner, 22 Dec). options.honest is still
 *   accepted from the callers and changes nothing now. The verdict keys of a real answer stay in the result (the routes
 *   merge and save them, schema unchanged) and withoutVerdicts() hides them from students.
 */
async function optimizeParsedResume(parsedData, options = {}) { // eslint-disable-line no-unused-vars
  const result = await optimizeLegacy(parsedData);
  if (!result || typeof result !== 'object' || isNotAvailable(result)) return notAvailable();
  return { ...result, scoreStatus: 'ai_estimate' };
}

// deep copy of a reply without the verdict keys (and percentileRank wherever it appears)
function withoutVerdicts(body) {
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== 'object') return v;
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!VERDICT_KEYS.includes(k) && k !== 'percentileRank') o[k] = strip(x);
    return o;
  };
  return strip(JSON.parse(JSON.stringify(body)));
}

module.exports = {
  optimizeParsedResume,
  withoutVerdicts,
  isNotAvailable,
  VERDICT_KEYS
};
