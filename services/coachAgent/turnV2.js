// services/coachAgent/turnV2.js — coach chat v2 (flag coachChatV2): one turn, DB-free. index.js (the app) and
// scripts/coach-eval.js (the real-AI eval) run this same code.
//   turnV2({ saved, state, agent, messages, text, input, ai }) → { reply, lang, formal, goal, items, newIds, state, out,
//     rules, fallback }
//   saved: the resume as saved (plain); state: the chat's v2 state ({ items, next, skipped, topic, lang, formal, asked });
//   rules: the server rules that had to step in, by name only (skip, chip_<why>, standard_<rule>, goal_filled,
//   goal_done_early, goal_missing, followup_limit, reply_<issue>, escalated_<reason>); fallback: the reply is the fixed
//   question, not the AI's. Nothing is saved here.
'use strict';
const A = require('./agent');
const V2 = require('./chatV2');
const { clean } = require('./lang');

const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const MAX_ITEMS = 12;

function stateFrom(raw) {
  const st = raw && typeof raw === 'object' ? raw : {};
  return { items: list(st.items), next: Number(st.next) || 1, skipped: list(st.skipped), topic: st.topic || null, lang: V2.LANGS.includes(st.lang) ? st.lang : 'en', formal: !!st.formal, asked: str(st.asked) };
}

async function turnV2({ saved, state, agent = {}, messages = [], text, input = 'text', ai, timeoutMs } = {}) {
  const st = stateFrom(state);
  const view = V2.applyItems(saved, st.items);
  const goals = V2.goalsOf(view, st.skipped);
  const voice = input === 'voice';
  const cleaned = clean(text, { voice });
  if (!cleaned) throw new A.AgentError(400, 'NO_TEXT', 'type or say something first.');
  const rules = [];
  let reply = null; let goal; let lang = st.lang; let formal = st.formal; let items = st.items; let out = null; let fallback = false;
  if (V2.isSkip(cleaned)) {
    // "skip" always works: no AI, the goal set aside for this chat, the next question in the student's language
    rules.push('skip');
    const was = st.topic && st.topic.goal;
    if (was && was !== 'done' && !st.skipped.includes(was)) st.skipped.push(was);
    goal = V2.goalsOf(view, st.skipped).open[0] || 'done';
    reply = V2.nextLine(goal, lang, view, formal);
    fallback = true;
  } else {
    out = await A.runTurn({ resume: view, agent, messages, text: cleaned, input: voice ? 'voice' : 'text', ai, timeoutMs, v2: { goals, asked: st.asked, prior: st.lang } });
    lang = out.lang; formal = out.formal;
    if (out.escalated) rules.push(`escalated_${out.escalated}`);
    // chips: kept only with evidence in the student's own words that shows the skill (any language)
    const chips = [];
    for (const c of out.chips) { const k = V2.chipOk(c, out.originals, st.asked); if (k.ok) chips.push(k); else rules.push(`chip_${k.why}`); }
    let n = st.next;
    const merged = V2.itemsOf({ saved, pending: st.items, out, chips, cards: out.changes, nextId: () => `i${n++}` });
    st.next = n;
    const checked = V2.checkItems(saved, merged);
    for (const r of checked.dropped) rules.push(`standard_${r}`);
    items = checked.items.slice(-MAX_ITEMS);
    const withItems = V2.applyItems(saved, items);
    const after = V2.goalsOf(withItems, st.skipped);
    const asked = out.reply && out.reply.next_goal;
    let valid = true;
    if (!asked) { valid = false; rules.push('goal_missing'); }
    else if (asked === 'done') { if (after.open.length) { valid = false; rules.push('goal_done_early'); } }
    else if (!goals.open.includes(asked) && !after.open.includes(asked)) { valid = false; rules.push('goal_filled'); }
    goal = valid ? asked : (after.open[0] || 'done');
    const issues = out.reply ? V2.replyIssues(out.reply.message, lang, { formal }) : ['reply_empty'];
    rules.push(...issues);
    if (!issues.length && valid) reply = out.reply.message;
    // at most 2 follow-ups on one goal: the 4th question on it moves on
    const asks = st.topic && st.topic.goal === goal ? (Number(st.topic.asks) || 1) + 1 : 1;
    if (asks > 3 && goal !== 'done') {
      rules.push('followup_limit');
      st.skipped.push(goal);
      goal = V2.goalsOf(withItems, st.skipped).open[0] || 'done';
      reply = null;
    }
    if (!reply) {
      fallback = true;
      const fresh = items.some((x) => x.kind === 'skill' && !st.items.some((y) => y.id === x.id));
      // the chips are still offered (the AI's line about them was what broke): "to yehi likho na, add kar doon?"
      reply = fresh && !rules.includes('followup_limit') ? V2.chipsLine(lang, formal) : V2.nextLine(goal, lang, withItems, formal);
    }
  }
  const asks = st.topic && st.topic.goal === goal ? (Number(st.topic.asks) || 1) + 1 : 1;
  const newIds = new Set(items.map((x) => x.id).filter((id) => !st.items.some((y) => y.id === id)));
  const next = { items, next: st.next, skipped: st.skipped, topic: { goal, asks: Math.min(asks, 3) }, lang, formal, asked: reply };
  return { reply, lang, formal, goal, items, newIds, state: next, out, rules, fallback, cleaned, view };
}

module.exports = { turnV2, stateFrom, MAX_ITEMS };
