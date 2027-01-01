// models/InstallReminderConversion.js — a student who got the "get the app" reminder e-mail and then put the app on a
// phone (feat/app-install-reach). Written once, by save-token (routes/notification.routes.js), and only for an
// account that was sent an app_install campaign e-mail. _id: the user. Counts only leave the server.
const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  campaign: { type: mongoose.Schema.Types.ObjectId, ref: "EmailCampaign", default: null }, // the last reminder sent
  segment: { type: String, default: "" }, // come_back / get_app
  reminders: { type: Number, default: 0 }, // how many were sent before the install
  remindedAt: { type: Date, default: null },
  installedAt: { type: Date, default: Date.now, index: true },
});

module.exports = mongoose.models.InstallReminderConversion || mongoose.model("InstallReminderConversion", schema);
