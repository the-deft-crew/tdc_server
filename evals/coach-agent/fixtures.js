// evals/coach-agent/fixtures.js — the resumes the eval conversations start from (made-up people, plus the owner's own
// resume problems: the duplicate Legalsahulat, the one-line Raftar project, the tdc job with no start date).
'use strict';
let n = 0;
const id = () => { n += 1; return (`e0a1${String(n).padStart(20, '0')}`).slice(-24); };
const edu = () => ({ _id: id(), institution: 'Mehran University', degree: 'BE Software Engineering', startDate: '2021-09-01T00:00:00.000Z', endDate: '2025-06-01T00:00:00.000Z' });
const person = { firstName: 'Ali', lastName: 'Example', email: 'ali@example.org', phone: '0300 0000000', city: 'Hyderabad' };
const empty = { projects: [], workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [], skills: [] };

const FIXTURES = {
  fresher: () => ({ ...empty, personalInfo: { ...person }, settings: { track: 'fresher' }, targetJob: { jobTitle: 'Software Engineer' }, education: [edu()], skills: [{ name: 'JavaScript' }] }),
  fresherGrade: () => ({ ...FIXTURES.fresher(), education: [{ ...edu(), grade: '3.2' }] }),
  withProject: () => ({ ...FIXTURES.fresher(), projects: [{ _id: id(), name: 'Bazaar', bullets: ['Built a marketplace app for local sellers with React', 'Added a seller dashboard'], technologies: ['React'] }] }),
  twoProjects: () => ({ ...FIXTURES.fresher(), projects: [
    { _id: id(), name: 'Bazaar', bullets: ['Built a marketplace app for local sellers with React', 'Added a seller dashboard'], technologies: ['React'] },
    { _id: id(), name: 'Raahi', bullets: ['Built a bus timing app with Flutter', 'Showed live bus times for 3 routes'], technologies: ['Flutter'] },
  ] }),
  duplicate: () => ({ ...FIXTURES.fresher(), projects: [
    { _id: id(), name: 'Legalsahulat', bullets: ['Built a legal help website for citizens', 'Added lawyer search by city'], technologies: ['React'] },
    { _id: id(), name: 'Legal Sahulat', bullets: ['Built a legal help website', 'Wrote the Node.js backend'], technologies: ['Node.js'] },
  ] }),
  experienced: () => ({ ...empty, personalInfo: { ...person }, settings: { track: 'experienced' }, targetJob: { jobTitle: 'Backend Developer' }, education: [edu()], skills: [{ name: 'Node.js' }, { name: 'MongoDB' }],
    workExperience: [{ _id: id(), company: 'Systems Ltd', position: 'Junior Developer', startDate: '2022-01-01T00:00:00.000Z', endDate: '2024-01-01T00:00:00.000Z', achievements: ['Built REST APIs with Node.js', 'Fixed bugs in the billing module'] }] }),
  withTutoring: () => ({ ...FIXTURES.fresher(), activities: [{ _id: id(), organisation: 'Home Tuition', role: 'Tutor', bullets: ['Taught O level maths to 3 students'] }] }),
  // the owner's resume, as the app showed it
  owner: () => ({ ...empty, personalInfo: { ...person }, settings: { track: 'fresher' }, targetJob: { jobTitle: 'Full Stack Developer' }, education: [edu()], skills: [{ name: 'React' }, { name: 'Node.js' }],
    projects: [
      { _id: id(), name: 'Legalsahulat', bullets: ['Built a legal help platform for citizens with React', 'Added lawyer search by city'], technologies: ['React'] },
      { _id: id(), name: 'Legal Sahulat', bullets: ['Built a legal help website', 'Wrote the Node.js backend for case requests'], technologies: ['Node.js'] },
      { _id: id(), name: 'Raftar', description: 'raftar app', technologies: [] },
    ],
    workExperience: [{ _id: id(), company: 'tdc', position: 'Software Intern', endDate: '2024-12-01T00:00:00.000Z', achievements: ['Built APIs for the student app', 'Fixed bugs in the admin portal'] }] }),
  long: () => ({ ...FIXTURES.twoProjects(), professionalSummary: { summary: 'Software engineering student who builds web and mobile apps with React and Flutter, and has led a university coding society for two years.' },
    projects: [...FIXTURES.twoProjects().projects,
      { _id: id(), name: 'Hisaab', bullets: ['Built an expense tracker with Flutter', 'Added monthly charts', 'Stored data with SQLite', 'Wrote unit tests'], technologies: ['Flutter', 'SQLite'] },
      { _id: id(), name: 'Weather Bot', bullets: ['Made a Telegram bot that sends weather', 'Used a free weather API'], technologies: ['Python'] },
      { _id: id(), name: 'Portfolio', bullets: ['Made a personal website', 'Hosted it on GitHub Pages'], technologies: ['HTML', 'CSS'] }],
    activities: [{ _id: id(), organisation: 'Mehran Coding Society', role: 'President', bullets: ['Led a team of 12 organisers', 'Ran 6 coding contests', 'Hosted 3 workshops', 'Raised sponsorship from 2 companies'] }],
    volunteering: [{ _id: id(), organisation: 'Edhi Foundation', role: 'Volunteer', bullets: ['Distributed food in the 2022 floods', 'Packed relief boxes'] }],
    certifications: [{ _id: id(), name: 'Meta Front-End Developer', organization: 'Coursera' }, { _id: id(), name: 'Google Data Analytics', organization: 'Coursera' }],
    awards: [{ _id: id(), title: 'Best Final Year Project', issuer: 'Mehran University' }] }),
};

module.exports = { FIXTURES };
