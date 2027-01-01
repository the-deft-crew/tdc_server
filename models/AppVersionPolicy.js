// models/AppVersionPolicy.js
// Which app versions may still be used (one document, key "app"), set by an admin (Feature switches → app version).
//   enabled            off: no phone is asked to update (the versions are kept for later)
//   minimum            below it the app shows a full "update required" screen (empty: nobody is blocked)
//   recommended        below it the app shows a banner the student can close (empty: no banner)
//     the two above are the shared values: apps before feat/app-version-v2 (no ?platform) and any platform box left empty
//   android / ios      { minimum, recommended } per store (feat/app-version-v2); empty = the shared value
//   message            the English line (kept under this name for the apps before feat/app-version-v2)
//   messageRomanUr     the short Roman Urdu line under it (feat/app-version-v2); empty = the app's own line
// Read by the app at GET /api/app/version-policy (services/appVersion.js).
const mongoose = require("mongoose");

const v = { type: String, default: "", trim: true, maxlength: 20 };
const platform = new mongoose.Schema({ minimum: v, recommended: v }, { _id: false });

const appVersionPolicySchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: "app" },
    enabled: { type: Boolean, default: true },
    minimum: v,
    recommended: v,
    android: { type: platform, default: () => ({}) },
    ios: { type: platform, default: () => ({}) },
    message: { type: String, default: "", trim: true, maxlength: 200 },
    messageRomanUr: { type: String, default: "", trim: true, maxlength: 200 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

module.exports = mongoose.models.AppVersionPolicy || mongoose.model("AppVersionPolicy", appVersionPolicySchema);
