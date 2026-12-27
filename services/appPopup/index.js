// services/appPopup/index.js — the video popup (feat/video-popup; models/AppPopup.js, models/AppPopupView.js).
//   current(viewer, now)     the popup this person should see now, or null:
//                            viewer = { userId, role, isGuest, isAdmin }. Live: in its window, their role in the
//                            audience (guests: includeGuests), not shown to this account before. Test: admins only, any
//                            time. Kill switch: FLAG_VIDEO_POPUP_V1=off (nobody sees any popup).
//   seen(userId, id, event)  shown | closed | cta | error: shown makes the row (never shown again to this account), the
//                            first closed / cta / error is kept; each counts once per account
//   admin: list, create, update, setStatus, resetMyView, remove (archive), and the stats inside each item
// Never a list of who saw it: counts only.
const mongoose = require("mongoose");
const AppPopup = require("../../models/AppPopup");
const AppPopupView = require("../../models/AppPopupView");
const { isEnabled } = require("../../config/featureFlags");

const MAX_DAYS = 31;
const EVENTS = ["shown", "closed", "cta", "error"];
const ROUTE = /^[A-Za-z][A-Za-z0-9]{1,39}$/;

class PopupError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (code, message) => new PopupError(400, code, message);
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || "")) && String(v).length === 24;

/** what the app gets: never the counts, never who made it */
function forApp(p, { test = false } = {}) {
  return {
    id: String(p._id),
    title: p.title,
    videoUrl: p.playUrl || p.videoUrl,
    posterUrl: p.posterUrl || "",
    ctaLabel: p.ctaLabel || "",
    ctaRoute: p.ctaLabel ? p.ctaRoute || "" : "",
    endsAt: p.endsAt,
    test,
  };
}

/** what the admin page gets */
function forAdmin(p, now = new Date()) {
  const phase = p.status !== "live" ? p.status : now < p.startsAt ? "scheduled" : now >= p.endsAt ? "finished" : "showing";
  return {
    id: String(p._id), title: p.title, status: p.status, phase,
    videoUrl: p.videoUrl, playUrl: p.playUrl, posterUrl: p.posterUrl, durationSec: p.durationSec || 0, sizeBytes: p.sizeBytes || 0,
    startsAt: p.startsAt, endsAt: p.endsAt, audience: p.audience, includeGuests: !!p.includeGuests,
    ctaLabel: p.ctaLabel || "", ctaRoute: p.ctaRoute || "",
    stats: { shown: 0, closed: 0, cta: 0, error: 0, ...(p.stats || {}) },
    createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}

async function current(viewer = {}, now = new Date()) {
  if (!isEnabled("videoPopupV1", null)) return null;
  const signedIn = !viewer.isGuest && isId(viewer.userId);
  const role = String(viewer.role || "");
  const or = [{ status: "live", startsAt: { $lte: now }, endsAt: { $gt: now } }];
  if (signedIn && viewer.isAdmin) or.push({ status: "test" });
  const list = await AppPopup.find({ archivedAt: null, $or: or }).sort({ status: 1, startsAt: -1 }).lean();
  // test popups first for an admin (they are testing), then the live one that started last
  list.sort((a, b) => (a.status === "test" ? 0 : 1) - (b.status === "test" ? 0 : 1) || b.startsAt - a.startsAt);
  for (const p of list) {
    const test = p.status === "test";
    if (!test) {
      if (signedIn ? !(p.audience || []).includes(role) && !viewer.isAdmin : !p.includeGuests) continue;
    }
    if (signedIn && (await AppPopupView.exists({ popup: p._id, user: viewer.userId }))) continue;
    return forApp(p, { test });
  }
  return null;
}

async function seen(userId, id, event) {
  if (!isId(id)) throw new PopupError(404, "NOT_FOUND", "not found");
  if (!EVENTS.includes(event)) throw bad("BAD_EVENT", `event: one of ${EVENTS.join(", ")}`);
  const p = await AppPopup.findOne({ _id: id, archivedAt: null }).select("_id").lean();
  if (!p) throw new PopupError(404, "NOT_FOUND", "not found");
  const now = new Date();
  let made = false;
  try {
    const r = await AppPopupView.updateOne({ popup: p._id, user: userId }, { $setOnInsert: { popup: p._id, user: userId, shownAt: now } }, { upsert: true });
    made = !!(r.upsertedCount || r.upserted);
  } catch (e) { if (e.code !== 11000) throw e; }
  if (made) await AppPopup.updateOne({ _id: p._id }, { $inc: { "stats.shown": 1 } });
  if (event !== "shown") {
    const r = await AppPopupView.updateOne({ popup: p._id, user: userId, action: "" }, { $set: { action: event, actionAt: now } });
    if (r.modifiedCount) await AppPopup.updateOne({ _id: p._id }, { $inc: { [`stats.${event}`]: 1 } });
  }
  return { ok: true };
}

// ---------- admin ----------
function cleanFields(body = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || body.title !== undefined) {
    const t = String(body.title || "").trim();
    if (!t) throw bad("TITLE_REQUIRED", "give the popup a title (only admins see it)");
    if (t.length > 80) throw bad("TITLE_TOO_LONG", "the title can be at most 80 characters");
    out.title = t;
  }
  for (const k of ["startsAt", "endsAt"]) {
    if (partial && body[k] === undefined) continue;
    const d = new Date(body[k]);
    if (!body[k] || Number.isNaN(d.getTime())) throw bad("BAD_DATE", `${k === "startsAt" ? "start" : "end"}: a date and time`);
    out[k] = d;
  }
  if (body.audience !== undefined || !partial) {
    let a = body.audience === undefined ? [...AppPopup.ROLES] : body.audience;
    if (typeof a === "string") a = a.split(",").map((s) => s.trim()).filter(Boolean);
    if (!Array.isArray(a) || a.some((r) => !AppPopup.ROLES.includes(r))) throw bad("BAD_AUDIENCE", `audience: any of ${AppPopup.ROLES.join(", ")}`);
    out.audience = [...new Set(a)];
  }
  if (body.includeGuests !== undefined || !partial) out.includeGuests = body.includeGuests === undefined ? true : body.includeGuests === true || body.includeGuests === "true";
  if (body.ctaLabel !== undefined || !partial) {
    const l = String(body.ctaLabel || "").trim();
    if (l.length > 30) throw bad("CTA_TOO_LONG", "the button label can be at most 30 characters");
    out.ctaLabel = l;
  }
  if (body.ctaRoute !== undefined || !partial) {
    const r = String(body.ctaRoute || "").trim();
    if (r && !ROUTE.test(r)) throw bad("BAD_ROUTE", "the button's screen: a screen name like Deals or Jobs");
    out.ctaRoute = r;
  }
  if (out.ctaLabel && !out.ctaRoute && !partial) throw bad("CTA_ROUTE_REQUIRED", "pick the screen the button opens, or leave the label empty");
  return out;
}

function checkWindow(startsAt, endsAt) {
  if (!(endsAt > startsAt)) throw bad("BAD_WINDOW", "the end must be after the start");
  if (endsAt - startsAt > MAX_DAYS * 864e5) throw bad("WINDOW_TOO_LONG", `a popup can show for at most ${MAX_DAYS} days`);
}

async function noOverlap(p, exceptId) {
  const other = await AppPopup.findOne({ _id: { $ne: exceptId }, archivedAt: null, status: "live", startsAt: { $lt: p.endsAt }, endsAt: { $gt: p.startsAt } }).select("title").lean();
  if (other) throw new PopupError(409, "OVERLAP", `"${other.title}" is live in the same days. end it first, or change the dates.`);
}

/** every field of a new popup, before its video is uploaded */
function checkNew(body) {
  const f = cleanFields(body);
  checkWindow(f.startsAt, f.endsAt);
  return f;
}

async function list(now = new Date()) {
  const rows = await AppPopup.find({ archivedAt: null }).sort({ startsAt: -1 }).limit(100).lean();
  return rows.map((p) => forAdmin(p, now));
}

async function create(adminId, body, media) {
  const f = cleanFields(body);
  checkWindow(f.startsAt, f.endsAt);
  if (!media?.videoPublicId) throw bad("VIDEO_REQUIRED", "add the video (MP4, MOV or WebM)");
  const p = await AppPopup.create({ ...f, ...media, status: "draft", createdBy: adminId, updatedBy: adminId });
  return forAdmin(p.toObject());
}

async function update(adminId, id, body, media) {
  const p = isId(id) ? await AppPopup.findOne({ _id: id, archivedAt: null }) : null;
  if (!p) throw new PopupError(404, "NOT_FOUND", "not found");
  const f = cleanFields(body, { partial: true });
  Object.assign(p, f, media || {});
  if (p.ctaLabel && !p.ctaRoute) throw bad("CTA_ROUTE_REQUIRED", "pick the screen the button opens, or leave the label empty");
  checkWindow(p.startsAt, p.endsAt);
  if (p.status === "live") await noOverlap(p, p._id);
  p.updatedBy = adminId;
  await p.save();
  return forAdmin(p.toObject());
}

async function setStatus(adminId, id, status) {
  if (!AppPopup.STATUSES.includes(status)) throw bad("BAD_STATUS", `status: one of ${AppPopup.STATUSES.join(", ")}`);
  const p = isId(id) ? await AppPopup.findOne({ _id: id, archivedAt: null }) : null;
  if (!p) throw new PopupError(404, "NOT_FOUND", "not found");
  if (status === "live") await noOverlap(p, p._id);
  const before = p.status;
  p.status = status;
  p.updatedBy = adminId;
  await p.save();
  return { item: forAdmin(p.toObject()), before };
}

/** an admin tests again: their own "seen" row goes (nobody else's) */
async function resetMyView(adminId, id) {
  if (!isId(id)) throw new PopupError(404, "NOT_FOUND", "not found");
  const r = await AppPopupView.deleteOne({ popup: id, user: adminId });
  return { reset: r.deletedCount > 0 };
}

async function remove(adminId, id) {
  const p = isId(id) ? await AppPopup.findOne({ _id: id, archivedAt: null }) : null;
  if (!p) throw new PopupError(404, "NOT_FOUND", "not found");
  p.archivedAt = new Date();
  p.status = "ended";
  p.updatedBy = adminId;
  await p.save();
  return { removed: true, publicId: p.videoPublicId };
}

module.exports = { checkNew, checkWindow, current, seen, list, create, update, setStatus, resetMyView, remove, forApp, forAdmin, cleanFields, PopupError, EVENTS, MAX_DAYS };
