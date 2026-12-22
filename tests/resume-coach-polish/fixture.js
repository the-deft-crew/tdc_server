// tests/resume-coach-polish/fixture.js: the resume from the phone (scored 89 "ready to send"), rebuilt with made-up
// contact details. Its problems, as seen: "Legalsahulat" twice, one-line projects, a junk project subtitle
// ("raftar application" / "Raftar"), a job with "Present" and no start date, names in small letters.
//   before()        → that resume
//   after(before)   → the same resume once the fixes are done: merged, 2–4 bullets per project, a start date, capitals
const id = (n) => "0000000000000000000000" + String(n).padStart(2, "0");

function before() {
  return {
    _id: id(1),
    settings: { track: "fresher" },
    targetJob: { jobTitle: "MERN Stack Developer" },
    targetJobs: [{ jobTitle: "MERN Stack Developer" }],
    personalInfo: { firstName: "Hamza", lastName: "Example", email: "hamza.example@example.com", phone: "+92 300 0000000", city: "Karachi", linkedin: "linkedin.com/in/hamza-example", github: "github.com/hamza-example" },
    professionalSummary: { summary: "Final-year BS Computer Science student building full-stack web apps with the MERN stack, aiming for a MERN Stack Developer role. Built a legal help platform with a RAG chatbot and a ride-booking app, and works as an intern on the tdc team." },
    education: [{ _id: id(2), institution: "Sample University", degree: "BS Computer Science", startDate: "2021-09-01T00:00:00.000Z", endDate: "2025-06-01T00:00:00.000Z" }],
    workExperience: [{
      _id: id(3), company: "tdc company", position: "software engineer intern", current: true,
      achievements: [
        "Built 6 React Native screens for the student app used by 2,000 students",
        "Fixed 25 bugs reported by the QA team across the booking and events flows",
        "Wrote REST APIs in Node.js and Express for the events module",
      ],
    }],
    projects: [
      { _id: id(4), name: "Legalsahulat", description: "Build website using mern stack and rag based system.", technologies: ["MERN", "RAG"] },
      { _id: id(5), name: "Legal Sahulat", description: "Made a legal help website where users ask questions and a RAG chatbot answers from Pakistani law documents.", technologies: ["React", "Node.js", "MongoDB"] },
      { _id: id(6), name: "Raftar", description: "Ride booking app for students.", technologies: ["raftar application", "Raftar", "React Native", "Firebase"] },
    ],
    skills: ["JavaScript", "React", "React Native", "Node.js", "Express", "MongoDB", "Git", "REST APIs", "Firebase", "Teamwork"].map((name) => ({ name })),
    activities: [{ _id: id(7), organisation: "Sample University Computing Society", role: "Web Lead", startDate: "2023-09-01T00:00:00.000Z", endDate: "2024-06-01T00:00:00.000Z", bullets: ["Led a team of 4 to build the society's event website", "Ran 3 web development workshops for 120 first-year students"] }],
    certifications: [{ _id: id(8), name: "Meta Front-End Developer", organization: "Coursera" }],
    languages: [{ name: "English", proficiency: "Fluent" }, { name: "Urdu", proficiency: "Native" }],
    volunteering: [], awards: [],
  };
}

// what the student ends up with after the fixes (merge, make professional, add start date, capitals)
function after(b) {
  const r = JSON.parse(JSON.stringify(b || before()));
  const legal = { ...r.projects[0], technologies: ["MERN", "RAG", "React", "Node.js", "MongoDB"],
    bullets: [
      "Built Legalsahulat, a legal help website on the MERN stack where users ask legal questions",
      "Added a RAG chatbot that answers from Pakistani law documents",
      "Designed the question flow in React and the API in Node.js with MongoDB",
    ] };
  legal.description = legal.bullets.join("\n");
  const raftar = { ...r.projects[2], technologies: ["raftar application", "Raftar", "React Native", "Firebase"],
    bullets: ["Built Raftar, a ride booking app for students in React Native", "Set up Firebase sign-in and live ride requests", "Tested it with [X] students on campus"] };
  raftar.description = raftar.bullets.join("\n");
  r.projects = [legal, raftar];
  r.workExperience[0] = { ...r.workExperience[0], company: "tdc Company", position: "Software Engineer Intern", startDate: "2024-07-01T00:00:00.000Z" };
  return r;
}

module.exports = { before, after, id };
