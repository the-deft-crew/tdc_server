# Resume coach v4

The new app's resume builder: one score (V4), a recruiter check and AI writing help.

## Score (utils/resumeScoreV4.js)

Pure, no AI. The same file is in the app (`app/src/utils/resumeScoreV4.js`, byte-identical; tests check it).

| part | experienced | fresher |
|---|---|---|
| contact | 8 | 8 |
| summary | 10 | 10 |
| experience (fresher: activities, volunteering, internships) | 22 | 11 |
| projects | 15 | 26 |
| education | 12 | 12 |
| skills | 10 | 10 |
| page | 13 | 13 |
| ATS basics | 10 | 10 |

Caps: under 30% of a page → 35 at most; 30–60% → 35 to 69; past one page or an empty section/entry → 84 at most.
Labels: 0–39 needs work, 40–69 getting there, 70–84 strong, 85+ ready to send. The page is the measured preview when
it matches the current layout, else a line estimate (never 0).

The recruiter check follows the score: under 40 likely rejected, 40–69 maybe, 70+ likely shortlisted only with nothing
empty, the page at least 60% full and a target role; always three reasons, each with a fix.

## AI writing help (services/resumeAssist.js)

`POST /api/resume/ai/assist/bullets | summary | skills`, flag `resumeCoachV4` (student default), plus `resumeV2` and
`resumeCoach`. Numbers the student didn't give become `[X]`; options that add dates, links, names, skills or claims are
dropped. Logs carry counts only.

## Settings (Railway variables)

- `OPENAI_MODEL_ASSIST`: model for the writing help (default `gpt-4o-mini`).
- `RATE_LIMIT_RESUME_ASSIST_DAY_MAX`: writing-help calls per student per day (default 30).
- `OPENAI_TIMEOUT_MS`: timeout of the resume AI clients (resumeAi, resumeCoach / feedback, resumeWriter), default
  15000, 1000–120000. One retry at most.
- `OPENAI_TIMEOUT_LONG_MS`: timeout of the long answers (resumeIntelligence, resumeTailor), default 30000,
  1000–120000. One retry at most.

When the AI fails, resumeIntelligenceService returns "not available" (no made-up score or verdict); the new app (header
`X-Resume-Client` with `coach-v4`) never receives AI hiring verdicts or percentiles.
