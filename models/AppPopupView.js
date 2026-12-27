// models/AppPopupView.js — one row per account that was shown a video popup (feat/video-popup): it is never shown to
// that account again, on any phone. `action` is the first answer (closed / cta / error). Guests are remembered on their
// phone only (the app), never here. Rows go 1 year after the popup was shown (TTL).
const mongoose = require("mongoose");
const { ObjectId } = mongoose.Schema.Types;

const schema = new mongoose.Schema({
  popup: { type: ObjectId, ref: "AppPopup", required: true },
  user: { type: ObjectId, ref: "User", required: true },
  shownAt: { type: Date, default: () => new Date() },
  action: { type: String, enum: ["", "closed", "cta", "error"], default: "" },
  actionAt: { type: Date, default: null },
  purgeAt: { type: Date, default: () => new Date(Date.now() + 365 * 864e5) },
});
schema.index({ popup: 1, user: 1 }, { unique: true });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.AppPopupView || mongoose.model("AppPopupView", schema);
