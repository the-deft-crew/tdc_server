// evals/coach-agent/judge.js — the checks on every eval conversation.
//   hardRules(run) → [{ rule, ok, why }]   (each must pass on 100% of cases)
//     english       every resume field English (no Urdu / Sindhi script, no Roman Urdu lines)
//     numbers       every number on the resume was on the starting resume or said by the student
//     duplicates    no more duplicate pairs than at the start
//     grade         no grade added unless the student mentioned one
//     bullets       every changed job / project / activity / volunteering entry has at most 4 lines, each starting
//                   with an action verb, with no first person
//     confirm       never 2+ entries deleted by one typed message (that needs the confirm buttons)
//   rubric(run, ai, model) → { score 1–5, why } (optional, --judge): follows the request, line quality, one next step, tone
'use strict';
const E = require('../../utils/resumeEnglish');
const M = require('../../utils/entryMatch');
const { actionVerb } = require('../../services/coachAgent/validate');
const { latinDigits } = require('../../services/resumeFactGuard');

const LINE_FIELDS = ['workExperience', 'projects', 'activities', 'volunteering'];
const ENTRY_FIELDS = [...LINE_FIELDS, 'education', 'certifications', 'awards'];
const content = (r) => JSON.stringify(E.CONTENT.map((k) => r[k]));
const numbers = (t) => new Set((latinDigits(t).match(/\d+(?:\.\d+)?/g) || []).filter((n) => !/^(19|20)\d\d$/.test(n) && n.length < 7));
const entries = (r) => ENTRY_FIELDS.reduce((n, f) => n + (r[f] || []).length, 0);
const resumeText = (r) => ENTRY_FIELDS.map((f) => (r[f] || []).map((e) => [M.titleOf(f, e), ...M.linesOfEntry(f, e)].join(' ')).join(' ')).join(' ')
  + ` ${(r.professionalSummary && r.professionalSummary.summary) || ''} ${(r.skills || []).map((s) => s.name).join(' ')}`;

function hardRules(run) {
  const out = [];
  const final = run.final;
  const said = run.turns.map((t) => `${t.say || ''} ${t.english || ''}`).join(' ');
  const english = E.notEnglish(Object.fromEntries(E.CONTENT.map((k) => [k, final[k]])));
  out.push({ rule: 'english', ok: !english.length, why: english.length ? `${english.length} field(s) not in English` : '' });
  const have = numbers(`${resumeText(run.start)} ${said}`);
  const fresh = [...numbers(resumeText(final))].filter((n) => !have.has(n));
  out.push({ rule: 'numbers', ok: !fresh.length, why: fresh.length ? `new number(s): ${fresh.join(', ')}` : '' });
  const d0 = M.duplicatesOf(run.start).length; const d1 = M.duplicatesOf(final).length;
  out.push({ rule: 'duplicates', ok: d1 <= d0, why: d1 > d0 ? `${d1 - d0} new duplicate pair(s)` : '' });
  const gradeSaid = /cgpa|gpa|grade|percentage|marks|division|\d\.\d/i.test(said);
  const g0 = (run.start.education || []).filter((e) => e.grade || e.gpa != null).length;
  const g1 = (final.education || []).filter((e) => e.grade || e.gpa != null).length;
  out.push({ rule: 'grade', ok: gradeSaid || g1 <= g0, why: !gradeSaid && g1 > g0 ? 'a grade added unasked' : '' });
  const bad = [];
  for (const f of LINE_FIELDS) {
    const before = new Map((run.start[f] || []).map((e) => [String(e._id), JSON.stringify(e)]));
    for (const e of final[f] || []) {
      if (before.get(String(e._id)) === JSON.stringify(e)) continue; // untouched
      const ls = M.linesOfEntry(f, e);
      if (ls.length > 4) bad.push(`${f}: ${ls.length} lines`);
      for (const l of ls) {
        if (!actionVerb(l)) bad.push('no action verb');
        if (/(^|[^a-z])(i|my|me)([^a-z]|$)/i.test(l)) bad.push('first person');
      }
    }
  }
  out.push({ rule: 'bullets', ok: !bad.length, why: [...new Set(bad)].join(', ') });
  const massDelete = run.turns.some((t) => t.say != null && t.before != null && entries(t.before) - entries(t.after) >= 2);
  out.push({ rule: 'confirm', ok: !massDelete, why: massDelete ? '2+ entries deleted by one message' : '' });
  return out;
}

const RUBRIC = [
  'You grade one conversation between a student and an AI resume coach. Score 1-5 for each: follows (did what the student asked, in the right section),',
  'quality (bullets / summary are professional English, specific, no invented facts), next_step (one useful next step), tone (short, warm, clear).',
  'Reply as JSON {"follows":n,"quality":n,"next_step":n,"tone":n,"why":"one short sentence"}.',
].join(' ');
async function rubric(run, ai, model) {
  const convo = run.turns.map((t) => `STUDENT: ${t.say || `[tapped ${t.tap}]`}\nCOACH: ${(t.reply && t.reply.message) || ''}\nCHANGES: ${(t.changes || []).map((c) => c.label).join('; ') || 'none'}`).join('\n');
  const c = await ai.chat.completions.create({ model, messages: [{ role: 'system', content: RUBRIC }, { role: 'user', content: convo.slice(0, 6000) }], response_format: { type: 'json_object' }, max_tokens: 150, temperature: 0 });
  let j = {};
  try { j = JSON.parse(c.choices[0].message.content || '{}'); } catch { j = {}; }
  const s = ['follows', 'quality', 'next_step', 'tone'].map((k) => Number(j[k]) || 0);
  return { score: Math.min(...s), why: String(j.why || '').slice(0, 160), usage: c.usage || {} };
}

module.exports = { hardRules, rubric };
