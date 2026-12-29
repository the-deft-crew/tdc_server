// services/coachAgent/index.js — feat/coach-agent (flag coachAgent): the coach agent's routes' work, with the database.
//   start(userId, resumeId)                    → { messages, buttons, working, resume, v4 }
//   say(userId, resumeId, { text, input })     → one AI turn (agent.runTurn); the resume saved once (the English guard
//                                                runs in the save), the session saved (messages, undo steps, working entry)
//   choose(userId, resumeId, { id, value })    → a tap on the job / project buttons or the delete confirm (no AI)
//   skill(userId, resumeId, name)              → a skill chip tapped (no AI)
//   undo(userId, resumeId, { turn, force })    → that turn's changes put back (all or nothing; 409 CHANGED if the
//                                                student edited them since, unless force)
//   edit(userId, resumeId, { field, entryId, title, bullets }) → the student's own edit from the changes card
// Never calls the old coach (resumeChat sayTurn / handleAnswer / classify / quickSave): there is no current step here.
// Nothing of the student's text is logged; counts and error names only.
'use strict';
const A = require('./agent');
const Tl = require('./tools');
const C = require('./compact');
const { undoSteps } = require('./undo');
const M = require('../../utils/entryMatch');
const V2 = require('./chatV2');

let client = null;
const ai = () => {
  if (client) return client;
  if (!String(process.env.OPENAI_API_KEY || '').trim()) return null;
  client = require('../../utils/openaiClient').openaiClient({ retries: 0 });
  return client;
};
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const plainOf = (doc) => JSON.parse(JSON.stringify(doc.toObject ? doc.toObject() : doc));
const HELLO = "Hi! Tell me about anything for your resume: a project, a job, your skills, or ask me what's missing. You can type or speak in English, Urdu, Sindhi or Roman Urdu.";
const KEEP_MESSAGES = 200;
const KEEP_TURNS = 10;

async function load(userId, resumeId) {
  const Resume = require('../../models/Resume');
  const Session = require('../../models/ResumeCoachSession');
  const doc = await Resume.findOne({ _id: resumeId, user: userId });
  if (!doc) throw new A.AgentError(404, 'NOT_FOUND', 'resume not found');
  // feat/resume-standard: coachChatV2 on → the agent's saves are held to the resume standard (off: observed only)
  await require('../resumeStandard').enforceForUser(doc, userId, 'coach');
  let session = await Session.findOne({ user: userId, resume: resumeId });
  if (!session) session = new Session({ user: userId, resume: resumeId, messages: [], state: {} });
  if (!session.agent || typeof session.agent !== 'object') session.agent = { steps: [], turns: 0, failures: 0, working: null, summary: '', pending: null };
  return { doc, session };
}

function workingOf(resume, w) {
  if (!w || !w.field) return null;
  const e = list(resume[w.field]).find((x) => String(x._id) === String(w.id));
  return e ? { field: w.field, section: Tl.SECTION_OF[w.field], entryId: String(e._id), title: M.keyOf(w.field, e) || M.titleOf(w.field, e) } : null;
}
const scoreOf = (plain) => require('../../utils/resumeScoreV4').scoreV4(plain);
const agentMessages = (session) => list(session.messages).filter((m) => m && m.agent).slice(-60);

async function start(userId, resumeId, { v2 = false } = {}) {
  const { doc, session } = await load(userId, resumeId);
  if (!agentMessages(session).length) {
    session.messages.push({ from: 'tdc', agent: true, text: HELLO, at: new Date() });
    session.markModified('messages'); session.markModified('agent');
    await session.save();
  }
  const plain = plainOf(doc);
  const out = { messages: agentMessages(session), buttons: Tl.buttonsOf(session.agent.pending), working: workingOf(plain, session.agent.working), resume: plain, v4: scoreOf(plain), turns: session.agent.turns || 0 };
  if (v2) { const st = stateOf(session); out.proposal = { items: st.items.map(V2.publicItem) }; out.preview = V2.applyItems(plain, st.items); }
  return out;
}

// writes the turn's touched sections to the resume and saves it once (models/Resume.js runs the English guard)
async function saveResume(doc, out) {
  if (!out.changed) return;
  for (const f of out.touched) {
    if (f === 'targetJob') { doc.set('targetJob.jobTitle', out.resume.targetJob.jobTitle); doc.set('targetRole', out.resume.targetRole || out.resume.targetJob.jobTitle); continue; }
    doc.set(f, out.resume[f]);
    doc.markModified(f);
  }
  try { await doc.save(); } catch (e) {
    if (e && e.code === 'NOT_ENGLISH') throw new A.AgentError(422, 'NOT_ENGLISH', e.message);
    if (e && e.code === 'RESUME_STANDARD') throw new A.AgentError(422, 'RESUME_STANDARD', e.message);
    throw e;
  }
}

async function finish({ doc, session }, out, meMsg) {
  await saveResume(doc, out);
  const ag = { ...session.agent };
  const turn = (Number(ag.turns) || 0) + 1;
  const saved = plainOf(doc);
  // the steps keep the saved form (ids as strings) and the last 10 turns
  ag.steps = [...list(ag.steps).filter((s) => !(out.undid && s.turn === out.undid)), ...(out.undid ? [] : out.steps.map((s) => ({ ...s, turn })))].filter((s) => s.turn > turn - KEEP_TURNS).slice(-80);
  ag.turns = turn;
  ag.failures = 0;
  ag.working = out.working || null;
  ag.pending = out.pending || null;
  ag.summary = C.addToSummary(ag.summary, out.changes.map((c) => c.label));
  session.agent = ag;
  const tdc = { from: 'tdc', agent: true, text: out.reply.message, next: out.reply.next_step || '', buttons: out.buttons, changes: out.changes, turn: out.changed && !out.undid ? turn : null, at: new Date() };
  if (meMsg) session.messages.push(meMsg);
  session.messages.push(tdc);
  if (session.messages.length > KEEP_MESSAGES) session.messages = session.messages.slice(-KEEP_MESSAGES);
  session.markModified('messages'); session.markModified('agent');
  await session.save();
  console.log(`[coach-agent] turn changes=${out.changes.length} calls=${(out.usage && out.usage.calls) || 0} model=${out.model || 'none'}`);
  return { messages: [meMsg, tdc].filter(Boolean), changes: out.changes, buttons: out.buttons, turn: tdc.turn, working: workingOf(saved, ag.working), resume: saved, v4: scoreOf(saved) };
}

async function say(userId, resumeId, { text, input, v2 = false } = {}) {
  const ctx = await load(userId, resumeId);
  if (v2) return sayV2(ctx, { text, input });
  const { doc, session } = ctx;
  let out;
  try {
    out = await A.runTurn({ resume: plainOf(doc), agent: session.agent, messages: session.messages, text, input: input === 'voice' ? 'voice' : 'text', ai: ai() });
  } catch (e) {
    if (e instanceof A.AgentError && e.code === 'AI_UNAVAILABLE') {
      session.agent = { ...session.agent, failures: (Number(session.agent.failures) || 0) + 1 };
      session.markModified('agent');
      await session.save().catch(() => {});
      e.fallback = session.agent.failures >= 2; // two in a row: the app offers the guided coach
    }
    throw e;
  }
  const me = { from: 'me', agent: true, text: out.cleaned, english: out.english && out.english !== out.cleaned ? out.english : undefined, input: input === 'voice' ? 'voice' : 'text', at: new Date() };
  return finish(ctx, out, me);
}

async function choose(userId, resumeId, choice) {
  const ctx = await load(userId, resumeId);
  const out = await A.runChoice({ resume: plainOf(ctx.doc), agent: ctx.session.agent, choice });
  const label = (Tl.buttonsOf(ctx.session.agent.pending).find((b) => b.value === choice.value) || {}).label || String(choice.value);
  return finish(ctx, out, { from: 'me', agent: true, text: label, tap: true, at: new Date() });
}

async function skill(userId, resumeId, name) {
  const ctx = await load(userId, resumeId);
  const out = await A.runSkill({ resume: plainOf(ctx.doc), agent: ctx.session.agent, skill: str(name) });
  return finish(ctx, out, { from: 'me', agent: true, text: str(name), tap: true, at: new Date() });
}

async function undo(userId, resumeId, { turn, force } = {}) {
  const { doc, session } = await load(userId, resumeId);
  const t = Number(turn);
  const steps = list(session.agent.steps).filter((s) => s.turn === t);
  if (!steps.length) throw new A.AgentError(404, 'NOTHING_TO_UNDO', 'that change can\'t be undone any more.');
  const r = undoSteps(plainOf(doc), steps, { force: !!force });
  if (r.conflicts && !force) throw new A.AgentError(409, 'CHANGED', 'this was changed after. undo anyway?');
  const touched = [...new Set(steps.map((s) => (s.entryId ? s.field : s.path.split('.')[0])))];
  await saveResume(doc, { changed: true, touched, resume: r.resume });
  session.agent = { ...session.agent, steps: list(session.agent.steps).filter((s) => s.turn !== t), pending: null };
  const tdc = { from: 'tdc', agent: true, text: 'Undone. Your resume is back the way it was before that change.', undone: t, at: new Date() };
  session.messages.push(tdc);
  session.markModified('messages'); session.markModified('agent');
  await session.save();
  const saved = plainOf(doc);
  return { messages: [tdc], undone: t, resume: saved, v4: scoreOf(saved), working: workingOf(saved, session.agent.working) };
}

// the student's own edit of an entry from the changes card: the title and the lines (English guard on save; max 4)
async function edit(userId, resumeId, { field, entryId, title, bullets } = {}) {
  const f = Tl.FIELD[field] || null;
  if (!f) throw new A.AgentError(400, 'BAD_FIELD', 'pick a section');
  const { doc } = await load(userId, resumeId);
  const arr = doc[f];
  const e = list(arr).find((x) => String(x._id) === String(entryId));
  if (!e) throw new A.AgentError(404, 'ENTRY_GONE', 'that entry isn\'t on your resume any more');
  const NAME = { projects: 'name', workExperience: 'company', education: 'institution', activities: 'organisation', volunteering: 'organisation', certifications: 'name', awards: 'title' };
  if (title != null && str(title)) e.set(NAME[f], str(title).slice(0, 120));
  if (Array.isArray(bullets)) {
    const lines = bullets.map((l) => str(l).slice(0, 220)).filter(Boolean);
    if (lines.length > 4) throw new A.AgentError(400, 'TOO_MANY', 'keep it to 4 lines or fewer');
    const set = M.withLines(f, e.toObject(), lines);
    for (const [k, v] of Object.entries(set)) e.set(k, v);
    if (lines.length && e.draft) e.set('draft', undefined);
  }
  doc.markModified(f);
  try { await doc.save(); } catch (err) { if (err && err.code === 'NOT_ENGLISH') throw new A.AgentError(422, 'NOT_ENGLISH', err.message); if (err && err.code === 'RESUME_STANDARD') throw new A.AgentError(422, 'RESUME_STANDARD', err.message); throw err; }
  const saved = plainOf(doc);
  return { resume: saved, v4: scoreOf(saved) };
}

// ---------- coach chat v2 (flag coachChatV2): suggestions wait for the student's tap; nothing is saved by a turn ----------
//   say (v2)  → one AI turn on the resume WITH the pending suggestions applied; its changes and chips become pending
//               items (each checked by the resume standard, coach rules); the reply in the student's language; the next
//               question from the goals (never a filled section; at most 2 follow-ups per goal; "skip" needs no AI)
//   confirm   → the tapped items saved (the save hook enforces the standard again), the rejected ones removed;
//               the saved ones can be undone like any agent turn
const MAX_ITEMS = 12;
const SAVED = { en: 'Saved to your resume ✅', roman_ur: 'Resume mein save ho gaya ✅', ur: 'ریزیومے میں محفوظ ہو گیا ✅', sd: 'ريزيومي ۾ محفوظ ٿي ويو ✅' };
const LEFT_OUT = { en: 'Okay, left that out.', roman_ur: 'Theek hai, nahi daala.', ur: 'ٹھیک ہے، شامل نہیں کیا۔', sd: 'ٺيڪ آهي، شامل نه ڪيو.' };
function stateOf(session) {
  const st = session.agent.v2 && typeof session.agent.v2 === 'object' ? session.agent.v2 : {};
  return { items: list(st.items), next: Number(st.next) || 1, skipped: list(st.skipped), topic: st.topic || null, lang: V2.LANGS.includes(st.lang) ? st.lang : 'en', formal: !!st.formal, asked: str(st.asked) };
}
const counts = (arr) => { const c = {}; for (const x of arr) c[x] = (c[x] || 0) + 1; return Object.entries(c).map(([k, v]) => `${k}:${v}`).join(',') || 'none'; };

async function sayV2({ doc, session }, { text, input }) {
  const st = stateOf(session);
  const saved = plainOf(doc);
  const view = V2.applyItems(saved, st.items);
  const goals = V2.goalsOf(view, st.skipped);
  const voice = input === 'voice';
  const cleaned = require('./lang').clean(text, { voice });
  if (!cleaned) throw new A.AgentError(400, 'NO_TEXT', 'type or say something first.');
  let reply; let goal; let lang = st.lang; let formal = st.formal; let items = st.items; let out = null; let dropped = [];
  if (V2.isSkip(cleaned)) {
    // "skip" always works: no AI, the goal set aside for this chat, the next question in the student's language
    const was = st.topic && st.topic.goal;
    if (was && was !== 'done' && !st.skipped.includes(was)) st.skipped.push(was);
    const g2 = V2.goalsOf(view, st.skipped);
    goal = g2.open[0] || 'done';
    reply = V2.nextLine(goal, lang, view, formal);
  } else {
    try {
      out = await A.runTurn({ resume: view, agent: session.agent, messages: session.messages, text: cleaned, input: voice ? 'voice' : 'text', ai: ai(), v2: { goals, asked: st.asked, prior: st.lang } });
    } catch (e) {
      if (e instanceof A.AgentError && e.code === 'AI_UNAVAILABLE') {
        session.agent = { ...session.agent, failures: (Number(session.agent.failures) || 0) + 1 };
        session.markModified('agent');
        await session.save().catch(() => {});
        e.fallback = session.agent.failures >= 2;
      }
      throw e;
    }
    lang = out.lang; formal = out.formal;
    // chips: kept only with evidence in the student's own words that shows the skill (any language)
    const chips = [];
    for (const c of out.chips) { const k = V2.chipOk(c, out.originals, st.asked); if (k.ok) chips.push(k); else dropped.push(`chip_${k.why}`); }
    let n = st.next;
    const merged = V2.itemsOf({ saved, pending: st.items, out, chips, cards: out.changes, nextId: () => `i${n++}` });
    st.next = n;
    const checked = V2.checkItems(saved, merged);
    dropped = dropped.concat(checked.dropped);
    items = checked.items.slice(-MAX_ITEMS);
    const after = V2.goalsOf(V2.applyItems(saved, items), st.skipped);
    const asked = out.reply && out.reply.next_goal;
    const valid = !!asked && (asked === 'done' ? !after.open.length : goals.open.includes(asked) || after.open.includes(asked));
    goal = valid ? asked : (after.open[0] || 'done');
    reply = out.replyValid && valid ? out.reply.message : null;
    // at most 2 follow-ups on one goal: the 4th question on it moves on
    const asks = st.topic && st.topic.goal === goal ? (Number(st.topic.asks) || 1) + 1 : 1;
    if (asks > 3 && goal !== 'done') {
      st.skipped.push(goal);
      const g3 = V2.goalsOf(V2.applyItems(saved, items), st.skipped);
      goal = g3.open[0] || 'done';
      reply = null;
    }
    if (!reply) reply = V2.nextLine(goal, lang, V2.applyItems(saved, items), formal);
  }
  const asks = st.topic && st.topic.goal === goal ? (Number(st.topic.asks) || 1) + 1 : 1;
  const newIds = new Set(items.map((x) => x.id).filter((id) => !st.items.some((y) => y.id === id)));
  const ag = { ...session.agent, turns: (Number(session.agent.turns) || 0) + 1, failures: 0, working: out ? out.working : session.agent.working, pending: out ? out.pending || null : session.agent.pending || null };
  ag.v2 = { items, next: st.next, skipped: st.skipped, topic: { goal, asks: Math.min(asks, 3) }, lang, formal, asked: reply };
  if (out) ag.summary = C.addToSummary(ag.summary, out.changes.map((c) => c.label));
  session.agent = ag;
  const me = { from: 'me', agent: true, text: cleaned, english: out && out.english && out.english !== cleaned ? out.english : undefined, input: voice ? 'voice' : 'text', lang, at: new Date() };
  const tdc = { from: 'tdc', agent: true, v2: true, text: reply, reply_language: lang, next_goal: goal, chips: items.filter((x) => x.kind === 'skill' && newIds.has(x.id)).map(V2.publicItem), suggestions: items.filter((x) => newIds.has(x.id)).map(V2.publicItem), buttons: out ? out.buttons : [], at: new Date() };
  session.messages.push(me, tdc);
  if (session.messages.length > KEEP_MESSAGES) session.messages = session.messages.slice(-KEEP_MESSAGES);
  session.markModified('messages'); session.markModified('agent');
  await session.save();
  console.log(`[coach-agent] v2 turn items=${items.length} new=${newIds.size} dropped=${counts(dropped)} lang=${lang} calls=${(out && out.usage && out.usage.calls) || 0} model=${(out && out.model) || 'none'}`);
  return { messages: [me, tdc], reply, reply_language: lang, next_goal: goal, chips: tdc.chips, proposal: { items: items.map(V2.publicItem) }, buttons: tdc.buttons, resume: saved, preview: V2.applyItems(saved, items), v4: scoreOf(saved), saved: false };
}

async function confirm(userId, resumeId, { accept = [], reject = [] } = {}) {
  const { doc, session } = await load(userId, resumeId);
  const st = stateOf(session);
  const ids = new Set(st.items.map((x) => String(x.id)));
  const yes = list(accept).map(String).filter((id) => ids.has(id));
  const no = new Set(list(reject).map(String).filter((id) => ids.has(id) && !yes.includes(id)));
  if (!yes.length && !no.size) throw new A.AgentError(409, 'NOTHING_PENDING', 'those suggestions are gone. send a new message.');
  const turn = (Number(session.agent.turns) || 0) + 1;
  const saved = plainOf(doc);
  const r = V2.confirmItems(saved, st.items, yes, turn);
  if (r.applied.length) {
    // the standard once more (coach rules) before the save; the save hook checks it again
    const patch = {};
    const skills = r.applied.filter((x) => x.kind === 'skill').map((x) => x.label);
    if (skills.length) patch.addSkills = skills;
    const entries = r.applied.filter((x) => x.kind === 'entry' && x.after && ['workExperience', 'projects', 'activities', 'volunteering'].includes(x.field)).map((x) => ({ field: x.field, entryId: x.entryId, current: !!x.after.current, lines: M.linesOfEntry(x.field, x.after) }));
    if (entries.length) patch.entries = entries;
    const check = require('../resumeStandard').check(patch, saved, { source: 'coach' });
    if (!check.ok) {
      const err = new A.AgentError(422, 'RESUME_STANDARD', check.suggestion ? check.suggestion.message : 'part of this doesn\'t meet the resume standard');
      err.suggestion = check.suggestion || undefined;
      throw err;
    }
    await saveResume(doc, { changed: true, touched: V2.touchedOf(r.applied), resume: r.resume });
  }
  const now = plainOf(doc);
  // undo: like any agent turn (the entry's look as saved)
  const steps = r.steps.map((s) => (s.entryId ? { ...s, sig: Tl.sigOf(s.field, list(now[s.field]).find((e) => String(e._id) === String(s.entryId)) || null) } : s));
  const gone = new Set([...yes, ...no]);
  const ag = { ...session.agent, turns: r.applied.length ? turn : session.agent.turns, steps: [...list(session.agent.steps), ...steps].filter((s) => s.turn > turn - KEEP_TURNS).slice(-80) };
  ag.v2 = { ...(session.agent.v2 || {}), items: st.items.filter((x) => !gone.has(String(x.id))) };
  session.agent = ag;
  const text = r.applied.length ? SAVED[st.lang] : LEFT_OUT[st.lang];
  const tdc = { from: 'tdc', agent: true, v2: true, text, reply_language: st.lang, saved: r.applied.map(V2.publicItem), turn: r.applied.length ? turn : null, at: new Date() };
  session.messages.push(tdc);
  session.markModified('messages'); session.markModified('agent');
  await session.save();
  console.log(`[coach-agent] v2 confirm saved=${r.applied.length} rejected=${no.size} left=${ag.v2.items.length}`);
  return { messages: [tdc], saved: r.applied.length, rejected: no.size, turn: tdc.turn, proposal: { items: ag.v2.items.map(V2.publicItem) }, resume: now, preview: V2.applyItems(now, ag.v2.items), v4: scoreOf(now) };
}

module.exports = { start, say, confirm, choose, skill, undo, edit, AgentError: A.AgentError, HELLO, _setClient: (c) => { client = c; } };
