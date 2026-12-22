// tests/resume-score-v4/fixtures.js — sample resumes for the V4 score (mock data only: example.org, made-up names)
let n = 0;
const id = () => (++n).toString(16).padStart(24, "0");
const contact = (extra) => ({ firstName: "Ayesha", lastName: "Example", email: "ayesha@example.org", phone: "0300 0000000", city: "Karachi", ...extra });

// the owner's case: personal details + 1 experience + 1 project, about a quarter of a page
const quarter = (track) => ({
  personalInfo: contact({ title: "Marketing intern" }),
  settings: { track },
  workExperience: [{ _id: id(), position: "Cashier", company: "Cafe", startDate: "2024-01-01", current: true, achievements: ["Served customers at the counter and handled cash"] }],
  projects: [{ _id: id(), name: "Society Instagram", bullets: ["Designed posts in Canva for the society page"] }],
});

const strongFresher = () => ({
  personalInfo: contact({ linkedin: "linkedin.com/in/example" }),
  targetJob: { jobTitle: "Social media marketing intern" },
  settings: { track: "fresher" },
  professionalSummary: { summary: "Final-year BBA student at Example University who ran the Business Society's Instagram and grew it with weekly campaigns. Looking for a social media marketing internship to plan content, write captions and report on results." },
  education: [{ _id: id(), institution: "Example University", degree: "BBA", fieldOfStudy: "Marketing", startDate: "2022-09-01", endDate: "2026-06-01", grade: "3.4 CGPA", achievements: ["Dean's list in 2024 for a 3.6 semester GPA"] }],
  projects: [
    { _id: id(), name: "Orientation week campaign", technologies: ["Canva", "Instagram"], bullets: ["Designed 12 Instagram posts in Canva for the Business Society's orientation week", "Wrote captions and scheduled posts 3 times a week for 4 weeks", "Reached 2,400 accounts, double the society's usual weekly reach"] },
    { _id: id(), name: "Brand audit of a local cafe", technologies: ["Excel", "Google Forms"], bullets: ["Surveyed 60 customers with Google Forms on how they found the cafe", "Analysed the answers in Excel and presented 3 posting ideas to the owner", "Graded A for the Marketing Principles final project"] },
    { _id: id(), name: "Content calendar for a charity drive", technologies: ["Notion"], bullets: ["Planned a 2-week content calendar in Notion for a clothes drive", "Coordinated 4 volunteers who filmed short videos for Instagram Reels"] },
  ],
  activities: [{ _id: id(), role: "Social media lead", organisation: "Business Society", startDate: "2024-09-01", current: true, bullets: ["Led a team of 3 who post the society's events every week", "Organised a Canva workshop attended by 45 students"] }],
  volunteering: [{ _id: id(), role: "Volunteer", organisation: "Food drive", bullets: ["Packed and delivered 120 ration bags over 2 weekends"] }],
  skills: ["Social Media Marketing", "Content Creation", "Copywriting", "Canva", "Excel", "Google Forms", "Notion", "Communication"].map((name) => ({ name })),
  languages: [{ name: "English" }, { name: "Urdu" }],
});

const strongExperienced = () => ({
  personalInfo: contact({ firstName: "Bilal", linkedin: "linkedin.com/in/example2", github: "github.com/example2" }),
  targetJob: { jobTitle: "Backend engineer" },
  settings: { track: "experienced" },
  professionalSummary: { summary: "Backend engineer with two years building payment APIs in Node.js and MongoDB at Sample Payments. Looking for a backend engineer role where reliable services and clear code matter, building on work that cut refund time for merchants." },
  education: [{ _id: id(), institution: "Example Institute of Technology", degree: "BS Computer Science", startDate: "2018-09-01", endDate: "2022-06-01", grade: "3.2 CGPA" }],
  workExperience: [
    { _id: id(), position: "Backend Engineer", company: "Sample Payments", startDate: "2023-07-01", current: true, achievements: ["Built the refunds service in Node.js used by 40 merchants every day", "Cut the refund API response time from 900 ms to 250 ms with MongoDB indexes", "Wrote integration tests that raised coverage from 45% to 80%", "Reviewed pull requests for 3 junior engineers each week"] },
    { _id: id(), position: "Software Engineering Intern", company: "Example Labs", startDate: "2022-06-01", endDate: "2023-06-01", achievements: ["Developed 6 REST endpoints in Express for the internal HR tool", "Migrated 2 cron jobs to a queue, ending missed nightly runs", "Documented the API in Swagger for 2 frontend teams"] },
  ],
  projects: [{ _id: id(), name: "Open-source rate limiter", technologies: ["Node.js", "Redis"], bullets: ["Built a Redis rate limiter package downloaded 1,200 times on npm", "Wrote the docs and 30 unit tests with Jest"] }],
  skills: ["Node.js", "Express", "MongoDB", "Redis", "REST APIs", "Jest", "Docker", "Git"].map((name) => ({ name })),
  certifications: [{ name: "MongoDB Developer" }],
});

const weakFresher = () => ({
  personalInfo: contact({}),
  targetJob: { jobTitle: "Marketing intern" },
  settings: { track: "fresher" },
  education: [{ _id: id(), institution: "Example University", degree: "BBA", endDate: "2026-06-01" }],
  projects: [{ _id: id(), name: "Group project", bullets: ["I worked on the project with my team"] }],
  skills: [{ name: "Communication" }, { name: "Teamwork" }],
});

module.exports = { quarter, strongFresher, strongExperienced, weakFresher, empty: () => ({}) };
