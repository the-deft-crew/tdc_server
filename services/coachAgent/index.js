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

async function start(userId, resumeId) {
  const { doc, session } = await load(userId, resumeId);
  if (!agentMessages(session).length) {
    session.messages.push({ from: 'tdc', agent: true, text: HELLO, at: new Date() });
    session.markModified('messages'); session.markModified('agent');
    await session.save();
  }
  const plain = plainOf(doc);
  return { messages: agentMessages(session), buttons: Tl.buttonsOf(session.agent.pending), working: workingOf(plain, session.agent.working), resume: plain, v4: scoreOf(plain), turns: session.agent.turns || 0 };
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

async function say(userId, resumeId, { text, input } = {}) {
  const ctx = await load(userId, resumeId);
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

module.exports = { start, say, choose, skill, undo, edit, AgentError: A.AgentError, HELLO, _setClient: (c) => { client = c; } };
