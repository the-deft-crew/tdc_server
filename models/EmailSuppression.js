// models/EmailSuppression.js — addresses that unsubscribed from tdc's news & offers e-mails (feat/email-campaigns).
// _id: the address, lower case. Written by the unsubscribe link (routes/emailPublic.routes.js: the page's button or
// the mail app's one-click unsubscribe, RFC 8058); removed by "subscribe again" on the same page.
// "news" campaigns skip these addresses; "important" account notices still reach them.
// feat/app-install-reach: "bounce" / "complaint" come from Resend's webhook (routes/emailWebhook.routes.js): the
// address doesn't exist or the person marked a tdc e-mail as spam. Every campaign kind skips those, and
// "subscribe again" doesn't remove them.
const mongoose = require("mongoose");

const HARD = ["bounce", "complaint"];

const schema = new mongoose.Schema({
  _id: { type: String, required: true, lowercase: true, trim: true },
  source: { type: String, enum: ["link", "one_click", "admin", "bounce", "complaint"], default: "link" },
  campaign: { type: mongoose.Schema.Types.ObjectId, ref: "EmailCampaign", default: null },
  at: { type: Date, default: Date.now },
});

schema.statics.HARD = HARD;

module.exports = mongoose.models.EmailSuppression || mongoose.model("EmailSuppression", schema);
