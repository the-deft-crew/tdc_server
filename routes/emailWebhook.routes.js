// routes/emailWebhook.routes.js — Resend's delivery webhook (feat/app-install-reach), at /api/email/webhook.
//   POST /resend   email.bounced (a permanent bounce) and email.complained (marked as spam) → the address goes on
//                  the suppression list (models/EmailSuppression.js, source "bounce" / "complaint"); every campaign
//                  kind skips it from then on. feat/not-on-app: email.opened → the campaign send row with that
//                  Resend id (data.email_id = EmailCampaignSend.providerId) gets openedAt (the first open only; needs
//                  open tracking on in Resend). Other event types: 200, nothing done.
// Signed the Svix way (Resend's webhooks): headers svix-id, svix-timestamp, svix-signature ("v1,<base64>" entries);
// the signed text is `${id}.${timestamp}.${raw body}`, HMAC-SHA256 with the secret RESEND_WEBHOOK_SECRET
// ("whsec_<base64>", from Resend → Webhooks). Timestamps more than 5 minutes off are refused.
// Without RESEND_WEBHOOK_SECRET nothing is processed (503). Never logs an address or the secret.
const express = require("express");
const crypto = require("node:crypto");

const router = require("../middleware/objectIdParams")(express.Router());
const TOLERANCE_S = 5 * 60;
const limit = require("../middleware/publicLimit")("email-webhook", "RATE_LIMIT_EMAIL_WEBHOOK_MAX", 300);

function secretKey() {
  const s = String(process.env.RESEND_WEBHOOK_SECRET || "").trim();
  if (!s) return null;
  const b64 = s.startsWith("whsec_") ? s.slice(6) : s;
  const key = Buffer.from(b64, "base64");
  return key.length ? key : null;
}

/** → true when one of the v1 signatures matches (length-safe, constant time) */
function verify({ id, timestamp, signature, raw, key, now = Date.now() }) {
  if (!id || !timestamp || !signature || !raw || !key) return false;
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(Math.floor(now / 1000) - ts) > TOLERANCE_S) return false;
  const expected = crypto.createHmac("sha256", key).update(`${id}.${ts}.`).update(raw).digest();
  for (const part of String(signature).split(" ")) {
    const [v, sig] = part.split(",");
    if (v !== "v1" || !sig) continue;
    const got = Buffer.from(sig, "base64");
    if (got.length === expected.length && crypto.timingSafeEqual(got, expected)) return true;
  }
  return false;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const addresses = (data) => (Array.isArray(data?.to) ? data.to : [data?.to]).map((e) => String(e ?? "").trim().toLowerCase().replace(/^.*<|>$/g, "")).filter((e) => EMAIL_RE.test(e) && e.length <= 254);

router.post("/resend", limit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const key = secretKey();
    if (!key) return res.status(503).json({ ok: false, message: "the e-mail webhook isn't set up (RESEND_WEBHOOK_SECRET)" });
    const raw = req.rawBody;
    const ok = verify({ id: req.get("svix-id"), timestamp: req.get("svix-timestamp"), signature: req.get("svix-signature"), raw: Buffer.isBuffer(raw) ? raw : null, key });
    if (!ok) return res.status(401).json({ ok: false, message: "bad signature" });
    const type = String(req.body?.type || "");
    const data = req.body?.data || {};
    // a temporary bounce (mailbox full, try later) isn't a dead address
    const bounceType = String(data?.bounce?.type || "").toLowerCase();
    const source = type === "email.bounced" && !["transient", "temporary", "undetermined"].includes(bounceType) ? "bounce" : type === "email.complained" ? "complaint" : null;
    if (type === "email.opened") {
      const pid = String(data?.email_id || "").trim().slice(0, 100);
      if (!pid) return res.json({ ok: true, ignored: true });
      const r = await require("../models/EmailCampaignSend").updateOne({ providerId: pid, openedAt: null }, { $set: { openedAt: new Date() } });
      return res.json({ ok: true, opened: r?.modifiedCount || 0 });
    }
    if (!source) return res.json({ ok: true, ignored: true });
    const list = addresses(data);
    const Suppression = require("../models/EmailSuppression");
    for (const email of list) {
      await Suppression.updateOne({ _id: email }, { $set: { source, at: new Date() }, $setOnInsert: { campaign: null } }, { upsert: true });
    }
    await require("../services/domainEvents").recordSafe(`email.${source}`, String(req.get("svix-id")).slice(0, 100), { actor: null, subject: { kind: "EmailSuppression", id: null }, data: { count: list.length } });
    res.json({ ok: true, suppressed: list.length });
  } catch (e) {
    console.error("[email-webhook] failed:", e?.name || "Error");
    res.status(500).json({ ok: false });
  }
});

module.exports = router;
module.exports._test = { verify, secretKey, addresses };
