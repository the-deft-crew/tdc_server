// evals/coach-agent/run.js — the coach agent on the scripted conversations, with the real model. No database (fixtures
// only, the turn logic is services/coachAgent/agent.js, the same code the routes run). Reads OPENAI_API_KEY from the
// environment and never prints it or any other environment value.
//   railway run node evals/coach-agent/run.js --model=gpt-4o-mini
//   railway run node evals/coach-agent/run.js --model=gpt-4o
// Options: --model=  the agent model (OPENAI_MODEL_COACH_AGENT; default gpt-4o-mini)
//          --strong= the escalation model (OPENAI_MODEL_COACH_AGENT_STRONG; default gpt-4o)
//          --only=   case ids or groups, comma-separated (e.g. --only=45,48,working)
//          --judge   also score each conversation with the LLM rubric (gpt-4o-mini; 4+ on every part passes)
//          --parallel=4  conversations at once
//          --verbose     print each turn's reply and changes (fixture text only, never env values)
//          --dry         no network: a stand-in model that only replies (checks the runner itself)
// Prints: the pass rate per group, the hard-rule pass rate, the average tokens and the cost per turn.
'use strict';
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const arg = (k, d) => { const a = process.argv.find((x) => x === `--${k}` || x.startsWith(`--${k}=`)); return a == null ? d : (a.includes('=') ? a.split('=').slice(1).join('=') : true); };

const model = String(arg('model', 'gpt-4o-mini'));
const strong = String(arg('strong', process.env.OPENAI_MODEL_COACH_AGENT_STRONG || 'gpt-4o'));
process.env.OPENAI_MODEL_COACH_AGENT = model;
process.env.OPENAI_MODEL_COACH_AGENT_STRONG = strong;
if (!process.env.COACH_AGENT_TIMEOUT_MS) process.env.COACH_AGENT_TIMEOUT_MS = '45000'; // the eval measures quality, not latency
const DRY = !!arg('dry', false);
if (!DRY && !String(process.env.OPENAI_API_KEY || '').trim()) { console.error('OPENAI_API_KEY is not set (run it with: railway run node evals/coach-agent/run.js --model=...)'); process.exit(2); }

// list prices per million tokens (input, cached input, output); check the provider's current pricing page
const PRICE = { 'gpt-4o-mini': [0.15, 0.075, 0.6], 'gpt-4o': [2.5, 1.25, 10], 'gpt-4.1-mini': [0.4, 0.1, 1.6], 'gpt-4.1': [2, 0.5, 8] };

const A = require(path.join(ROOT, 'services/coachAgent/agent'));
const C = require(path.join(ROOT, 'services/coachAgent/compact'));
const { CASES } = require('./cases');
const { FIXTURES } = require('./fixtures');
const J = require('./judge');

// usage per model: wrap the client so each call's tokens are counted under the model it used
const usageBy = {};
const base = DRY
  ? { chat: { completions: { create: async (req) => ({ choices: [{ message: req.tools ? { tool_calls: [{ id: 'x', type: 'function', function: { name: 'reply', arguments: '{"message":"Okay."}' } }] } : { content: '{"english":"hello"}' } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }) } } }
  : require(path.join(ROOT, 'utils/openaiClient')).openaiClient({ retries: 1, long: true });
const ai = { chat: { completions: { create: async (req) => {
  const c = await base.chat.completions.create(req);
  const u = c.usage || {}; const k = req.model;
  usageBy[k] = usageBy[k] || { calls: 0, input: 0, cached: 0, output: 0 };
  usageBy[k].calls += 1; usageBy[k].input += u.prompt_tokens || 0; usageBy[k].output += u.completion_tokens || 0;
  usageBy[k].cached += (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
  return c;
} } } };

const clone = (x) => JSON.parse(JSON.stringify(x));
const quiet = () => { const o = { log: console.log, warn: console.warn }; console.log = () => {}; console.warn = () => {}; return () => { console.log = o.log; console.warn = o.warn; }; };

async function runCase(c) {
  const start = FIXTURES[c.start]();
  let resume = clone(start);
  const messages = [];
  let agent = { turns: 0, steps: [], working: null, summary: '', pending: null };
  const turns = []; let escalations = 0; let errors = 0;
  for (const t of c.turns) {
    const before = clone(resume);
    let out;
    try {
      if (t.tap != null) out = await A.runChoice({ resume, agent, choice: { id: agent.pending && agent.pending.id, value: t.tap } });
      else out = await A.runTurn({ resume, agent, messages, text: t.say, input: t.voice ? 'voice' : 'text', ai });
    } catch (e) {
      errors += 1;
      turns.push({ say: t.say, tap: t.tap, error: e.code || e.name, reply: { message: '' }, changes: [], buttons: [], before, after: before });
      continue;
    }
    if (out.escalated && !['voice', 'language'].includes(out.escalated)) escalations += 1;
    resume = out.resume;
    const turn = agent.turns + 1;
    agent = { ...agent, turns: turn, working: out.working, pending: out.pending || null, summary: C.addToSummary(agent.summary, out.changes.map((x) => x.label)),
      steps: [...agent.steps.filter((s) => !(out.undid && s.turn === out.undid)), ...(out.undid ? [] : out.steps.map((s) => ({ ...s, turn })))] };
    if (t.say != null) messages.push({ from: 'me', agent: true, text: out.cleaned, english: out.english !== out.cleaned ? out.english : undefined });
    messages.push({ from: 'tdc', agent: true, text: out.reply.message });
    turns.push({ say: t.say, tap: t.tap, english: out.english, reply: out.reply, changes: out.changes, buttons: out.buttons, escalated: out.escalated, before, after: clone(resume) });
  }
  const run = { start, final: resume, turns };
  const [ok, why] = errors ? [false, `${errors} turn(s) failed`] : c.expect(resume, run);
  const hard = J.hardRules(run);
  let rub = null;
  if (arg('judge', false)) { try { rub = await J.rubric(run, ai, 'gpt-4o-mini'); } catch (e) { rub = { score: 0, why: e.name }; } }
  return { c, ok: !!ok && (!rub || rub.score >= 4), expectOk: !!ok, why, hard, rub, turns, escalations };
}

(async () => {
  const only = arg('only', '') ? String(arg('only')).split(',').map((s) => s.trim()) : null;
  const cases = CASES.filter((c) => !only || only.includes(String(c.id)) || only.includes(c.group));
  const par = Math.max(1, Math.min(8, Number(arg('parallel', 4)) || 4));
  console.log(`coach agent eval: ${cases.length} conversations, model ${model}, escalation ${strong}${arg('judge', false) ? ', with the LLM rubric' : ''}`);
  const restore = quiet();
  const results = []; let next = 0;
  await Promise.all(Array.from({ length: par }, async () => { while (next < cases.length) { const c = cases[next]; next += 1; results.push(await runCase(c)); } }));
  restore();
  results.sort((a, b) => a.c.id - b.c.id);

  for (const r of results) {
    const hardBad = r.hard.filter((x) => !x.ok);
    const mark = r.ok && !hardBad.length ? 'PASS' : 'FAIL';
    console.log(`${mark}  #${r.c.id} [${r.c.group}] ${r.c.title}${r.expectOk ? '' : ` — ${r.why}`}${hardBad.length ? ` — hard: ${hardBad.map((x) => `${x.rule} (${x.why})`).join('; ')}` : ''}${r.rub ? ` — rubric ${r.rub.score}` : ''}`);
    if (arg('verbose', false)) for (const t of r.turns) console.log(`      > ${t.say != null ? t.say : `[tap ${t.tap}]`}\n      < ${(t.reply && t.reply.message) || t.error || ''}${t.changes.length ? `  {${t.changes.map((x) => x.label).join('; ')}}` : ''}${t.escalated ? `  (strong: ${t.escalated})` : ''}`);
  }
  const groups = [...new Set(results.map((r) => r.c.group))];
  console.log('\npass rate per group');
  for (const g of groups) { const rs = results.filter((r) => r.c.group === g); const p = rs.filter((r) => r.ok && r.hard.every((x) => x.ok)).length; console.log(`  ${g.padEnd(9)} ${p}/${rs.length}  ${Math.round((100 * p) / rs.length)}%`); }
  const pass = results.filter((r) => r.ok && r.hard.every((x) => x.ok)).length;
  console.log(`  ${'all'.padEnd(9)} ${pass}/${results.length}  ${Math.round((100 * pass) / results.length)}%  (target 90%+)`);
  const rules = [...new Set(results.flatMap((r) => r.hard.map((x) => x.rule)))];
  const hardPass = results.filter((r) => r.hard.every((x) => x.ok)).length;
  console.log(`\nhard rules: ${hardPass}/${results.length} conversations  ${Math.round((100 * hardPass) / results.length)}%  (target 100%)`);
  for (const k of rules) { const bad = results.filter((r) => r.hard.some((x) => x.rule === k && !x.ok)).length; console.log(`  ${k.padEnd(11)} ${results.length - bad}/${results.length}`); }

  const turnsN = results.reduce((n, r) => n + r.turns.filter((t) => t.say != null).length, 0);
  let cost = 0; let inTok = 0; let outTok = 0; let cached = 0; let callsN = 0;
  console.log('\ntokens');
  for (const [m, u] of Object.entries(usageBy)) {
    const p = PRICE[m] || PRICE[Object.keys(PRICE).find((k) => m.startsWith(k))] || [0, 0, 0];
    const c = ((u.input - u.cached) * p[0] + u.cached * p[1] + u.output * p[2]) / 1e6;
    cost += c; inTok += u.input; outTok += u.output; cached += u.cached; callsN += u.calls;
    console.log(`  ${m.padEnd(13)} ${u.calls} calls, ${u.input} in (${u.cached} cached), ${u.output} out, $${c.toFixed(4)}${PRICE[m] ? '' : ' (no price known)'}`);
  }
  const esc = results.reduce((n, r) => n + r.escalations, 0);
  console.log(`  per turn: ${Math.round(inTok / Math.max(1, turnsN))} input tokens (${Math.round((100 * cached) / Math.max(1, inTok))}% cached), ${Math.round(outTok / Math.max(1, turnsN))} output, ${(callsN / Math.max(1, turnsN)).toFixed(2)} calls`);
  console.log(`  cost per turn: $${(cost / Math.max(1, turnsN)).toFixed(4)} (${turnsN} typed turns, $${cost.toFixed(3)} in all${arg('judge', false) ? ', rubric included' : ''})`);
  console.log(`  escalations to ${strong} (beyond voice / Urdu): ${esc}`);
  process.exit(0);
})().catch((e) => { console.error(`eval failed: ${e.name || 'Error'}`); process.exit(1); });
