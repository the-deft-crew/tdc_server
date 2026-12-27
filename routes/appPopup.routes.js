// routes/appPopup.routes.js — /api/app-popup: the video popup the app shows once (feat/video-popup;
// services/appPopup). Signed in or a guest.
//   GET  /current          { popup } | { popup: null } (no-store): the popup this person should see now
//   POST /:id/seen         { event: shown | closed | cta | error } (signed in): never shown to this account again
// Guests: the phone remembers that the popup was shown (the app); nothing is stored or counted for them here.
const express = require("express");
const mongoose = require("mongoose");
const { rateLimit } = require("express-rate-limit");
const auth = require("../middleware/auth.middleware");
const User = require("../models/User");
const popup = require("../services/appPopup");

const router = require("../middleware/objectIdParams")(express.Router());
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || "")) && String(v).length === 24;
const fail = (res, status, code, message) => res.status(status).json({ success: false, code, message, error: message });
const handle = (fn) => async (req, res) => {
  try { res.set("Cache-Control", "no-store"); res.json({ success: true, data: await fn(req) }); } catch (e) {
    if (e instanceof popup.PopupError) return fail(res, e.status, e.code, e.message);
    console.error("[app-popup]", e.message);
    return fail(res, 500, "SERVER_ERROR", "something went wrong. try again.");
  }
};
const signedIn = (req) => !req.isGuest && isId(req.userId);
const writes = rateLimit({ windowMs: 60e3, limit: 30, standardHeaders: "draft-7", legacyHeaders: false, validate: false });

router.get("/current", auth, handle(async (req) => {
  if (!signedIn(req)) return { popup: await popup.current({ isGuest: true }) };
  const u = await User.findById(req.userId).select("role").lean();
  const isAdmin = require("../services/adminAccess").isAdminAccount(u);
  return { popup: await popup.current({ userId: String(req.userId), role: u?.role || req.userRole || "", isAdmin }) };
}));

router.post("/:id/seen", auth, writes, (req, res, next) => (signedIn(req) ? next() : fail(res, 401, "SIGN_IN", "sign in first")),
  handle(async (req) => popup.seen(req.userId, req.params.id, String(req.body?.event || ""))));

module.exports = router;
