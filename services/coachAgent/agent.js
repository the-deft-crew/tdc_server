// services/coachAgent/agent.js — feat/coach-agent: one turn of the coach agent. DB-free (the AI client is passed in), so
// the tests and the evals run it on fixtures.
//   runTurn({ resume, agent, messages, text, input, ai, timeoutMs }) → { resume, changed, steps, changes, reply, buttons,
//     pending, working, english, language, usage, model, escalated, rejected, touched }
// The model: OPENAI_MODEL_COACH_AGENT (default gpt-4o-mini). The turn moves to OPENAI_MODEL_COACH_AGENT_STRONG (default
// gpt-4o) ONLY when: the input is voice or Urdu / Sindhi / Roman Urdu (strong from the start), or the mini turn made 3+
// changes, had a tool call rejected, or its reply broke the rules (then the turn is redone on strong from the start;
// nothing of the mini turn is kept). Logged: escalation counts and reason names only.
// A non-English message is translated first (mini, JSON); the agent gets the original AND the English. There is no
// "current step": where things go is decided by meaning only (the system prompt; ask_section when unclear).
'use strict';
const P = require('./prompt');
const C = require('./compact');
const Tl = require('./tools');
const { clean, languageOf, englishText } = require('./lang');
const V2 = require('./chatV2');

class AgentError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const BUSY = "the coach couldn't answer right now. your message is still in the box, try again in a moment.";

const miniModel = () => process.env.OPENAI_MODEL_COACH_AGENT || 'gpt-4o-mini';
const strongModel = () => process.env.OPENAI_MODEL_COACH_AGENT_STRONG || 'gpt-4o';
const turnMs = () => { const n = Number(process.env.COACH_AGENT_TIMEOUT_MS); return Number.isFinite(n) && n >= 3000 && n <= 60000 ? n : 20000; };
const MAX_CALLS = 3; // the first call + at most 2 fix rounds
const ESCALATIONS = { voice: 0, language: 0, many_tools: 0, rejected: 0, reply_rules: 0 };
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();

function withDeadline(p, deadline) {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), left); })]).finally(() => clearTimeout(t));
}
const addUsage = (u, c) => {
  const x = (c && c.usage) || {};
  u.calls += 1; u.input += x.prompt_tokens || 0; u.output += x.completion_tokens || 0;
  u.cached += (x.prompt_tokens_details && x.prompt_tokens_details.cached_tokens) || 0;
};

async function translate(ai, text, usage, deadline) {
  const c = await withDeadline(ai.chat.completions.create({
    model: miniModel(), messages: [{ role: 'system', content: P.TRANSLATE }, { role: 'user', content: text }],
    response_format: { type: 'json_object' }, max_tokens: 500, temperature: 0.1,
  }), deadline);
  addUsage(usage, c);
  let e = '';
  try { e = str(JSON.parse(c.choices[0].message.content || '{}').english); } catch { e = ''; }
  return englishText(e) ? e.slice(0, 1500) : '';
}

const replyOk = (r) => !!r && !!str(r.message) && englishText(r.message) && str(r.message).length <= 700 && (!r.next_step || englishText(r.next_step));

// the latest turn that still has undo steps (for "undo" typed in the chat)
function lastTurnOf(agent) {
  const steps = list(agent && agent.steps);
  if (!steps.length) return null;
  const t = Math.max(...steps.map((s) => Number(s.turn) || 0));
  return { turn: t, steps: steps.filter((s) => s.turn === t) };
}

// one attempt with one model; returns { ctx, reply, chips, calls, escalate? }
async function attempt({ ai, model, mini, resume, agent, messages, cleaned, english, language, input, originals, usage, deadline, v2 }) {
  const working = agent && agent.working ? agent.working : null;
  const ctx = Tl.makeCtx({ resume, originals, turnText: `${cleaned}\n${english || ''}`, working, turn: (Number(agent && agent.turns) || 0) + 1, lastTurn: lastTurnOf(agent) });
  const h = C.history(messages, agent && agent.summary);
  const context = { resume: C.compactResume(ctx.resume, { working: ctx.working }), earlier: h.summary || undefined };
  // coach chat v2: how the student writes, and what the resume still needs (never the filled sections)
  if (v2) Object.assign(context, { student: { language: v2.lang, formal: !!v2.formal }, goals: { open: v2.goals.open, filled: v2.goals.filled }, asked: v2.asked || undefined });
  const userMsg = english && english !== cleaned
    ? `${cleaned}\n(English: ${english})${input === 'voice' ? '\n[spoken]' : ''}`
    : `${cleaned}${input === 'voice' ? '\n[spoken]' : ''}`;
  const msgs = [
    { role: 'system', content: v2 ? P.SYSTEM_V2 : P.SYSTEM },
    { role: 'system', content: `CONTEXT ${JSON.stringify(context)}` },
    ...h.messages,
    { role: 'user', content: userMsg },
  ];
  let reply = null; let chips = []; let changeCalls = 0;
  for (let call = 0; call < MAX_CALLS; call += 1) {
    const c = await withDeadline(ai.chat.completions.create({
      model, messages: msgs, tools: v2 ? P.TOOLS_V2 : P.TOOLS, tool_choice: 'required', parallel_tool_calls: true, temperature: 0.2, max_tokens: 1200,
    }), deadline);
    addUsage(usage, c);
    const m = (c.choices && c.choices[0] && c.choices[0].message) || {};
    const calls = list(m.tool_calls);
    if (!calls.length) { if (str(m.content)) reply = { message: str(m.content) }; break; }
    msgs.push({ role: 'assistant', content: m.content || null, tool_calls: calls });
    let info = false; let rejectedNow = 0; let replied = null;
    for (const tc of calls) {
      const name = tc.function && tc.function.name;
      let args = {};
      try { args = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch { args = null; }
      let result;
      if (name === 'reply') { replied = args || {}; result = { ok: true }; }
      else if (!args) { ctx.rejected += 1; result = { ok: false, errors: ['arguments: not valid JSON'] }; }
      else {
        result = await Tl.run(ctx, name, args);
        if (P.INFO_TOOLS.has(name)) info = true;
        if (P.CHANGE_TOOLS.has(name)) changeCalls += 1;
        if (name === 'suggest_skills' && result.ok) chips = [];
      }
      if (result && result.ok === false) rejectedNow += 1;
      msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result).slice(0, 4000) });
    }
    if (mini && rejectedNow) return { ctx, escalate: 'rejected' };
    if (mini && changeCalls >= 3) return { ctx, escalate: 'many_tools' };
    if (replied && v2) { reply = { message: String(replied.reply == null ? '' : replied.reply).trim().slice(0, 700), reply_language: str(replied.reply_language), next_goal: str(replied.next_goal) }; chips = list(replied.chips).filter((c) => c && typeof c === 'object').slice(0, 4); }
    else if (replied) { reply = { message: str(replied.message).slice(0, 700), next_step: str(replied.next_step).slice(0, 200) }; chips = list(replied.chips).map(str).filter(Boolean).slice(0, 4); }
    if (replied && !rejectedNow && !info) break;
    if (replied && !rejectedNow && info && call > 0) break;
  }
  if (mini && reply && !(v2 ? V2.replyOk(reply.message, v2.lang, { formal: v2.formal }) : replyOk(reply))) return { ctx, escalate: 'reply_rules' };
  return { ctx, reply, chips };
}

function fallbackReply(changes, pending) {
  if (pending) return { message: pending.question };
  if (changes.length) return { message: `Done: ${changes.map((c) => c.label).join(', ')}.` };
  return { message: 'Tell me about a project, a job or anything you want to change on your resume.' };
}

// v2 (coach chat v2, flag coachChatV2): { goals, asked } — the v2 prompt and tools, the reply in the student's language,
// chips with evidence; nothing here saves (index.js keeps the changes as pending suggestions)
async function runTurn({ resume, agent = {}, messages = [], text, input = 'text', ai, timeoutMs, v2 = null } = {}) {
  if (!ai) throw new AgentError(503, 'AI_UNAVAILABLE', BUSY);
  const voice = input === 'voice';
  const cleaned = clean(text, { voice });
  if (!cleaned) throw new AgentError(400, 'NO_TEXT', 'type or say something first.');
  const deadline = Date.now() + (timeoutMs || turnMs());
  const usage = { calls: 0, input: 0, output: 0, cached: 0 };
  const language = languageOf(cleaned);
  try {
    const english = language === 'en' ? cleaned : await translate(ai, cleaned, usage, deadline);
    // "said by the student": every message of theirs this session (as said, and in English), and this one
    const originals = [];
    for (const m of list(messages)) if (m && m.agent && m.from === 'me') { originals.push(str(m.text)); if (m.english) originals.push(str(m.english)); }
    originals.push(cleaned); if (english) originals.push(english);
    const lang = v2 ? V2.detectLanguage(cleaned, v2.prior) : null;
    const v2opts = v2 ? { ...v2, lang, formal: V2.formalOf(cleaned, lang) } : null;
    const base = { ai, resume, agent, messages, cleaned, english: english || '', language, input, originals, usage, deadline, v2: v2opts };
    let escalated = voice ? 'voice' : language !== 'en' ? 'language' : null;
    let r = await attempt({ ...base, model: escalated ? strongModel() : miniModel(), mini: !escalated });
    if (r.escalate) { escalated = r.escalate; r = await attempt({ ...base, model: strongModel(), mini: false }); }
    if (escalated) { ESCALATIONS[escalated] += 1; console.log(`[coach-agent] escalated reason=${escalated} total=${Object.values(ESCALATIONS).reduce((a, b) => a + b, 0)}`); }
    const { ctx } = r;
    const changes = Tl.changesOf(ctx);
    if (v2opts) {
      const w2 = ctx.working && ctx.refs[ctx.working] ? { field: ctx.refs[ctx.working].field, id: ctx.refs[ctx.working].id } : null;
      const touched2 = [...new Set(ctx.steps.map((s) => (s.entryId ? s.field : s.path.split('.')[0])))];
      if (ctx.rejected) console.log(`[coach-agent] turn rejected=${ctx.rejected} calls=${usage.calls}`);
      return { v2: true, resume: ctx.resume, changed: ctx.changed > 0, steps: ctx.steps, changes, reply: r.reply || null, replyValid: !!(r.reply && V2.replyOk(r.reply.message, lang, { formal: v2opts.formal })), lang, formal: v2opts.formal, chips: list(r.chips), originals, buttons: Tl.buttonsOf(ctx.pending), pending: ctx.pending, working: w2, english: english || '', language, usage, model: escalated ? 'strong' : 'mini', escalated, rejected: ctx.rejected, touched: touched2, cleaned };
    }
    const reply = r.reply && replyOk(r.reply) ? r.reply : fallbackReply(changes, ctx.pending);
    const buttons = [...Tl.buttonsOf(ctx.pending), ...(ctx.pending ? [] : list(ctx.skillChips).map((s) => ({ label: s, value: s, action: 'skill' }))), ...(ctx.pending ? [] : list(r.chips).filter(englishText).map((s) => ({ label: s, value: s, action: 'text' })))].slice(0, 8);
    const w = ctx.working && ctx.refs[ctx.working] ? { field: ctx.refs[ctx.working].field, id: ctx.refs[ctx.working].id } : null;
    const touched = [...new Set(ctx.steps.map((s) => (s.entryId ? s.field : s.path.split('.')[0])))];
    if (ctx.rejected) console.log(`[coach-agent] turn rejected=${ctx.rejected} calls=${usage.calls}`);
    return { resume: ctx.resume, changed: ctx.changed > 0, steps: ctx.steps, changes, reply, buttons, pending: ctx.pending, working: w, undid: ctx.undid || null, english: english || '', language, usage, model: escalated ? 'strong' : 'mini', escalated, rejected: ctx.rejected, touched, cleaned };
  } catch (e) {
    if (e instanceof AgentError) throw e;
    console.warn(`[coach-agent] failed=1 type=${(e && e.name) || 'Error'}`);
    throw new AgentError(503, 'AI_UNAVAILABLE', BUSY);
  }
}

// a tap on a button (no AI): the job / project choice or the delete confirm
async function runChoice({ resume, agent = {}, choice }) {
  const pending = agent && agent.pending;
  if (!pending || !choice || choice.id !== pending.id) throw new AgentError(409, 'CHOICE_GONE', 'that question has already been answered.');
  const ctx = Tl.makeCtx({ resume, originals: [], working: agent.working, turn: (Number(agent.turns) || 0) + 1, choice: true });
  const r = Tl.choose(ctx, pending, String(choice.value || ''));
  if (r.ok === false) throw new AgentError(400, 'BAD_CHOICE', 'that answer couldn\'t be saved. try typing it.');
  const changes = Tl.changesOf(ctx);
  let message;
  if (pending.kind === 'section') message = `Saved as ${Tl.BUTTON[choice.value]}. Tell me more about it, or what's next.`;
  else message = choice.value === 'yes' ? (changes.length ? `Done: ${changes.length === 1 ? changes[0].label : `deleted ${r.deleted} entries`}. You can undo this.` : 'Done.') : 'Okay, nothing was deleted.';
  const w = ctx.working && ctx.refs[ctx.working] ? { field: ctx.refs[ctx.working].field, id: ctx.refs[ctx.working].id } : agent.working || null;
  const touched = [...new Set(ctx.steps.map((s) => (s.entryId ? s.field : s.path.split('.')[0])))];
  return { resume: ctx.resume, changed: ctx.changed > 0, steps: ctx.steps, changes, reply: { message }, buttons: [], pending: null, working: w, touched, usage: { calls: 0, input: 0, output: 0, cached: 0 } };
}

// a skill chip tapped (no AI)
async function runSkill({ resume, agent = {}, skill }) {
  const ctx = Tl.makeCtx({ resume, working: agent.working, turn: (Number(agent.turns) || 0) + 1, choice: true });
  Tl.tapSkill(ctx, String(skill || '').slice(0, 40));
  const changes = Tl.changesOf(ctx);
  return { resume: ctx.resume, changed: ctx.changed > 0, steps: ctx.steps, changes, reply: { message: changes.length ? `Added ${str(skill)} to your skills.` : `${str(skill)} is already in your skills.` }, buttons: [], pending: agent.pending || null, working: agent.working || null, touched: ctx.changed ? ['skills'] : [], usage: { calls: 0, input: 0, output: 0, cached: 0 } };
}

module.exports = { runTurn, runChoice, runSkill, AgentError, ESCALATIONS, miniModel, strongModel, replyOk, BUSY };
