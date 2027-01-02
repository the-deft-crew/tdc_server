// models/EmailCampaignSend.js — one recipient of an e-mail campaign (feat/email-campaigns).
// Written when the campaign starts (services/email/campaignJob.js prepare), one row per address (unique per campaign:
// the same address twice is one e-mail). status: queued → sent | failed | skipped (reason: unsubscribed after the list
// was made, bad_email). A restart sends only queued rows, so nobody gets the same campaign twice. fix/api-hardening:
// a server claims a row (queued → sending, claimedAt) before sending it, so two servers (a deploy overlap) never send
// the same row; a row left in sending by a crash is never sent again (failed, reason interrupted).
// Kept 180 days. Admins see counts and reasons in the portal, never this list.
const mongoose = require("mongoose");

const id = mongoose.Schema.Types.ObjectId;
const schema = new mongoose.Schema({
  campaign: { type: id, ref: "EmailCampaign", required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  user: { type: id, ref: "User", default: null },
  firstName: { type: String, default: "" },
  university: { type: String, default: "" },
  city: { type: String, default: "" },
  status: { type: String, enum: ["queued", "sending", "sent", "failed", "skipped"], default: "queued" },
  claimedAt: { type: Date, default: null },
  reason: { type: String, default: "" },
  providerId: { type: String, default: "" },
  tries: { type: Number, default: 0 },
  sentAt: { type: Date, default: null },
  // feat/not-on-app: the first open Resend reported (email.opened webhook, matched by providerId; needs open tracking)
  openedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
schema.index({ campaign: 1, email: 1 }, { unique: true });
schema.index({ campaign: 1, status: 1, _id: 1 });
schema.index({ providerId: 1 }, { partialFilterExpression: { providerId: { $type: "string", $gt: "" } } });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 3600 });

module.exports = mongoose.models.EmailCampaignSend || mongoose.model("EmailCampaignSend", schema);
