// services/coachEvents.js (feat/coach-guide): what the resume coach records for the admin page, and how an AI failure is
// handled. Counts only (models/CoachEvent): never a student's id, name or words.
//   record(kind, fields)     one event; never throws, never holds the student's reply
//   run(fn)                  runs one chat turn with its own context, so an AI failure deep inside is known to the turn
//   failed(routes?)          the AI routes that failed in this turn (after the retry)
//   aiFailure({ model, route, errType })  logs "[ai] failure …" (no student text), records it, and alerts the admins
//                            once per 10 minutes when failures in the last 10 minutes reach COACH_AI_ALERT_THRESHOLD
//                            (default 20)
//   report({ from, to, university, role })  the admin page: chats started / finished, score before → after (average),
//                            median questions, most-skipped questions, questions asked by topic, AI failures, fallbacks
//                            and cap hits per day; the filter lists (universities, roles). Karachi days.
'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const { karachiDay } = require('../utils/userRateLimit');

const als = new AsyncLocalStorage();
const Event = () => require('../models/CoachEvent');
const DAY_MS = 24 * 3600 * 1000;
const str = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
let notifyFn = null; // tests swap it
let lastAlertAt = 0; // this instance; the CoachEvent "alert" row covers the others

async function record(kind, f = {}, now = Date.now()) {
  try {
    await Event().create({
      kind, day: karachiDay(now), at: new Date(now), key: str(f.key, 40), university: str(f.university, 120), role: str(f.role, 20),
      ...(Number.isFinite(f.scoreBefore) ? { scoreBefore: f.scoreBefore } : {}), ...(Number.isFinite(f.scoreAfter) ? { scoreAfter: f.scoreAfter } : {}),
      ...(Number.isFinite(f.questions) ? { questions: f.questions } : {}),
      model: str(f.model, 40), route: str(f.route, 30), errType: str(f.errType, 40), expiresAt: new Date(now + 180 * DAY_MS),
    });
  } catch (e) { console.warn(`[coach-events] not recorded (${(e && e.name) || 'Error'})`); }
}

const run = (fn) => als.run({ failures: [], fallbacks: [] }, fn);
const failed = () => { const s = als.getStore(); return s ? s.failures.slice() : []; };
const errTypeOf = (e) => str((e && (e.status ? `${e.name || 'Error'}_${e.status}` : e.code || e.name)) || 'Error', 40);
const threshold = () => { const n = Number(process.env.COACH_AI_ALERT_THRESHOLD); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 20; };

async function notifyAdmins(payload) {
  const User = require('../models/User');
  const Notification = require('../models/Notification');
  const admins = await User.find({ role: 'admin' }).select('_id').lean();
  for (const a of admins) await Notification.create({ recipient: a._id, type: 'Alert', icon: 'alert-circle', ...payload }).catch(() => {});
  return admins.length;
}

async function aiFailure({ model, route, err }, now = Date.now()) {
  const errType = errTypeOf(err);
  console.warn(`[ai] failure type=${errType} model=${str(model, 40)} route=${str(route, 30) || 'coach'}`);
  const s = als.getStore();
  if (s) s.failures.push(str(route, 30) || 'coach');
  await record('ai_failure', { model, route: route || 'coach', errType }, now);
  try {
    if (now - lastAlertAt < 10 * 60 * 1000) return;
    const since = new Date(now - 10 * 60 * 1000);
    const n = await Event().countDocuments({ kind: 'ai_failure', at: { $gte: since } });
    if (n < threshold()) return;
    if (await Event().countDocuments({ kind: 'alert', at: { $gte: since } })) { lastAlertAt = now; return; }
    lastAlertAt = now;
    await record('alert', { key: 'ai_failures', route: route || 'coach' }, now);
    const admins = await (notifyFn || notifyAdmins)({
      title: 'Resume coach: AI failing',
      description: `${n} AI calls failed in the last 10 minutes (latest: ${errType} on ${route || 'coach'}). Students are told the AI is busy and their answers are kept. Check the OpenAI key, quota and status.`,
      metadata: { kind: 'coach_ai_failures', failures: n, errType, route: route || 'coach' },
    });
    console.error(`[ai] ${n} failures in 10 minutes: ${admins} admin(s) alerted`);
  } catch (e) { console.warn(`[ai] alert check failed (${(e && e.name) || 'Error'})`); }
}
function fallback(route) { const s = als.getStore(); if (s) s.fallbacks.push(route); return record('fallback', { route }); }
const capHit = (route) => record('cap_hit', { route });

// ---------- the admin page ----------
const median = (xs) => { const a = xs.filter(Number.isFinite).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const avg = (xs) => { const a = xs.filter(Number.isFinite); return a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 10) / 10 : null; };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function rangeOf(q = {}, now = Date.now()) {
  const to = DAY_RE.test(q.to) ? q.to : karachiDay(now);
  const from = DAY_RE.test(q.from) ? q.from : karachiDay(Date.parse(`${to}T12:00:00+05:00`) - 29 * DAY_MS);
  return from <= to ? { from, to } : { from: to, to: from };
}
async function report(q = {}, now = Date.now()) {
  const { from, to } = rangeOf(q, now);
  const all = await Event().find({ day: { $gte: from, $lte: to } }).select('kind day key university role scoreBefore scoreAfter questions route errType').lean();
  const uni = str(q.university, 120); const role = str(q.role, 20);
  const STUDENT = ['started', 'finished', 'skipped', 'asked'];
  const rows = all.filter((r) => STUDENT.includes(r.kind) && (!uni || r.university === uni) && (!role || r.role === role));
  const sys = all.filter((r) => !STUDENT.includes(r.kind));
  const of = (k) => rows.filter((r) => r.kind === k);
  const fin = of('finished');
  const tally = (xs) => [...xs.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  const days = new Map();
  for (const r of sys) {
    const d = days.get(r.day) || { day: r.day, aiFailures: 0, fallbacks: 0, capHits: 0, busy: 0, alerts: 0 };
    if (r.kind === 'ai_failure') d.aiFailures += 1; else if (r.kind === 'fallback') d.fallbacks += 1; else if (r.kind === 'cap_hit') d.capHits += 1; else if (r.kind === 'busy') d.busy += 1; else d.alerts += 1;
    days.set(r.day, d);
  }
  const started = all.filter((r) => r.kind === 'started');
  const universities = [...new Set(started.map((r) => r.university))];
  const roles = [...new Set(started.map((r) => r.role))];
  return {
    range: { from, to },
    filters: { university: q.university || '', role: q.role || '' },
    chats: { started: of('started').length, finished: fin.length },
    score: { before: avg(fin.map((r) => r.scoreBefore)), after: avg(fin.map((r) => r.scoreAfter)) },
    medianQuestions: median(fin.map((r) => r.questions)),
    mostSkipped: tally(of('skipped').map((r) => r.key || 'other')).slice(0, 8),
    askedTopics: tally(of('asked').map((r) => r.key || 'other')).slice(0, 10),
    perDay: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    errorTypes: tally(sys.filter((r) => r.kind === 'ai_failure').map((r) => r.errType || 'Error')).slice(0, 6),
    universities: universities.filter(Boolean).sort(),
    roles: roles.filter(Boolean).sort(),
  };
}

module.exports = { record, run, failed, aiFailure, fallback, capHit, report, rangeOf, _setNotify: (fn) => { notifyFn = fn; }, _reset: () => { lastAlertAt = 0; notifyFn = null; } };
