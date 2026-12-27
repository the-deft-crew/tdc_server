// routes/adminAppPopups.routes.js — /api/admin/app-popups: the video popups the app shows once (feat/video-popup).
// Admins only (push.send). Every change is in the admin action log ("app_popup.*").
//   GET    /                 the popups, newest start first, with counts (shown, closed, button taps, couldn't play)
//   POST   /                 multipart: video (MP4 / MOV / WebM, at most 60 MB), optional poster (JPG / PNG / WebP,
//                            5 MB), title, startsAt, endsAt (ISO; the portal sends Pakistan time), audience
//                            (comma-separated roles), includeGuests, ctaLabel, ctaRoute → a draft
//   PATCH  /:id              the same fields; a new video or poster replaces the old one
//   POST   /:id/status       { status: draft | test | live | ended }: test = admins only, at any time; live = everyone
//                            in the audience inside the window (only one live popup at a time in the same days)
//   POST   /:id/reset-my-view  this admin sees it again (to test once more); nobody else's view changes
//   DELETE /:id              removed from the list (archived) and its video deleted from storage
const express = require("express");
const multer = require("multer");
const mongoose = require("mongoose");
const auth = require("../middleware/auth.middleware");
const User = require("../models/User");
const popup = require("../services/appPopup");
const media = require("../services/appPopup/media");

const router = require("../middleware/objectIdParams")(express.Router());
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || "")) && String(v).length === 24;
const fail = (res, status, code, message) => res.status(status).json({ success: false, code, message, error: message });

async function requireAdmin(req, res, next) {
  try {
    if (req.isGuest || !isId(req.userId)) return fail(res, 401, "SIGN_IN", "sign in first");
    const u = await User.findById(req.userId).select("role").lean();
    if (!require("../services/adminAccess").isAdminAccount(u)) return fail(res, 403, "FORBIDDEN", "admins only");
    next();
  } catch (err) {
    console.error("[admin-app-popups]", err.message);
    fail(res, 500, "SERVER_ERROR", "something went wrong");
  }
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: media.MAX_VIDEO_MB * 1048576, files: 2, fields: 20 } });
const receive = (req, res, next) => upload.fields([{ name: "video", maxCount: 1 }, { name: "poster", maxCount: 1 }])(req, res, (err) => {
  if (!err) return next();
  if (err.code === "LIMIT_FILE_SIZE") return fail(res, 400, "FILE_TOO_BIG", `the video can be at most ${media.MAX_VIDEO_MB} MB`);
  if (err instanceof multer.MulterError) return fail(res, 400, "UPLOAD_BAD", "send one video and at most one cover image");
  return next(err);
});
const fileOf = (req, name) => req.files?.[name]?.[0] || null;

const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); } catch (e) {
    if (e instanceof popup.PopupError || e instanceof media.MediaError) return fail(res, e.status, e.code, e.message);
    console.error("[admin-app-popups]", e.message);
    return fail(res, 500, "SERVER_ERROR", "something went wrong. try again.");
  }
};
const log = (req, action, targetId, before, after) => require("../services/adminActionLog")
  .record({ admin: req.userId, action: `app_popup.${action}`, targetType: "AppPopup", targetId: String(targetId), before, after })
  .catch((e) => console.warn("[admin-app-popups] log:", e.message));
const summary = (p) => ({ title: p.title, status: p.status, startsAt: p.startsAt, endsAt: p.endsAt, audience: p.audience, includeGuests: p.includeGuests, ctaLabel: p.ctaLabel, ctaRoute: p.ctaRoute });

async function saveMedia(req) {
  const out = {};
  const v = await media.saveVideo(fileOf(req, "video"));
  if (v) Object.assign(out, v);
  const p = await media.savePoster(fileOf(req, "poster"));
  if (p) Object.assign(out, p);
  return out;
}

router.get("/", auth, requireAdmin, handle(async () => ({ items: await popup.list() })));

router.post("/", auth, requireAdmin, receive, handle(async (req) => {
  // a bad field or file is answered before anything is uploaded
  popup.checkNew(req.body);
  if (!fileOf(req, "video")) throw new popup.PopupError(400, "VIDEO_REQUIRED", "add the video (MP4, MOV or WebM)");
  media.checkFiles({ video: fileOf(req, "video"), poster: fileOf(req, "poster") });
  const m = await saveMedia(req);
  const item = await popup.create(req.userId, req.body, m);
  log(req, "create", item.id, null, summary(item));
  return { item };
}));

router.patch("/:id", auth, requireAdmin, receive, handle(async (req) => {
  const before = (await popup.list()).find((p) => p.id === req.params.id);
  if (!before) throw new popup.PopupError(404, "NOT_FOUND", "not found");
  popup.cleanFields(req.body, { partial: true });
  media.checkFiles({ video: fileOf(req, "video"), poster: fileOf(req, "poster") });
  const m = await saveMedia(req);
  const oldVideo = m.videoPublicId ? (await require("../models/AppPopup").findById(req.params.id).select("videoPublicId").lean())?.videoPublicId : null;
  const item = await popup.update(req.userId, req.params.id, req.body, m);
  if (oldVideo && oldVideo !== m.videoPublicId) media.destroy(oldVideo);
  log(req, "update", item.id, summary(before), { ...summary(item), newVideo: !!m.videoPublicId, newPoster: !!fileOf(req, "poster") });
  return { item };
}));

router.post("/:id/status", auth, requireAdmin, handle(async (req) => {
  const { item, before } = await popup.setStatus(req.userId, req.params.id, String(req.body?.status || ""));
  log(req, "status", item.id, { status: before }, { status: item.status });
  return { item };
}));

router.post("/:id/reset-my-view", auth, requireAdmin, handle(async (req) => popup.resetMyView(req.userId, req.params.id)));

router.delete("/:id", auth, requireAdmin, handle(async (req) => {
  const r = await popup.remove(req.userId, req.params.id);
  media.destroy(r.publicId);
  log(req, "remove", req.params.id, null, { removed: true });
  return { removed: true };
}));

// Phase A: the permission each admin route needs (middleware/adminAccess.js)
require("../middleware/adminAccess").applyPermissions(router, {
  "GET /": "push.send",
  "POST /": "push.send",
  "PATCH /:id": "push.send",
  "POST /:id/status": "push.send",
  "POST /:id/reset-my-view": "push.send",
  "DELETE /:id": "push.send",
}, "adminAppPopups.routes.js");

module.exports = router;
