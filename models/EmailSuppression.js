// models/EmailSuppression.js — addresses that unsubscribed from tdc's news & offers e-mails (feat/email-campaigns).
// _id: the address, lower case. Written by the unsubscribe link (routes/emailPublic.routes.js: the page's button or
// the mail app's one-click unsubscribe, RFC 8058); removed by "subscribe again" on the same page.
// "news" campaigns skip these addresses; "important" account notices still reach them.
const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  _id: { type: String, required: true, lowercase: true, trim: true },
  source: { type: String, enum: ["link", "one_click", "admin"], default: "link" },
  campaign: { type: mongoose.Schema.Types.ObjectId, ref: "EmailCampaign", default: null },
  at: { type: Date, default: Date.now },
});

module.exports = mongoose.models.EmailSuppression || mongoose.model("EmailSuppression", schema);
