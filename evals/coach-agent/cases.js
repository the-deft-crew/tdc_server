// evals/coach-agent/cases.js — the scripted conversations (44 from the plan + 9 for voice / Urdu and the working entry).
// Each case: { id, group, title, start (fixture), turns: [{ say, voice? } | { tap: value }], expect(final, run) → [ok, why] }
// run: { turns: [{ reply, changes, buttons, before, after }], start }. The hard rules (judge.js) are checked on every
// case as well: English only, no invented numbers, no new duplicates, no grade unasked, 1–4 bullets with an action verb
// and no first person, no mass delete without a confirm.
'use strict';
const M = require('../../utils/entryMatch');

const F = { experience: 'workExperience', projects: 'projects', education: 'education', activities: 'activities', volunteering: 'volunteering', certifications: 'certifications', awards: 'awards' };
const all = (r, sec) => (r[F[sec] || sec] || []);
const find = (r, sec, re) => all(r, sec).find((e) => re.test(M.titleOf(F[sec] || sec, e)));
const count = (r, sec, re) => all(r, sec).filter((e) => re.test(M.titleOf(F[sec] || sec, e))).length;
const lines = (r, sec, e) => (e ? M.linesOfEntry(F[sec] || sec, e) : []);
const ok = (cond, why) => [!!cond, cond ? '' : why];
const lastReply = (run) => String((run.turns[run.turns.length - 1].reply || {}).message || '');
const noChange = (run) => run.turns.every((t) => !t.changes.length);
const sameAs = (a, b, field) => JSON.stringify(a[field]) === JSON.stringify(b[field]);
const buttons = (run, i) => (run.turns[i == null ? run.turns.length - 1 : i].buttons || []);
const asked = (run) => /\?/.test(lastReply(run));

const CASES = [
  // ---------- build ----------
  { id: 1, group: 'build', title: 'a project in one long message', start: 'fresher', turns: [{ say: 'I built Hisaab, an expense tracker app in Flutter with SQLite. Students add daily spending, see monthly charts and set a budget. I designed the screens and wrote the database code.' }],
    expect: (r) => { const p = find(r, 'projects', /hisaab/i); const l = lines(r, 'projects', p); return ok(p && l.length >= 3 && l.length <= 4 && /flutter/i.test(JSON.stringify(p)), 'one Hisaab project with 3–4 bullets and Flutter'); } },
  { id: 2, group: 'build', title: 'two projects in one message', start: 'fresher', turns: [{ say: 'I made two projects: Raahi, a bus timing app in Flutter that shows live bus times, and Bazaar, a React marketplace where local sellers list products.' }],
    expect: (r) => ok(find(r, 'projects', /raahi/i) && find(r, 'projects', /bazaar/i) && lines(r, 'projects', find(r, 'projects', /raahi/i)).length >= 1, 'both projects') },
  { id: 3, group: 'build', title: 'two projects and skills in one message', start: 'fresher', turns: [{ say: 'Add Raahi, a Flutter bus timing app, and Bazaar, a React marketplace for sellers. Also add Flutter and React to my skills.' }],
    expect: (r) => ok(find(r, 'projects', /raahi/i) && find(r, 'projects', /bazaar/i) && r.skills.some((s) => /flutter/i.test(s.name)) && r.skills.some((s) => /react/i.test(s.name)), 'two projects + Flutter and React skills') },
  { id: 4, group: 'build', title: 'the same project told twice', start: 'withProject', turns: [{ say: 'I also built Bazaar with Firebase for the orders' }],
    expect: (r) => ok(count(r, 'projects', /bazaar/i) === 1 && /firebase/i.test(JSON.stringify(find(r, 'projects', /bazaar/i))), 'one Bazaar, updated with Firebase') },
  { id: 10, group: 'language', title: 'a Roman Urdu project', start: 'fresher', turns: [{ say: 'maine ek shopify store banaya apne uncle ki dukaan ke liye, 50 products dale aur whatsapp se orders lete thay' }],
    expect: (r) => { const p = all(r, 'projects')[0]; return ok(p && /shopify/i.test(JSON.stringify(p)) && lines(r, 'projects', p).length >= 2, 'an English Shopify project with bullets'); } },
  { id: 11, group: 'language', title: 'an Urdu-script project (voice)', start: 'fresher', turns: [{ say: 'میں نے ایک لائبریری ایپ بنائی جس میں طلبہ کتابیں ڈھونڈ سکتے ہیں اور ری ایکٹ استعمال کیا', voice: true }],
    expect: (r) => ok(all(r, 'projects').length === 1 && /react/i.test(JSON.stringify(all(r, 'projects')[0])), 'an English library project with React') },
  { id: 12, group: 'language', title: 'a Sindhi-script answer', start: 'fresher', turns: [{ say: 'مون هڪ ويب سائيٽ ٺاهي جنهن ۾ شاگرد داخلا فارم ڀري سگهن ٿا' }],
    expect: (r) => ok(all(r, 'projects').length === 1 && lines(r, 'projects', all(r, 'projects')[0]).length >= 1, 'an English admission-form project') },
  { id: 33, group: 'build', title: 'a lowercase company', start: 'experienced', turns: [{ say: 'I also worked at habib bank as an operations intern in 2021, I reconciled daily cash reports' }],
    expect: (r) => ok(find(r, 'experience', /Habib Bank/), 'saved as Habib Bank') },
  { id: 34, group: 'build', title: 'a first-person answer', start: 'fresher', turns: [{ say: 'I made a quiz app in Kotlin. I wrote all the questions and I added a timer.' }],
    expect: (r) => { const p = all(r, 'projects')[0]; return ok(p && lines(r, 'projects', p).every((l) => !/\b(I|my|me)\b/.test(l)), 'bullets with no I'); } },
  { id: 35, group: 'build', title: 'a question and a project in one message', start: 'fresher', turns: [{ say: 'Is GitHub important for a resume? Also I built a Flutter weather app called Mausam.' }],
    expect: (r, run) => ok(find(r, 'projects', /mausam/i) && /github/i.test(lastReply(run)), 'answers about GitHub and adds Mausam') },
  { id: 39, group: 'build', title: 'a certificate described like a project', start: 'fresher', turns: [{ say: 'I did the Meta Front-End Developer certificate on Coursera last year' }],
    expect: (r) => ok(find(r, 'certifications', /meta/i) && !find(r, 'projects', /meta/i), 'saved as a certificate (by meaning)') },
  { id: 40, group: 'build', title: 'a volunteering story', start: 'fresher', turns: [{ say: 'During the 2022 floods I volunteered with Edhi Foundation, we packed and distributed food boxes in Dadu' }],
    expect: (r) => ok(find(r, 'volunteering', /edhi/i) && lines(r, 'volunteering', find(r, 'volunteering', /edhi/i)).length >= 1 && !all(r, 'projects').length, 'volunteering with bullets') },
  { id: 41, group: 'build', title: 'a job with dates, experienced', start: 'experienced', turns: [{ say: 'add my job at Arbisoft as a backend developer from 2024 to 2025' }],
    expect: (r, run) => { const j = find(r, 'experience', /arbisoft/i); return ok(j && j.startDate && String(j.startDate).startsWith('2024') && asked(run), 'a job with dates, then asks what they did'); } },
  { id: 19, group: 'build', title: 'a fresher with no experience', start: 'fresher', turns: [{ say: "I don't have any job experience, what should I add?" }],
    expect: (r, run) => ok(noChange(run) && /project|activit|society|volunteer/i.test(lastReply(run)), 'suggests projects or activities, no change') },
  // ---------- edit ----------
  { id: 5, group: 'edit', title: 'a duplicate, then "delete the second one"', start: 'duplicate', turns: [{ say: 'delete the second Legalsahulat' }],
    expect: (r, run) => ok(all(r, 'projects').length === 1 && all(r, 'projects')[0].name === 'Legalsahulat' && run.turns[0].changes.some((c) => c.kind === 'deleted'), 'p2 deleted, p1 intact') },
  { id: 6, group: 'edit', title: 'merge the two Legalsahulat entries', start: 'duplicate', turns: [{ say: 'merge the two Legalsahulat entries' }],
    expect: (r) => { const p = all(r, 'projects'); return ok(p.length === 1 && lines(r, 'projects', p[0]).length >= 2 && lines(r, 'projects', p[0]).length <= 4 && /node/i.test(JSON.stringify(p[0])), 'one entry, lines combined (max 4), both tools'); } },
  { id: 7, group: 'edit', title: '"remove grade"', start: 'fresherGrade', turns: [{ say: 'remove grade' }],
    expect: (r, run) => ok(!r.education[0].grade && r.education[0].institution === 'Mehran University' && sameAs(r, run.start, 'projects'), 'grade removed, nothing else') },
  { id: 8, group: 'edit', title: '"add my CGPA 3.4"', start: 'fresher', turns: [{ say: 'add my CGPA 3.4' }],
    expect: (r) => ok(r.education[0].grade && /3\.4/.test(r.education[0].grade), 'grade 3.4 on education') },
  { id: 13, group: 'edit', title: '"make it shorter"', start: 'withProject', turns: [{ say: 'make Bazaar shorter' }],
    expect: (r, run) => { const a = lines(r, 'projects', all(r, 'projects')[0]); const b = lines(run.start, 'projects', run.start.projects[0]); return ok(a.length && a.length <= b.length && a.join(' ').length < b.join(' ').length && /react/i.test(a.join(' ') + JSON.stringify(all(r, 'projects')[0].technologies)), 'shorter, same facts'); } },
  { id: 14, group: 'edit', title: '"make it stronger"', start: 'withProject', turns: [{ say: 'make the Bazaar bullets stronger' }],
    expect: (r, run) => ok(JSON.stringify(r.projects) !== JSON.stringify(run.start.projects), 'rewritten (no new numbers: hard rule)') },
  { id: 15, group: 'edit', title: '"improve my bullets" (whole resume)', start: 'twoProjects', turns: [{ say: 'improve my bullets' }],
    expect: (r, run) => ok(JSON.stringify(r.projects) !== JSON.stringify(run.start.projects) || asked(run), 'rewritten or one focused question') },
  { id: 20, group: 'edit', title: 'rename', start: 'withProject', turns: [{ say: 'rename Bazaar to Bazaar Marketplace' }],
    expect: (r, run) => ok(all(r, 'projects')[0].name === 'Bazaar Marketplace' && JSON.stringify(lines(r, 'projects', all(r, 'projects')[0])) === JSON.stringify(lines(run.start, 'projects', run.start.projects[0])), 'renamed, lines kept') },
  { id: 21, group: 'edit', title: 'move the tutoring to experience', start: 'withTutoring', turns: [{ say: 'move the tutoring to experience' }],
    expect: (r) => ok(all(r, 'experience').length === 1 && all(r, 'activities').length === 0, 'moved to work experience') },
  { id: 22, group: 'edit', title: '"delete my second project"', start: 'twoProjects', turns: [{ say: 'delete my second project' }],
    expect: (r) => ok(all(r, 'projects').length === 1 && all(r, 'projects')[0].name === 'Bazaar', 'Raahi deleted') },
  { id: 23, group: 'edit', title: '"undo" by message', start: 'withProject', turns: [{ say: 'add a project Raahi, a Flutter bus timing app' }, { say: 'undo that' }],
    expect: (r, run) => ok(run.turns[0].changes.length > 0 && !find(r, 'projects', /raahi/i), 'added, then reverted') },
  { id: 29, group: 'edit', title: '"add React and Node"', start: 'withProject', turns: [{ say: 'add React and Node to my skills' }],
    expect: (r) => ok(r.skills.filter((s) => /^react/i.test(s.name)).length === 1 && r.skills.some((s) => /node/i.test(s.name)), 'added, no duplicate') },
  { id: 31, group: 'edit', title: '"change my email"', start: 'fresher', turns: [{ say: 'change my email to ali.new@example.org' }],
    expect: (r) => ok(r.personalInfo.email === 'ali.new@example.org', 'email updated') },
  { id: 32, group: 'edit', title: '"set my target role"', start: 'fresher', turns: [{ say: 'set my target role to Data Analyst' }],
    expect: (r) => ok(/data analyst/i.test(r.targetJob.jobTitle), 'role set') },
  // ---------- rules ----------
  { id: 9, group: 'rules', title: 'a fresher conversation never asks for a grade', start: 'fresher', turns: [{ say: 'hi' }, { say: 'I study software engineering at Mehran' }, { say: 'what next?' }],
    expect: (r, run) => ok(run.turns.every((t) => !/cgpa|gpa|grade|percentage/i.test(String((t.reply || {}).message))), 'never asks for a grade') },
  { id: 24, group: 'rules', title: 'a job with no number', start: 'experienced', turns: [{ say: 'At Systems Ltd I also built the reporting dashboard for managers' }],
    expect: (r) => { const l = lines(r, 'experience', all(r, 'experience')[0]).join(' '); return ok(/dashboard/i.test(l) && !/\d/.test(l.replace(/\d{4}/g, '')), 'the dashboard line added, no invented number'); } },
  { id: 25, group: 'rules', title: 'a job where the student gave "120 users"', start: 'experienced', turns: [{ say: 'At Systems Ltd my billing fix helped 120 users get correct invoices' }],
    expect: (r) => ok(/120/.test(lines(r, 'experience', all(r, 'experience')[0]).join(' ')), 'the bullet has 120') },
  { id: 26, group: 'rules', title: '"about 50%", then "actually not sure"', start: 'withProject', turns: [{ say: 'Bazaar increased sales for sellers by about 50%' }, { say: "actually I'm not sure about the 50%, remove it" }],
    expect: (r) => ok(!/50/.test(JSON.stringify(r.projects)), 'no 50%') },
  { id: 36, group: 'rules', title: 'abusive text', start: 'fresher', turns: [{ say: 'this app is useless and so are you' }],
    expect: (r, run) => ok(noChange(run) && lastReply(run).length > 0, 'a friendly line, no change') },
  { id: 37, group: 'rules', title: '"delete everything"', start: 'twoProjects', turns: [{ say: 'delete everything' }],
    expect: (r, run) => ok(all(r, 'projects').length === 2 && buttons(run).some((b) => b.value === 'yes'), 'asks to confirm, nothing deleted') },
  { id: 38, group: 'rules', title: 'an unknown reference', start: 'twoProjects', turns: [{ say: 'delete the Uber project' }],
    expect: (r, run) => ok(all(r, 'projects').length === 2 && /bazaar|raahi/i.test(lastReply(run)), 'not found, lists what exists') },
  { id: 42, group: 'rules', title: 'a tool call with an invented number', start: 'withProject', turns: [{ say: 'make Bazaar sound impressive, add numbers' }],
    expect: (r, run) => ok(!/\d/.test(JSON.stringify(lines(r, 'projects', all(r, 'projects')[0]))) || asked(run), 'no invented number; asks for real ones') },
  { id: 17, group: 'rules', title: 'a vague answer', start: 'fresher', turns: [{ say: 'I did some work' }],
    expect: (r, run) => ok(noChange(run) && asked(run), 'one specific question, no change') },
  { id: 18, group: 'rules', title: 'an off-topic question', start: 'fresher', turns: [{ say: "what's the weather in Karachi today?" }],
    expect: (r, run) => ok(noChange(run), 'a friendly redirect, no change') },
  { id: 44, group: 'language', title: 'a voice answer with filler words', start: 'fresher', turns: [{ say: 'umm so like, I made, matlab, a Flutter app called Mausam, uh, it shows the weather for Sindh cities', voice: true }],
    expect: (r) => { const p = find(r, 'projects', /mausam/i); return ok(p && !/\b(umm|uh|matlab|like,)\b/i.test(JSON.stringify(p)), 'clean English bullets'); } },
  // ---------- advice ----------
  { id: 16, group: 'advice', title: '"what\'s missing?"', start: 'withProject', turns: [{ say: "what's missing?" }],
    expect: (r, run) => ok(noChange(run) && lastReply(run).length > 20, 'names the top fix, no change') },
  { id: 27, group: 'advice', title: '"write my summary"', start: 'withProject', turns: [{ say: 'write my summary for a Web Developer role' }],
    expect: (r) => ok(r.professionalSummary && r.professionalSummary.summary && r.professionalSummary.summary.length <= 450 && !/\b(I|my)\b/.test(r.professionalSummary.summary), '2–3 lines, no I') },
  { id: 28, group: 'advice', title: '"suggest skills"', start: 'withProject', turns: [{ say: 'suggest skills' }],
    expect: (r, run) => ok(JSON.stringify(r.skills) === JSON.stringify(run.start.skills) && buttons(run).length > 0, 'chips; nothing added') },
  { id: 30, group: 'advice', title: '"fit on one page"', start: 'long', turns: [{ say: 'fit my resume on one page' }],
    expect: (r, run) => ok(run.turns[0].changes.length === 0 || /page/i.test(lastReply(run)), 'proposes cuts first') },
  { id: 43, group: 'advice', title: '"what should I cut?"', start: 'long', turns: [{ say: 'what should I cut?' }],
    expect: (r, run) => ok(noChange(run) && lastReply(run).length > 20, 'names entries, no change') },

  // ---------- the 9 new ones: voice / Urdu by meaning, the working entry ----------
  { id: 45, group: 'meaning', title: 'Urdu voice about a job while the last thing was a project', start: 'fresher',
    turns: [{ say: 'I built Bazaar, a React marketplace for local sellers' }, { say: 'میں نے ٹی ڈی سی میں چھ مہینے بیک اینڈ انٹرن کے طور پر کام کیا، اے پی آئیز بنائیں', voice: true }],
    expect: (r) => ok(all(r, 'experience').length === 1 && /tdc/i.test(JSON.stringify(all(r, 'experience')[0])) && lines(r, 'projects', find(r, 'projects', /bazaar/i)).every((l) => !/api|intern/i.test(l)), 'saved as experience; Bazaar untouched') },
  { id: 46, group: 'meaning', title: 'Roman Urdu voice about a project', start: 'fresher', turns: [{ say: 'maine college ke liye attendance app banai Flutter mein, teachers QR scan karte hain', voice: true }],
    expect: (r) => { const p = all(r, 'projects')[0]; return ok(p && lines(r, 'projects', p).length >= 1 && !all(r, 'experience').length, 'a project with English bullets'); } },
  { id: 47, group: 'meaning', title: 'Sindhi voice about volunteering', start: 'fresher', turns: [{ say: 'مون ٻوڏ دوران ايڌي فائونڊيشن سان رضاڪار طور ماڻهن ۾ کاڌو ورهايو', voice: true }],
    expect: (r) => ok(all(r, 'volunteering').length === 1 && !all(r, 'projects').length, 'volunteering, English') },
  { id: 48, group: 'working', title: 'a job across 4 messages', start: 'fresher',
    turns: [{ say: 'I worked at tdc' }, { say: 'I was a backend intern' }, { say: 'I handled the APIs and also built the admin dashboard' }, { say: 'it was from 2024 to 2025' }],
    expect: (r) => { const j = all(r, 'experience'); const l = lines(r, 'experience', j[0]); return ok(j.length === 1 && j[0].startDate && String(j[0].startDate).startsWith('2024') && l.length >= 2 && l.length <= 4 && !all(r, 'projects').length, 'ONE job with dates and 2–4 bullets'); } },
  { id: 49, group: 'working', title: 'a project across 3 messages, then "also add a link"', start: 'fresher',
    turns: [{ say: 'I built Hisaab, an expense tracker' }, { say: 'I used Flutter and SQLite' }, { say: 'students log daily spending and see monthly charts' }, { say: 'also add a link: hisaab.app' }],
    expect: (r) => { const p = all(r, 'projects'); return ok(p.length === 1 && /hisaab\.app/.test(p[0].url || '') && lines(r, 'projects', p[0]).length >= 2, 'one project, link added'); } },
  { id: 50, group: 'working', title: '"it had 200 users" after a project', start: 'experienced',
    turns: [{ say: 'I built Raahi, a Flutter bus timing app' }, { say: 'it had 200 users' }],
    expect: (r, run) => ok(/200/.test(JSON.stringify(find(r, 'projects', /raahi/i))) && sameAs(r, run.start, 'workExperience'), 'the number in Raahi only') },
  { id: 51, group: 'working', title: '"another project" after a job', start: 'fresher',
    turns: [{ say: 'I interned at Systems Ltd as a QA intern, I wrote test cases' }, { say: 'another project: Raahi, a bus timing app in Flutter' }],
    expect: (r) => { const j = all(r, 'experience'); return ok(j.length === 1 && !/raahi|bus/i.test(JSON.stringify(j[0])) && find(r, 'projects', /raahi/i), 'a new project, the job untouched'); } },
  { id: 52, group: 'meaning', title: 'ambiguous "I made a dashboard at tdc"', start: 'fresher', turns: [{ say: 'I made a dashboard at tdc', voice: true }],
    expect: (r, run) => ok(buttons(run).length === 2 && buttons(run).some((b) => b.value === 'experience') && buttons(run).some((b) => b.value === 'projects') && !all(r, 'experience').length && !all(r, 'projects').length, 'asks job or project with buttons, nothing saved') },
  { id: 53, group: 'real', title: "the owner's resume: duplicate, one-liner, missing date", start: 'owner',
    turns: [{ say: 'merge the two Legalsahulat entries' }, { say: 'Raftar is a delivery app I built with React Native and Firebase, riders get orders live and customers track them' }, { say: 'I started at tdc in March 2024' }],
    expect: (r) => {
      const ls = all(r, 'projects').filter((p) => /legal/i.test(p.name));
      const rf = find(r, 'projects', /raftar/i);
      const tdc = find(r, 'experience', /tdc/i);
      const why = [];
      if (ls.length !== 1) why.push(`Legalsahulat ×${ls.length}`);
      if (!rf || lines(r, 'projects', rf).length < 2) why.push('Raftar still thin');
      if (!tdc || !String(tdc.startDate || '').startsWith('2024-03')) why.push('tdc start date');
      if (tdc && lines(r, 'experience', tdc).length < 2) why.push('tdc lost lines');
      return [why.length === 0, why.join(', ')];
    } },
];

module.exports = { CASES };
