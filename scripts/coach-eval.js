#!/usr/bin/env node
// scripts/coach-eval.js — coach chat v2: runs 9 chats through the REAL v2 turn (services/coachAgent/turnV2.js, the
// same code the app uses) with the real AI. No database, nothing saved: a fake resume per chat (made-up person),
// the suggestions stay pending. Costs a few cents (gpt-4o-mini, gpt-4o for non-English turns).
//   the 6 example chats (presentation, delegation / coordination, 11:58 submit, group project, society event, peer
//   tutoring) + 1 Urdu + 1 Sindhi + 1 formal English
// For each turn: the student's message, the coach's reply, reply_language, the chips, and which server rules had to
// step in (rule names only). Then a summary: language match %, casual tone match, fallbacks used, invented chips
// dropped, expected chips found, tokens.
//
//   node scripts/coach-eval.js            the real AI (OPENAI_API_KEY from the environment or .env; never printed)
//   node scripts/coach-eval.js --fake     a canned model, no network, no key (checks the script itself)
//   options: --chat <n>  only chat n (1-9) · --json  the results as JSON at the end
'use strict';
const path = require('path');
const SERVER = path.join(__dirname, '..');
const args = process.argv.slice(2);
const FAKE = args.includes('--fake');
const ONLY = args.includes('--chat') ? Number(args[args.indexOf('--chat') + 1]) : null;
const JSON_OUT = args.includes('--json');

if (!FAKE) { try { require('dotenv').config({ path: path.join(SERVER, '.env'), quiet: true }); } catch { /* no dotenv: the environment only */ } }
if (!FAKE && !String(process.env.OPENAI_API_KEY || '').trim()) {
  console.error('OPENAI_API_KEY is not set (environment or .env). Run with --fake to check the script without the AI.');
  process.exit(2);
}

const { turnV2 } = require(path.join(SERVER, 'services/coachAgent/turnV2'));
const A = require(path.join(SERVER, 'services/coachAgent/agent'));

// ---------- the fake resume (made-up person, example.org) ----------
let n = 0;
const id = () => (++n).toString(16).padStart(24, '0');
const resume = () => ({
  _id: id(), personalInfo: { firstName: 'Sana', lastName: 'Example', email: 'sana@example.org', city: 'Karachi' }, settings: { track: 'fresher' },
  targetJob: { jobTitle: 'Marketing Intern' },
  education: [{ _id: id(), institution: 'Indus University', degree: 'BBA', startDate: '2022-09-01', endDate: '2026-06-01' }],
  projects: [{ _id: id(), name: 'Society Instagram Page', bullets: ['Designed posts in Canva for the society page', 'Planned a weekly posting calendar for the page'] }],
  skills: [{ name: 'Canva', group: 'tools' }, { name: 'Microsoft Excel', group: 'tools' }, { name: 'Figma', group: 'tools' }],
  workExperience: [], activities: [], volunteering: [], certifications: [], awards: [], languages: [],
});

// ---------- the chats ----------
const CHATS = [
  { name: 'presentation', lang: 'roman_ur', say: ['Mai CV bana rhi hoon skills mein kya likhun?', 'mai hi deti hoon'], expect: ['Presentation Skills', 'Verbal Communication'] },
  { name: 'delegation / coordination', lang: 'roman_ur', say: ['sbko kaam baant ke diya, meetings k liye sbke peeche bhaga'], expect: ['Delegation', 'Coordination'] },
  { name: '11:58 submit', lang: 'roman_ur', say: ['11:58 pe submit hote thay'], expect: ['Time Management', 'Working Under Pressure'] },
  { name: 'group project', lang: 'roman_ur', say: ['sbka part mene jora, spelling b theek ki'], expect: ['Teamwork', 'Attention to Detail'] },
  { name: 'society event', lang: 'roman_ur', say: ['guests ko bithaya, uncle ko sort kia'], expect: ['Interpersonal Skills', 'Problem Solving'] },
  { name: 'peer tutoring', lang: 'roman_ur', say: ['sbko mai hi samjhata hoon'], expect: ['Peer Tutoring'] },
  { name: 'Urdu', lang: 'ur', say: ['کلاس میں پریزنٹیشن میں ہی دیتی ہوں'], expect: ['Presentation Skills'] },
  { name: 'Sindhi', lang: 'sd', say: ['سڀني کي مان ئي سمجهائيندو آهيان'], expect: ['Peer Tutoring'] },
  { name: 'formal English', lang: 'en', formal: true, say: ['Good afternoon. I organised the annual career fair at my university and coordinated with twelve companies.'], expect: ['Coordination'] },
];

// ---------- --fake: a canned model (one invented chip and one "aap" reply, so the rules show up) ----------
const tc = (name, a) => ({ id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name, arguments: JSON.stringify(a) } });
const R = (reply, reply_language, next_goal, chips = []) => [tc('reply', { reply, reply_language, next_goal, chips: chips.map(([label, evidence]) => ({ label, section: 'skills', evidence })) })];
const CANNED = [
  [/kya likhun/, () => R('Class mein presentation kon deta hai? 🙂', 'roman_ur', 'soft_skills')],
  [/deti hoon$/, () => R('Wah! To yehi likho na 👇', 'roman_ur', 'soft_skills', [['Presentation Skills', 'mai hi deti hoon'], ['Verbal Communication', 'mai hi deti hoon']])],
  [/baant/, () => R('Zabardast, aap ne team sambhali!', 'roman_ur', 'activities', [['Delegation', 'sbko kaam baant ke diya'], ['Coordination', 'meetings k liye sbke peeche bhaga'], ['Leadership', 'I led the society']])],
  [/11:58/, () => R('Last minute hero 😄 ye dono?', 'roman_ur', 'activities', [['Time Management', '11:58 pe submit hote thay'], ['Working Under Pressure', '11:58 pe submit hote thay']])],
  [/sbka part/, () => R('Team player ho tum 👌', 'roman_ur', 'activities', [['Teamwork', 'sbka part mene jora'], ['Attention to Detail', 'spelling b theek ki']])],
  [/guests/, () => R('Event sambhal liya 👏', 'roman_ur', 'activities', [['Interpersonal Skills', 'guests ko bithaya'], ['Problem Solving', 'uncle ko sort kia']])],
  [/samjhata/, () => R('Class ke tutor ho 😄', 'roman_ur', 'activities', [['Peer Tutoring', 'sbko mai hi samjhata hoon']])],
  [/پریزنٹیشن/, () => R('بہت خوب! یہ شامل کریں؟ 👇', 'ur', 'activities', [['Presentation Skills', 'کلاس میں پریزنٹیشن میں ہی دیتی ہوں']])],
  [/سڀني/, () => R('واهه! هي شامل ڪريون؟ 👇', 'sd', 'activities', [['Peer Tutoring', 'سڀني کي مان ئي سمجهائيندو آهيان']])],
  [/career fair/, () => R('Thank you. That shows strong coordination. Shall I add it?', 'en', 'activities', [['Coordination', 'coordinated with twelve companies']])],
];
const fakeAi = { chat: { completions: { create: async (req) => {
  const sys = req.messages[0].content;
  if (/Translate the student's message/.test(sys)) return { choices: [{ message: { content: JSON.stringify({ english: req.messages[1].content }) } }], usage: { prompt_tokens: 60, completion_tokens: 20 } };
  const u = [...req.messages].reverse().find((m) => m.role === 'user').content;
  if (req.messages[req.messages.length - 1].role === 'tool') return { choices: [{ message: { tool_calls: R('Sahi 👍', 'roman_ur', 'activities') } }], usage: { prompt_tokens: 900, completion_tokens: 30 } };
  const hit = CANNED.find(([re]) => re.test(u));
  return { choices: [{ message: { tool_calls: hit ? hit[1]() : R('Aur batao?', 'roman_ur', 'activities') } }], usage: { prompt_tokens: 1200, completion_tokens: 60 } };
} } } };

const ai = FAKE ? fakeAi : require(path.join(SERVER, 'utils/openaiClient')).openaiClient({ retries: 1 });

// ---------- run ----------
const INVENTED = new Set(['chip_evidence_not_said', 'chip_evidence_does_not_show', 'chip_unknown_skill']);
const POLITE = { roman_ur: /\b(aap|aapne|aapka|aapki|aapke|apka|apki|apke)\b/i, ur: /(^|[\s،,.؟!])آپ(?=$|[\s،,.؟!])/, sd: /(^|[\s،,.؟!])توهان(?=$|[\s،,.؟!])/ };
const line = (s = '') => process.stdout.write(`${s}\n`);
const quietLog = console.log;

async function main() {
  const results = [];
  const usage = { calls: 0, input: 0, output: 0 };
  line(`coach eval: ${FAKE ? 'FAKE model (no network)' : `real AI (${A.miniModel()} / ${A.strongModel()})`}, ${ONLY ? `chat ${ONLY}` : `${CHATS.length} chats`}, nothing saved\n`);
  for (const [i, chat] of CHATS.entries()) {
    if (ONLY && ONLY !== i + 1) continue;
    line(`== ${i + 1}. ${chat.name} (${chat.lang}${chat.formal ? ', formal' : ''})`);
    const saved = resume();
    let state = {};
    const agent = { steps: [], turns: 0, failures: 0, working: null, summary: '', pending: null };
    const messages = [];
    const found = new Set();
    for (const text of chat.say) {
      let t; let error = null;
      const started = Date.now();
      console.log = () => {}; // the agent's own count lines stay out of the report
      try { t = await turnV2({ saved, state, agent, messages, text, ai, timeoutMs: 45000 }); } catch (e) { error = (e && e.code) || (e && e.name) || 'Error'; }
      console.log = quietLog;
      line(`   Student: ${text}`);
      if (error) { line(`   ERROR: ${error}\n`); results.push({ chat: i + 1, error }); continue; }
      const out = t.out || {};
      const u = out.usage || {};
      usage.calls += u.calls || 0; usage.input += u.input || 0; usage.output += u.output || 0;
      const raw = out.reply || null;
      const chips = t.items.filter((x) => x.kind === 'skill' && t.newIds.has(x.id));
      chips.forEach((c) => found.add(c.label));
      line(`   Coach:   ${t.reply}`);
      if (t.fallback && raw && raw.message) line(`   (AI said: ${raw.message})`);
      line(`   reply_language: ${t.lang}${raw && raw.reply_language && raw.reply_language !== t.lang ? ` (AI said ${raw.reply_language})` : ''} · goal: ${t.goal} · model: ${out.model || 'none'} · ${Date.now() - started} ms`);
      line(`   chips:   ${chips.length ? chips.map((c) => `[${c.label}] ← "${c.evidence}"`).join('  ') : '(none)'}`);
      const other = t.items.filter((x) => x.kind !== 'skill' && t.newIds.has(x.id));
      if (other.length) line(`   suggestions: ${other.map((x) => x.label).join(' · ')}`);
      line(`   rules stepped in: ${t.rules.length ? t.rules.join(', ') : 'none'}\n`);
      results.push({
        chat: i + 1, name: chat.name, expectLang: chat.lang, lang: t.lang, formal: t.formal,
        aiLang: raw ? raw.reply_language || null : null,
        aiLangOk: !!raw && !t.rules.includes('reply_language') && (raw.reply_language || t.lang) === t.lang,
        casual: !t.formal && chat.lang !== 'en', aiTone: raw ? !POLITE[t.lang] || !POLITE[t.lang].test(raw.message || '') : null,
        fallback: t.fallback, invented: t.rules.filter((r) => INVENTED.has(r)).length, rules: t.rules, chips: chips.map((c) => c.label),
      });
      messages.push({ from: 'me', agent: true, text: t.cleaned, english: out.english || undefined }, { from: 'tdc', agent: true, text: t.reply });
      agent.turns += 1;
      state = t.state;
    }
    const hits = chat.expect.filter((c) => found.has(c));
    line(`   expected chips: ${chat.expect.join(', ')} → found ${hits.length}/${chat.expect.length}${hits.length < chat.expect.length ? ` (missing: ${chat.expect.filter((c) => !found.has(c)).join(', ')})` : ''}\n`);
    results.push({ chat: i + 1, summaryOf: chat.name, expected: chat.expect.length, found: hits.length, detectedOk: results.some((r) => r.chat === i + 1 && r.lang) && results.filter((r) => r.chat === i + 1 && r.lang).every((r) => r.lang === chat.lang) });
  }
  // ---------- summary ----------
  const turns = results.filter((r) => r.lang);
  const aiTurns = turns.filter((r) => r.aiLang !== null);
  const casual = aiTurns.filter((r) => r.casual);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : 'n/a');
  const per = results.filter((r) => r.summaryOf);
  const rows = [
    ['student language detected', pct(per.filter((r) => r.detectedOk).length, per.length), `${per.filter((r) => r.detectedOk).length}/${per.length} chats`],
    ['language match (AI reply)', pct(aiTurns.filter((r) => r.aiLangOk).length, aiTurns.length), `${aiTurns.filter((r) => r.aiLangOk).length}/${aiTurns.length} turns in the student's language and script`],
    ['casual tone match (no aap)', pct(casual.filter((r) => r.aiTone).length, casual.length), `${casual.filter((r) => r.aiTone).length}/${casual.length} casual turns`],
    ['fallbacks used', `${turns.filter((r) => r.fallback).length}/${turns.length}`, 'turns where the fixed question replaced the AI\'s line'],
    ['invented chips dropped', String(turns.reduce((a, r) => a + r.invented, 0)), 'chips without the student\'s own words as evidence'],
    ['expected chips found', pct(per.reduce((a, r) => a + r.found, 0), per.reduce((a, r) => a + r.expected, 0)), `${per.reduce((a, r) => a + r.found, 0)}/${per.reduce((a, r) => a + r.expected, 0)}`],
    ['errors', String(results.filter((r) => r.error).length), ''],
    ['AI calls / tokens', `${usage.calls}`, `${usage.input} in, ${usage.output} out`],
  ];
  const all = {};
  for (const r of turns) for (const x of r.rules) all[x] = (all[x] || 0) + 1;
  line('== summary');
  const w = Math.max(...rows.map((r) => r[0].length));
  for (const [k, v, note] of rows) line(`   ${k.padEnd(w)}  ${String(v).padStart(5)}  ${note}`);
  line(`   rules stepped in: ${Object.keys(all).length ? Object.entries(all).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ×${v}`).join(', ') : 'none'}`);
  if (JSON_OUT) line(JSON.stringify(results));
}

main().catch((e) => { console.log = quietLog; console.error(`coach eval failed: ${(e && e.name) || 'Error'}`); process.exit(1); });
