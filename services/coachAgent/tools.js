// services/coachAgent/tools.js — feat/coach-agent: what each tool does to the resume. DB-free: every tool edits ctx.resume
// (a plain copy) and records an undo step; nothing is saved until the whole turn has worked (services/coachAgent/index.js).
//   makeCtx({ resume, originals, turnText, working, turn }) → ctx
//   run(ctx, name, args)  → the tool result for the model: { ok: true, ... } or { ok: false, errors: [...] }
//   choose(ctx, pending, value) → a tap on the job / project buttons or the delete confirm (no AI)
//   changesOf(ctx)        → the changes card: [{ kind, section, entryId, title, details, label }]
// Rules (validate.js): English only, nothing the student didn't say, proper capitals for names, 1–4 bullets starting with
// an action verb and no first person, a grade only when the student gave one, the same entry never added twice (an add
// that matches an entry already there updates it instead), two or more deletes only after the student confirms.
'use strict';
const crypto = require('crypto');
const M = require('../../utils/entryMatch');
const V = require('./validate');
const C = require('./compact');

const { list, str } = V;
const FIELD = { experience: 'workExperience', workExperience: 'workExperience', projects: 'projects', education: 'education', activities: 'activities', volunteering: 'volunteering', certifications: 'certifications', awards: 'awards' };
const SECTION_OF = { workExperience: 'experience', projects: 'projects', education: 'education', activities: 'activities', volunteering: 'volunteering', certifications: 'certifications', awards: 'awards' };
const LINES = ['workExperience', 'projects', 'activities', 'volunteering'];
const PREFIX = Object.fromEntries(C.SECTIONS);
const newId = () => crypto.randomBytes(12).toString('hex');
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
const sigOf = (field, e) => (e ? JSON.stringify({ t: M.titleOf(field, e), l: M.linesOfEntry(field, e), d: C.datesOf(field, e), x: list(e.technologies).map(str), u: str(e.url), g: e.gpa != null ? String(e.gpa) : str(e.grade) }) : null);

function makeCtx({ resume, originals = [], turnText = '', working = null, turn = 1, choice = false, lastTurn = null } = {}) {
  const r = clone(resume) || {};
  for (const f of Object.keys(SECTION_OF)) r[f] = list(r[f]).map((e) => ({ ...e, _id: e && e._id != null ? String(e._id) : newId() }));
  const { byRef } = C.refsOf(r);
  const refs = {};
  for (const [ref, v] of Object.entries(byRef)) refs[ref] = { field: v.field, id: v.id };
  // what counts as "the student said it": their messages this session (original + English) and the resume as it was
  const resumeText = [];
  for (const f of Object.keys(SECTION_OF)) for (const e of r[f]) resumeText.push(M.titleOf(f, e), ...M.linesOfEntry(f, e), ...list(e.technologies), str(e.url), str(e.location), str(e.fieldOfStudy));
  resumeText.push(str(r.targetJob && r.targetJob.jobTitle), str(r.professionalSummary && r.professionalSummary.summary), ...list(r.skills).map((s) => str(s && s.name)));
  return {
    resume: r, refs, turn, choice, lastTurn,
    support: { originals: [...list(originals).map(str), ...resumeText.filter(Boolean)], facts: [str(r.targetJob && r.targetJob.jobTitle)] },
    turnText: str(turnText),
    working: working && refs[working] ? working : (working && typeof working === 'object' ? findRef({ refs }, working.field, working.id) : null),
    steps: [], pending: null, rejected: 0, changed: 0, notes: [],
  };
}

function findRef(ctx, field, id) { for (const [ref, v] of Object.entries(ctx.refs)) if (v.field === field && String(v.id) === String(id)) return ref; return null; }
function entryAt(ctx, ref) {
  const v = ctx.refs[String(ref || '').trim().toLowerCase()];
  if (!v) return null;
  const arr = ctx.resume[v.field];
  const i = arr.findIndex((e) => String(e._id) === String(v.id));
  return i < 0 ? null : { field: v.field, id: v.id, index: i, entry: arr[i], ref: String(ref).toLowerCase() };
}
const titleOf = (field, e) => M.keyOf(field, e) || M.titleOf(field, e) || 'the entry';
const known = (ctx) => Object.entries(ctx.refs).map(([ref, v]) => { const x = entryAt(ctx, ref); return x ? `${ref} ${titleOf(v.field, x.entry)}` : null; }).filter(Boolean);
const bad = (ctx, errors) => { ctx.rejected += 1; return { ok: false, errors: list(errors).slice(0, 6) }; };

function step(ctx, s) { ctx.steps.push({ id: `${ctx.turn}.${ctx.steps.length + 1}`, turn: ctx.turn, ...s }); ctx.changed += 1; }
function entryStep(ctx, tool, field, id, before, after, extra = {}) {
  step(ctx, { tool, field, entryId: String(id), before: clone(before), after: clone(after), sig: sigOf(field, after), ...extra });
}

// ---------- fields ----------
const NAME_KEY = { projects: 'name', workExperience: 'company', education: 'institution', activities: 'organisation', volunteering: 'organisation', certifications: 'name', awards: 'title' };
const ROLE_KEY = { workExperience: 'position', education: 'degree', activities: 'role', volunteering: 'role' };

// the model's fields → the section's own fields, each checked; errors name the problem for the model to fix
function fieldsFor(ctx, field, f, { forAdd } = {}) {
  const out = {}; const errors = [];
  const x = f || {};
  const nameIt = (key, v, { check = true } = {}) => {
    const s = str(v).slice(0, 120);
    if (!s) return;
    if (!V.englishText(s) && /[^\x00-\x7F]/.test(s)) { errors.push(`${key}: write it in English letters`); return; }
    if (check && !V.supported(s, ctx.support)) { errors.push(`${key} "${s}": the student didn't say this name`); return; }
    out[key] = M.properCase(s);
  };
  if (x.name != null) nameIt(NAME_KEY[field], x.name);
  if (x.role != null) {
    if (!ROLE_KEY[field]) { if (field === 'certifications' || field === 'awards' || field === 'projects') { /* no role field: ignored */ } }
    else nameIt(ROLE_KEY[field], x.role, { check: false });
  }
  if (x.field_of_study != null && field === 'education') nameIt('fieldOfStudy', x.field_of_study, { check: false });
  if (x.location != null && str(x.location)) nameIt('location', x.location);
  if (x.issuer != null && str(x.issuer)) nameIt(field === 'certifications' ? 'organization' : 'issuer', x.issuer);
  const dateKey = field === 'certifications' ? ['issueDate', null] : field === 'awards' ? ['date', null] : ['startDate', 'endDate'];
  for (const [k, key] of [['start', dateKey[0]], ['end', dateKey[1] || dateKey[0]]]) {
    if (x[k] == null || !str(x[k])) continue;
    const d = V.dateOf(x[k]);
    if (!d) { errors.push(`${k}: use YYYY, YYYY-MM or present`); continue; }
    if (d.current) { if (k === 'end' && dateKey[1]) { out.current = true; out.endDate = null; } continue; }
    if (!V.yearSaid(d.year, ctx.support)) { errors.push(`${k} ${d.year}: the student didn't say this year`); continue; }
    out[key] = d.date;
    if (k === 'end' && dateKey[1]) out.current = false;
  }
  if (x.tech != null) {
    if (field !== 'projects') { if (list(x.tech).length) errors.push('tech: only projects list technologies; put the tool in a bullet'); }
    else {
      const t = [];
      for (const s of list(x.tech).map((y) => str(y).slice(0, 40)).filter(Boolean)) {
        if (!V.englishText(s) && /[^\x00-\x7F]/.test(s)) errors.push(`tech "${s}": English letters`);
        else if (!V.supported(s, ctx.support)) errors.push(`tech "${s}": the student didn't name this tool`);
        else t.push(s);
      }
      out.technologies = t;
    }
  }
  if (x.link != null && str(x.link)) {
    const l = str(x.link).slice(0, 200);
    const hay = ctx.support.originals.join(' ').toLowerCase();
    const bare = l.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
    if (!bare || !hay.includes(bare)) errors.push('link: only a link the student wrote');
    else out[field === 'certifications' ? 'credentialUrl' : 'url'] = /^https?:\/\//i.test(l) ? l : `https://${l}`;
  }
  if (x.grade != null && str(x.grade)) {
    if (field !== 'education') errors.push('grade: only on education');
    else if (!V.gradeAsked(ctx.turnText)) errors.push('grade: never add a grade the student did not give in this message');
    else out.grade = str(x.grade).slice(0, 30);
  }
  if (forAdd && !out[NAME_KEY[field]] && !(ROLE_KEY[field] && out[ROLE_KEY[field]])) errors.push(`${NAME_KEY[field]}: a new entry needs its name (if this continues the working entry, use update_entry on ${ctx.working || 'it'})`);
  return { out, errors };
}

// bullets: each checked; returns { ok: [...], errors }
function checkBullets(ctx, lines) {
  const ok = []; const errors = [];
  list(lines).forEach((l, i) => {
    const t = str(l).replace(/^[-•*▪◦]\s*/, '').replace(/\.$/, '');
    if (!t) return;
    const why = V.bulletIssues(t, ctx.support);
    if (why.length) errors.push(`bullet ${i + 1}: ${why.join(', ')}`);
    else ok.push(t);
  });
  return { ok, errors };
}
const setLines = (field, e, lines) => Object.assign(e, M.withLines(field, e, lines), lines.length ? { draft: undefined } : {});

// ---------- the tools ----------
const T = {};

T.get_resume = (ctx) => ({ ok: true, resume: C.compactResume(ctx.resume, { working: ctx.working }) });

T.set_target_role = (ctx, a) => {
  const role = str(a.role).slice(0, 80);
  if (!role || !V.englishText(role)) return bad(ctx, ['role: an English job title']);
  const before = str(ctx.resume.targetJob && ctx.resume.targetJob.jobTitle);
  ctx.resume.targetJob = { ...(ctx.resume.targetJob || {}), jobTitle: M.properCase(role) };
  ctx.resume.targetRole = ctx.resume.targetJob.jobTitle;
  step(ctx, { tool: 'set_target_role', path: 'targetJob.jobTitle', before, after: ctx.resume.targetJob.jobTitle });
  return { ok: true };
};

function addEntry(ctx, section, fields, bullets, { fromChoice } = {}) {
  const field = FIELD[section];
  if (!field) return bad(ctx, ['section: one of experience, projects, education, activities, volunteering, certifications, awards']);
  const { out, errors } = fieldsFor(ctx, field, fields, { forAdd: true });
  const b = LINES.includes(field) ? checkBullets(ctx, bullets) : { ok: [], errors: list(bullets).length && field !== 'education' ? [] : [] };
  if (b.ok.length > 4) b.errors.push('bullets: at most 4');
  if (errors.length || b.errors.length) return bad(ctx, [...errors, ...b.errors]);
  // the same entry already there (same project / company): it is updated, never added twice
  const match = M.findMatch(field, ctx.resume[field], out);
  if (match) {
    const ref = findRef(ctx, field, match._id);
    const r = updateEntry(ctx, ref, { fieldsOut: out, add: b.ok }, 'update_entry');
    if (r.ok) { ctx.working = ref; return { ...r, merged_into: ref, note: `${ref} is the same entry: updated it instead of adding a new one` }; }
    return r;
  }
  const e = { _id: newId(), ...out };
  if (LINES.includes(field)) { setLines(field, e, b.ok); if (!b.ok.length && field !== 'volunteering') e.draft = true; }
  if (field === 'projects' && !e.technologies) e.technologies = [];
  ctx.resume[field].push(e);
  const n = Object.keys(ctx.refs).filter((r) => ctx.refs[r].field === field).length;
  const ref = `${PREFIX[field]}${n + 1}`;
  ctx.refs[ref] = { field, id: e._id };
  ctx.working = ref;
  entryStep(ctx, fromChoice ? 'ask_section' : 'add_entry', field, e._id, null, e, { index: ctx.resume[field].length - 1 });
  return { ok: true, id: ref, working_entry: ref };
}
T.add_entry = (ctx, a) => addEntry(ctx, a.section, a.fields, a.bullets);

function updateEntry(ctx, ref, { fieldsOut, fields, add, bullets, remove }, tool) {
  const at = entryAt(ctx, ref);
  if (!at) return bad(ctx, [`id: no entry "${ref}". Entries: ${known(ctx).join(', ') || 'none'}`]);
  const { field, entry } = at;
  const before = clone(entry);
  let out = fieldsOut;
  if (!out) { const r = fieldsFor(ctx, field, fields || {}); if (r.errors.length) return bad(ctx, r.errors); out = r.out; }
  let lines = M.linesOfEntry(field, entry);
  if (list(remove).length) { const drop = new Set(list(remove).map(Number)); lines = lines.filter((_, i) => !drop.has(i + 1)); }
  if (bullets != null && list(bullets).length) {
    const b = checkBullets(ctx, bullets);
    if (b.errors.length) return bad(ctx, b.errors);
    lines = b.ok;
  }
  if (list(add).length) {
    const b = checkBullets(ctx, add);
    if (b.errors.length) return bad(ctx, b.errors);
    const seen = new Set(lines.map(M.norm));
    b.ok.forEach((l) => { if (!seen.has(M.norm(l))) { seen.add(M.norm(l)); lines.push(l); } });
  }
  if (LINES.includes(field) && lines.length > 4) return bad(ctx, [`bullets: ${ref} would have ${lines.length}; merge the details into at most 4 and send them all in bullets`]);
  if (field === 'projects' && out.technologies) { const have = new Set(list(entry.technologies).map(M.norm)); out.technologies = [...list(entry.technologies), ...out.technologies.filter((t) => !have.has(M.norm(t)))]; }
  Object.assign(entry, out);
  if (LINES.includes(field) || field === 'education') setLines(field, entry, lines);
  if (sigOf(field, before) === sigOf(field, entry) && JSON.stringify(before) === JSON.stringify(entry)) return { ok: true, id: ref, unchanged: true };
  ctx.working = ref;
  entryStep(ctx, tool, field, entry._id, before, entry);
  return { ok: true, id: ref, bullets: lines.length };
}
T.update_entry = (ctx, a) => updateEntry(ctx, a.id, { fields: a.fields, add: a.add_bullets, bullets: a.bullets, remove: a.remove_bullets }, 'update_entry');

T.rewrite_entry = (ctx, a) => {
  const at = entryAt(ctx, a.id);
  if (!at) return bad(ctx, [`id: no entry "${a.id}". Entries: ${known(ctx).join(', ') || 'none'}`]);
  const old = M.linesOfEntry(at.field, at.entry);
  const b = list(a.bullets);
  if (!b.length) return bad(ctx, ['bullets: send the rewritten bullets']);
  if (old.length && b.length > Math.max(old.length, 2)) return bad(ctx, [`bullets: a rewrite keeps the same facts in ${old.length} bullets or fewer`]);
  if (a.style === 'shorter' && old.length && b.join(' ').length >= old.join(' ').length) return bad(ctx, ['bullets: "shorter" must be shorter than now']);
  return updateEntry(ctx, a.id, { fields: {}, bullets: b }, 'rewrite_entry');
};

function deleteRefs(ctx, refs) {
  const done = [];
  for (const ref of refs) {
    const at = entryAt(ctx, ref);
    if (!at) continue;
    ctx.resume[at.field].splice(at.index, 1);
    entryStep(ctx, 'delete_entries', at.field, at.id, at.entry, null, { index: at.index, title: titleOf(at.field, at.entry) });
    if (ctx.working === ref) ctx.working = null;
    done.push(ref);
  }
  return done;
}
T.delete_entries = (ctx, a) => {
  const all = !!a.all;
  const ids = all ? Object.keys(ctx.refs).filter((r) => entryAt(ctx, r)) : list(a.ids).map((x) => String(x).toLowerCase());
  const missing = ids.filter((r) => !entryAt(ctx, r));
  if (!all && (!ids.length || missing.length)) return bad(ctx, [`ids: no entry ${missing.join(', ') || '(none given)'}. Entries: ${known(ctx).join(', ') || 'none'}`]);
  if (all || ids.length >= 2) {
    if (all && !ids.length && !str(ctx.resume.professionalSummary && ctx.resume.professionalSummary.summary) && !list(ctx.resume.skills).length) return { ok: true, nothing: true };
    const titles = ids.map((r) => { const x = entryAt(ctx, r); return titleOf(x.field, x.entry); });
    ctx.pending = { id: `c${ctx.turn}`, kind: 'confirm', all, refs: ids.map((r) => ({ ...ctx.refs[r] })), titles, question: all ? 'Delete everything on your resume?' : `Delete ${ids.length} entries (${titles.join(', ')})?` };
    return { ok: true, needs_confirm: true, note: 'the student gets "yes, delete" / "no, keep" buttons; nothing is deleted yet. Ask them in the reply.' };
  }
  deleteRefs(ctx, ids);
  return { ok: true, deleted: ids };
};

T.merge_entries = (ctx, a) => {
  const ids = [...new Set(list(a.ids).map((x) => String(x).toLowerCase()))];
  const keep = String(a.keep || ids[0] || '').toLowerCase();
  const ats = ids.map((r) => entryAt(ctx, r));
  if (ids.length < 2 || ats.some((x) => !x) || !ids.includes(keep)) return bad(ctx, [`ids: two or three existing refs and keep one of them. Entries: ${known(ctx).join(', ')}`]);
  if (new Set(ats.map((x) => x.field)).size > 1) return bad(ctx, ['ids: entries in different sections can\'t be merged; move one first']);
  const field = ats[0].field;
  const k = entryAt(ctx, keep);
  const before = clone(k.entry);
  let merged = clone(k.entry);
  for (const x of ats) if (x.ref !== keep) merged = M.mergeInto(field, merged, x.entry);
  let lines = M.linesOfEntry(field, merged);
  if (list(a.bullets).length) { const b = checkBullets(ctx, a.bullets); if (b.errors.length) return bad(ctx, b.errors); lines = b.ok; }
  if (LINES.includes(field) && lines.length > 4) return bad(ctx, [`bullets: the merged entry has ${lines.length} lines; send at most 4 combined bullets in bullets`]);
  Object.assign(k.entry, merged);
  setLines(field, k.entry, lines);
  entryStep(ctx, 'merge_entries', field, k.id, before, k.entry);
  deleteRefs(ctx, ids.filter((r) => r !== keep));
  ctx.working = keep;
  return { ok: true, id: keep };
};

T.move_entry = (ctx, a) => {
  const at = entryAt(ctx, a.id);
  const to = FIELD[a.section];
  if (!at) return bad(ctx, [`id: no entry "${a.id}". Entries: ${known(ctx).join(', ') || 'none'}`]);
  if (!to) return bad(ctx, ['section: unknown']);
  if (to === at.field) return { ok: true, id: a.id, unchanged: true };
  const { moveEntry } = require('../resumeMove');
  const before = clone(at.entry);
  let r;
  try { r = moveEntry(ctx.resume, at.field, at.id, to === 'workExperience' ? 'experience' : to); } catch (e) { return bad(ctx, [e.message]); }
  const moved = ctx.resume[to][ctx.resume[to].length - 1];
  moved._id = moved._id ? String(moved._id) : newId();
  void r;
  entryStep(ctx, 'move_entry', at.field, at.id, before, null, { index: at.index, movedTo: to, title: titleOf(at.field, before) });
  const n = Object.keys(ctx.refs).filter((x) => ctx.refs[x].field === to).length;
  const ref = `${PREFIX[to]}${n + 1}`;
  ctx.refs[ref] = { field: to, id: moved._id };
  entryStep(ctx, 'move_entry', to, moved._id, null, moved, { index: ctx.resume[to].length - 1, movedFrom: at.field });
  ctx.working = ref;
  return { ok: true, id: ref };
};

T.suggest_skills = async (ctx) => {
  // the builder's own picker with no AI: the role kit, ranked by what the resume shows
  const out = await require('../resumeAssist').skills({ resume: ctx.resume, noAi: true });
  const names = list(out && out.items).map((x) => str(x && x.name)).filter(Boolean).slice(0, 8);
  ctx.skillChips = names;
  return { ok: true, suggestions: names, note: 'they show as buttons; the student taps the ones they have' };
};

T.set_skills = (ctx, a, { tapped } = {}) => {
  const skills = list(ctx.resume.skills);
  const before = clone(skills);
  const have = new Set(skills.map((s) => M.norm(s && s.name)));
  const errors = []; const added = []; let removed = 0;
  for (const s of list(a.add).map((x) => str(x).slice(0, 40)).filter(Boolean)) {
    if (!V.englishText(s) && /[^\x00-\x7F]/.test(s)) { errors.push(`"${s}": English`); continue; }
    if (!tapped && !V.supported(s, ctx.support)) { errors.push(`"${s}": the student didn't name this skill (suggest it instead)`); continue; }
    if (have.has(M.norm(s))) continue;
    have.add(M.norm(s)); skills.push({ name: s }); added.push(s);
  }
  const drop = new Set(list(a.remove).map(M.norm));
  const kept = skills.filter((s) => { const x = drop.has(M.norm(s && s.name)); if (x) removed += 1; return !x; });
  if (errors.length && !added.length && !removed) return bad(ctx, errors);
  if (!added.length && !removed) return { ok: true, unchanged: true };
  ctx.resume.skills = kept;
  step(ctx, { tool: 'set_skills', path: 'skills', before, after: clone(kept), added: added.length, removed });
  return errors.length ? { ok: true, added, removed, errors } : { ok: true, added, removed };
};

T.remove_field = (ctx, a) => {
  const p = str(a.path).toLowerCase();
  if (p === 'summary') {
    const before = str(ctx.resume.professionalSummary && ctx.resume.professionalSummary.summary);
    if (!before) return { ok: true, unchanged: true };
    ctx.resume.professionalSummary = { ...(ctx.resume.professionalSummary || {}), summary: '' };
    step(ctx, { tool: 'remove_field', path: 'professionalSummary.summary', before, after: '', what: 'summary' });
    return { ok: true };
  }
  const m = p.match(/^([a-z]+\d+)\.(grade|gpa|percentage|cgpa|dates|link|tech|location)$/);
  if (!m) return bad(ctx, ['path: "<ref>.grade", "<ref>.dates", "<ref>.link", "<ref>.tech", "<ref>.location" or "summary"']);
  const at = entryAt(ctx, m[1]);
  if (!at) return bad(ctx, [`no entry "${m[1]}"`]);
  const before = clone(at.entry);
  const e = at.entry;
  const what = m[2];
  if (['grade', 'gpa', 'percentage', 'cgpa'].includes(what)) { e.grade = ''; e.gpa = null; }
  else if (what === 'dates') { e.startDate = null; e.endDate = null; e.current = false; e.issueDate = null; e.date = null; }
  else if (what === 'link') { e.url = ''; e.githubUrl = ''; e.credentialUrl = ''; }
  else if (what === 'tech') e.technologies = [];
  else if (what === 'location') e.location = '';
  if (JSON.stringify(before) === JSON.stringify(e)) return { ok: true, unchanged: true };
  entryStep(ctx, 'remove_field', at.field, at.id, before, e, { what });
  return { ok: true };
};

T.write_summary = (ctx, a) => {
  const t = str(a.text).slice(0, 450);
  if (!t) return bad(ctx, ['text: write the summary']);
  const why = [];
  if (!V.englishText(t)) why.push('not_english');
  if (/(^|[^a-z])(i|me|my|i'm|i've)([^a-z]|$)/i.test(t)) why.push('first_person');
  const { factsOk } = require('../resumeFactGuard');
  const f = factsOk(t, { originals: ctx.support.originals, facts: ctx.support.facts });
  for (const w of f.why) if (w !== 'first_person' && w !== 'new_result' && !why.includes(w)) why.push(w);
  if (why.length) return bad(ctx, [`summary: ${why.join(', ')}`]);
  const before = str(ctx.resume.professionalSummary && ctx.resume.professionalSummary.summary);
  ctx.resume.professionalSummary = { ...(ctx.resume.professionalSummary || {}), summary: t };
  step(ctx, { tool: 'write_summary', path: 'professionalSummary.summary', before, after: t });
  return { ok: true };
};

T.whats_missing = (ctx) => {
  const { scoreV4 } = require('../../utils/resumeScoreV4');
  const s = scoreV4(ctx.resume);
  return { ok: true, score: s.score, label: s.label, top_fixes: list(s.top).concat(list(s.fixes)).map((f) => f.text).filter((x, i, arr) => x && arr.indexOf(x) === i).slice(0, 3), duplicates: list(s.duplicates).length, pages: s.page && s.page.pages };
};

T.fit_one_page = (ctx) => {
  const { pageEstimateV4, lineQuality } = require('../../utils/resumeScoreV4');
  const p = pageEstimateV4(ctx.resume);
  const weak = [];
  for (const [ref] of Object.entries(ctx.refs)) {
    const at = entryAt(ctx, ref);
    if (!at) continue;
    M.linesOfEntry(at.field, at.entry).forEach((l, i) => weak.push({ ref, bullet: i + 1, q: lineQuality(l), text: l.slice(0, 80) }));
  }
  weak.sort((x, y) => x.q - y.q);
  return { ok: true, pages: p.pages, fill: p.fill, weakest: weak.slice(0, 5).map(({ ref, bullet, text }) => ({ ref, bullet, text })), note: p.pages > 1 ? 'propose cuts; change nothing until the student says yes' : 'it fits on one page' };
};

const CONTACT = { first_name: 'firstName', last_name: 'lastName', title: 'title', email: 'email', phone: 'phone', city: 'city', linkedin: 'linkedin', github: 'github', portfolio: 'portfolio' };
T.update_contact = (ctx, a) => {
  const f = a.fields || {};
  const pi = { ...(ctx.resume.personalInfo || {}) };
  const before = clone(ctx.resume.personalInfo || {});
  const errors = []; let n = 0;
  const said = ctx.turnText.toLowerCase();
  for (const [k, key] of Object.entries(CONTACT)) {
    if (f[k] == null || !str(f[k])) continue;
    const v = str(f[k]).slice(0, 160);
    if (!V.englishText(v) && /[^\x00-\x7F]/.test(v)) { errors.push(`${k}: English letters`); continue; }
    if (k === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { errors.push('email: not an email'); continue; }
    const raw = v.toLowerCase().replace(/[\s-]/g, '');
    if (['email', 'phone', 'linkedin', 'github', 'portfolio'].includes(k) && !said.replace(/[\s-]/g, '').includes(raw.replace(/^https?:\/\//, '').replace(/^www\./, ''))) { errors.push(`${k}: only what the student wrote in this message`); continue; }
    pi[key] = ['first_name', 'last_name', 'city', 'title'].includes(k) ? M.properCase(v) : v;
    n += 1;
  }
  if (!n) return bad(ctx, errors.length ? errors : ['fields: nothing to set']);
  ctx.resume.personalInfo = pi;
  step(ctx, { tool: 'update_contact', path: 'personalInfo', before, after: clone(pi), n });
  return errors.length ? { ok: true, errors } : { ok: true };
};

T.ask_section = (ctx, a) => {
  const opts = list(a.options).filter((o) => FIELD[o]);
  if (opts.length !== 2 || opts[0] === opts[1]) return bad(ctx, ['options: two different sections']);
  const d = a.draft || {};
  // the draft is checked now (as if added to the first option), so a tap can save it straight away
  const probe = fieldsFor(ctx, FIELD[opts[0]], d.fields || {}, { forAdd: true });
  const b = checkBullets(ctx, d.bullets);
  if (probe.errors.length || b.errors.length) return bad(ctx, [...probe.errors, ...b.errors]);
  ctx.pending = { id: `s${ctx.turn}`, kind: 'section', options: opts, question: str(a.question).slice(0, 200) || 'Was this a job or a project?', draft: { fields: d.fields || {}, bullets: b.ok }, originals: ctx.support.originals.slice(0, 40) };
  return { ok: true, note: 'the student sees two buttons; save nothing else for this now' };
};

// "undo" typed in the chat: the last turn's changes put back (the same check as the card's Undo)
T.undo_last = (ctx) => {
  const lt = ctx.lastTurn;
  if (!lt || !list(lt.steps).length) return { ok: false, errors: ['nothing to undo'] };
  const { undoSteps } = require('./undo');
  const r = undoSteps(ctx.resume, lt.steps);
  if (r.conflicts) return bad(ctx, ['the last change was edited since: the student can tap Undo on its card to undo it anyway']);
  ctx.resume = r.resume;
  for (const s of [...lt.steps].reverse()) {
    if (s.entryId) entryStep(ctx, 'undo', s.field, s.entryId, s.after, s.before, { index: s.index });
    else step(ctx, { tool: 'undo', path: s.path, before: clone(s.after), after: clone(s.before) });
  }
  ctx.undid = lt.turn;
  ctx.working = null;
  return { ok: true, undone: lt.steps.length };
};

const RUN = new Set(Object.keys(T));
async function run(ctx, name, args) {
  if (!RUN.has(name)) return bad(ctx, [`unknown tool ${name}`]);
  try { return await T[name](ctx, args && typeof args === 'object' ? args : {}); } catch (e) { return bad(ctx, [`failed: ${(e && e.name) || 'Error'}`]); }
}

// ---------- taps (no AI) ----------
const BUTTON = { experience: 'a job', projects: 'a project', education: 'education', activities: 'an activity', volunteering: 'volunteering', certifications: 'a certificate', awards: 'an award' };
function choose(ctx, pending, value) {
  if (!pending) return { ok: false, errors: ['nothing to answer'] };
  if (pending.kind === 'section') {
    if (!pending.options.includes(value)) return { ok: false, errors: ['pick one of the two'] };
    ctx.support.originals.push(...list(pending.originals));
    return addEntry(ctx, value, pending.draft.fields, pending.draft.bullets, { fromChoice: true });
  }
  if (pending.kind === 'confirm') {
    if (value !== 'yes') return { ok: true, kept: true };
    const refs = pending.refs.map((v) => findRef(ctx, v.field, v.id)).filter(Boolean);
    deleteRefs(ctx, refs);
    if (pending.all) {
      if (str(ctx.resume.professionalSummary && ctx.resume.professionalSummary.summary)) T.remove_field(ctx, { path: 'summary' });
      if (list(ctx.resume.skills).length) T.set_skills(ctx, { remove: ctx.resume.skills.map((s) => s.name) }, { tapped: true });
    }
    return { ok: true, deleted: refs.length };
  }
  return { ok: false, errors: ['unknown'] };
}
const buttonsOf = (pending) => (!pending ? [] : pending.kind === 'section'
  ? pending.options.map((o) => ({ label: BUTTON[o], value: o, action: 'choice', id: pending.id }))
  : [{ label: 'yes, delete', value: 'yes', action: 'choice', id: pending.id, danger: true }, { label: 'no, keep', value: 'no', action: 'choice', id: pending.id }]);

// ---------- the changes card ----------
const NOUN = { workExperience: 'job', projects: 'project', education: 'education', activities: 'activity', volunteering: 'volunteering', certifications: 'certificate', awards: 'award' };
function detailsAdded(field, before, after) {
  if (!after) return 0;
  const b = new Set(M.linesOfEntry(field, before || {}).map(M.norm));
  let n = M.linesOfEntry(field, after).filter((l) => !b.has(M.norm(l))).length;
  const x = before || {};
  for (const k of ['startDate', 'endDate', 'issueDate', 'date', 'url', 'location', 'position', 'role', 'degree', 'fieldOfStudy', 'grade', 'credentialUrl']) if (!str(x[k]) && str(after[k])) n += 1;
  if (after.current && !x.current) n += 1;
  const bt = new Set(list(x.technologies).map(M.norm));
  if (list(after.technologies).some((t) => !bt.has(M.norm(t)))) n += 1;
  return n;
}
function changesOf(ctx) {
  const byEntry = new Map(); const out = [];
  for (const s of ctx.steps) {
    if (s.entryId) {
      const k = `${s.field}:${s.entryId}`;
      if (!byEntry.has(k)) { byEntry.set(k, { field: s.field, entryId: s.entryId, first: s, last: s, tools: [s.tool] }); out.push(byEntry.get(k)); }
      else { const x = byEntry.get(k); x.last = s; x.tools.push(s.tool); }
    } else out.push({ path: s.path, step: s });
  }
  return out.map((x) => {
    if (x.path) {
      const s = x.step;
      if (s.tool === 'undo') return { kind: 'undone', section: s.path.split('.')[0], label: 'undid the last change' };
      if (s.tool === 'set_skills') return { kind: 'skills', section: 'skills', label: s.added && !s.removed ? `added ${s.added} skill${s.added > 1 ? 's' : ''}` : s.removed && !s.added ? `removed ${s.removed} skill${s.removed > 1 ? 's' : ''}` : 'updated your skills', details: (s.added || 0) + (s.removed || 0) };
      if (s.tool === 'write_summary') return { kind: 'summary', section: 'summary', label: s.before ? 'rewrote your summary' : 'wrote your summary' };
      if (s.tool === 'remove_field') return { kind: 'removed', section: 'summary', label: 'removed your summary' };
      if (s.tool === 'update_contact') return { kind: 'contact', section: 'contact', label: 'updated your contact details', details: s.n };
      if (s.tool === 'set_target_role') return { kind: 'target', section: 'target', label: `set your target role: ${s.after}` };
      return { kind: 'updated', label: 'updated your resume' };
    }
    const { field, first, last } = x;
    const before = first.before; const after = last.after;
    const title = titleOf(field, after || before || {});
    const base = { section: SECTION_OF[field], field, entryId: x.entryId, title };
    if (x.tools.every((t) => t === 'undo')) return { ...base, kind: 'undone', label: `undid the change to ${title}` };
    if (!before && after) {
      const from = first.movedFrom;
      return from ? { ...base, kind: 'moved', label: `moved ${title} to ${SECTION_OF[field]}` } : { ...base, kind: 'added', label: `added ${title} (${NOUN[field]})`, details: M.linesOfEntry(field, after).length };
    }
    if (before && !after) {
      if (last.movedTo) return null; // the "moved" line comes from the entry in its new section
      return { ...base, kind: 'deleted', label: `deleted ${title}` };
    }
    if (x.tools.includes('merge_entries')) return { ...base, kind: 'merged', label: `merged ${title} entries into one` };
    if (x.tools.every((t) => t === 'remove_field')) return { ...base, kind: 'removed', label: `removed the ${last.what === 'grade' || ['gpa', 'cgpa', 'percentage'].includes(last.what) ? 'grade' : last.what} from ${title}` };
    if (x.tools.includes('rewrite_entry')) return { ...base, kind: 'rewritten', label: `rewrote ${title}` };
    const n = detailsAdded(field, before, after);
    return { ...base, kind: 'updated', details: n, label: n > 0 ? `updated ${title} (${n} more detail${n > 1 ? 's' : ''})` : `updated ${title}` };
  }).filter(Boolean);
}

// a skill chip the student tapped (it came from suggest_skills, so it needs no "said it" check)
const tapSkill = (ctx, skill) => T.set_skills(ctx, { add: [skill] }, { tapped: true });

module.exports = { makeCtx, run, tapSkill, choose, changesOf, buttonsOf, sigOf, entryAt, FIELD, SECTION_OF, BUTTON, clone, newId };
