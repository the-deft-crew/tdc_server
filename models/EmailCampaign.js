// models/EmailCampaign.js — one admin e-mail campaign (feat/email-campaigns; routes/adminEmail.routes.js).
// Status: draft → (send) sending now, or scheduled for scheduleAt (stored UTC, shown in Karachi time)
//         → preparing (the job writes the recipient list) → sending ⇄ paused → sent; cancelled before it is sent;
//         failed when the job gives up. No approval step (owner, 21 Dec 2026). An edit is allowed while draft / scheduled.
// kind: "news" (news & offers: an unsubscribe link, unsubscribed addresses are skipped) or "important" (account /
//       policy / partner notices: always delivered, with a link to manage e-mails).
// audience.mode:
//   filters  the push audience filters (services/push/audience.js) + userTypes incl. employers / organizers and
//            includeGroupIds (only these voucher groups): services/email/audience.js
//   people   picked accounts (any role: students, brands, employers…), up to 2,000
//   emails   pasted addresses (accounts or not), up to 2,000
//   install  feat/app-install-reach: students with a verified address and no app on the phone, in one segment
//            (come_back: had the app once; get_app: never had it); purpose "app_install" (services/email/install.js)
// The recipients are written once, when sending starts (models/EmailCampaignSend.js), so the counts never change
// half way and a restart never e-mails anyone twice. waitUntil: the day's campaign allowance is used up (next UTC day).
const mongoose = require("mongoose");

const STATUSES = ["draft", "scheduled", "preparing", "sending", "paused", "sent", "cancelled", "failed"];
const KINDS = ["news", "important"];
const MODES = ["filters", "people", "emails", "install"];
const PURPOSES = ["", "app_install"];
const id = mongoose.Schema.Types.ObjectId;

const schema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    kind: { type: String, enum: KINDS, default: "news" },
    audience: {
      mode: { type: String, enum: MODES, default: "filters" },
      filters: { type: mongoose.Schema.Types.Mixed, default: {} },
      userIds: { type: [id], default: [] },
      emails: { type: [String], default: [] },
      segment: { type: String, default: "" }, // install mode: come_back / get_app
    },
    purpose: { type: String, enum: PURPOSES, default: "", index: true },
    // the message (services/email/template.js): placed into the tdc e-mail; no raw HTML
    subject: { type: String, default: "", maxlength: 120 },
    preheader: { type: String, default: "", maxlength: 140 },
    heading: { type: String, default: "", maxlength: 120 },
    body: { type: String, default: "", maxlength: 6000 },
    button: { label: { type: String, default: "", maxlength: 40 }, url: { type: String, default: "", maxlength: 500 } },
    imageUrl: { type: String, default: "", maxlength: 500 },
    replyTo: { type: String, default: "", maxlength: 200 },
    // fix/email-campaign-safety: an "important" notice needs a reason (at least 15 characters; also in AdminActionLog
    // when it is sent); pasted addresses without a tdc account get "news" only when consent.confirmed
    notice: { reason: { type: String, default: "", maxlength: 500 }, by: { type: id, ref: "User", default: null }, at: { type: Date, default: null } },
    consent: { confirmed: { type: Boolean, default: false }, by: { type: id, ref: "User", default: null }, at: { type: Date, default: null } },

    status: { type: String, enum: STATUSES, default: "draft", index: true },
    scheduleAt: { type: Date, default: null },
    createdBy: { type: id, ref: "User", required: true },
    updatedBy: { type: id, ref: "User", default: null },
    startedAt: { type: Date, default: null },
    preparedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    pausedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: id, ref: "User", default: null },
    waitUntil: { type: Date, default: null },
    waitReason: { type: String, default: "" }, // campaign_limit | shared_reserve | provider_quota | provider_error
    lockedUntil: { type: Date, default: null },
    prepareCursor: { type: id, default: null }, // filters mode: the last user written to the list
    lastError: { type: String, default: "" },
    counts: {
      recipients: { type: Number, default: 0 }, // written to the list
      sent: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      skipped: { type: mongoose.Schema.Types.Mixed, default: {} }, // reason → count (unsubscribed, no_email, bad_email…)
    },
  },
  { timestamps: true }
);
schema.index({ status: 1, scheduleAt: 1 });
schema.index({ createdAt: -1 });

schema.statics.STATUSES = STATUSES;
schema.statics.KINDS = KINDS;
schema.statics.MODES = MODES;
schema.statics.PURPOSES = PURPOSES;

module.exports = mongoose.models.EmailCampaign || mongoose.model("EmailCampaign", schema);
