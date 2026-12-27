// models/AppPopup.js — a video popup shown once to every user when they open the app (feat/video-popup), e.g. the New
// Year video. An admin uploads the video in the portal (routes/adminAppPopups.routes.js), sets the window (Pakistan
// time in the portal, stored as UTC here) and who sees it; the app asks GET /api/app-popup/current when it opens.
//   status  draft  saved, nobody sees it
//           test   admins only, at any time (the window is not checked), once each (an admin can reset their own view)
//           live   every user in `audience` (and guests with includeGuests) between startsAt and endsAt, once each
//           ended  switched off by an admin (or the window passed: the list shows it as finished)
// Counts only (no list of who saw it): shown / closed / cta / error, each once per account (AppPopupView). Guests are
// remembered on their phone and not counted.
const mongoose = require("mongoose");
const { ObjectId } = mongoose.Schema.Types;

const ROLES = ["student", "brand", "employee", "traveler"];
const STATUSES = ["draft", "test", "live", "ended"];
const schema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 80 },
  // the video as uploaded (Cloudinary), and the copy the app plays (720 px wide at most, H.264, quality auto)
  videoPublicId: { type: String, required: true },
  videoUrl: { type: String, required: true },
  playUrl: { type: String, required: true },
  posterUrl: { type: String, default: "" }, // the admin's cover image, else a frame of the video
  durationSec: { type: Number, default: 0 },
  sizeBytes: { type: Number, default: 0 },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },
  audience: { type: [{ type: String, enum: ROLES }], default: () => [...ROLES] },
  includeGuests: { type: Boolean, default: true },
  // an optional button under the video: its label and the app screen it opens (the app ignores a screen it doesn't have)
  ctaLabel: { type: String, default: "", trim: true, maxlength: 30 },
  ctaRoute: { type: String, default: "", trim: true, maxlength: 40 },
  status: { type: String, enum: STATUSES, default: "draft" },
  stats: {
    shown: { type: Number, default: 0 },
    closed: { type: Number, default: 0 },
    cta: { type: Number, default: 0 },
    error: { type: Number, default: 0 },
  },
  createdBy: { type: ObjectId, ref: "User", default: null },
  updatedBy: { type: ObjectId, ref: "User", default: null },
  archivedAt: { type: Date, default: null },
}, { timestamps: true, minimize: false });
schema.index({ status: 1, startsAt: 1, endsAt: 1 });
schema.statics.ROLES = ROLES;
schema.statics.STATUSES = STATUSES;
module.exports = mongoose.models.AppPopup || mongoose.model("AppPopup", schema);
