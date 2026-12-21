// routes/emailPublic.routes.js — the unsubscribe link in tdc campaign e-mails (feat/email-campaigns), at /api/email.
//   GET  /unsubscribe/:token          a small page: which address, and a button. Opening it changes nothing (mail
//                                     scanners open links on their own). Already unsubscribed: "subscribe again".
//   POST /unsubscribe/:token          unsubscribes. A form post from the page, or the mail app's one-click
//                                     unsubscribe (RFC 8058: body "List-Unsubscribe=One-Click"): 200 either way
//   POST /unsubscribe/:token/resubscribe   news and offers again
// No sign-in: the signed link is the permission (services/email/unsubscribe.js). Rate limited per visitor address.
// Never logs the address.
const express = require("express");
const unsub = require("../services/email/unsubscribe");

const router = express.Router();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title></head>
<body style="margin:0;background:#FAF8F3;font-family:Arial,Helvetica,sans-serif;color:#111111"><div style="max-width:480px;margin:48px auto;padding:0 20px">
<div style="font-size:24px;font-weight:700;margin-bottom:24px">tdc<span style="color:#F9C349">.</span></div>
<div style="background:#fff;border:1px solid #ECE7DB;border-radius:16px;padding:24px"><h1 style="font-size:22px;margin:0 0 12px">${esc(title)}<span style="color:#F9C349">.</span></h1>${body}</div></div></body></html>`;
const BTN = "font-size:16px;font-weight:700;padding:12px 20px;border:0;border-radius:12px;background:#111111;color:#FAF8F3;cursor:pointer";
const LINK_BTN = "font-size:14px;padding:0;border:0;background:none;color:#6B6B6B;text-decoration:underline;cursor:pointer";
// hide most of the address on the page (whoever has the link already knows it; a forwarded e-mail shows less)
const masked = (e) => { const [u, d] = String(e).split("@"); return `${u.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, u.length - 2)))}@${d}`; };
const limit = require("../middleware/publicLimit")("email-unsubscribe", "RATE_LIMIT_EMAIL_UNSUBSCRIBE_MAX", 30);
const badLink = (res) => res.status(400).type("html").send(page("this link isn't valid", "<p>Open the unsubscribe link from the e-mail again, or reply to the e-mail and we'll take you off the list.</p>"));
const oops = (res, e) => { console.error(`[email unsubscribe] failed (${e?.name})`); res.status(500).type("html").send(page("something went wrong", "<p>Try again in a minute.</p>")); };

router.get("/unsubscribe/:token", limit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const email = unsub.read(req.params.token);
    if (!email) return badLink(res);
    if (await unsub.isSuppressed(email)) {
      return res.type("html").send(page("you're unsubscribed", `<p>${esc(masked(email))} doesn't get tdc news and offers. Important notices about your account still reach you.</p>
<form method="post" action="${esc(req.params.token)}/resubscribe"><button type="submit" style="${LINK_BTN}">subscribe again</button></form>`));
    }
    res.type("html").send(page("unsubscribe?", `<p>Stop tdc news and offers e-mails to ${esc(masked(email))}? Important notices about your account (sign-in codes, security, your orders and tickets) still reach you.</p>
<form method="post"><button type="submit" style="${BTN}">unsubscribe</button></form>`));
  } catch (e) { oops(res, e); }
});

router.post("/unsubscribe/:token", limit, express.urlencoded({ extended: false, limit: "2kb" }), async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const email = unsub.read(req.params.token);
    if (!email) return badLink(res);
    const oneClick = String(req.body?.["List-Unsubscribe"] || "") === "One-Click";
    await unsub.suppress(email, { source: oneClick ? "one_click" : "link" });
    await require("../services/domainEvents").recordSafe("email.unsubscribed", require("node:crypto").randomUUID(), { actor: null, subject: { kind: "EmailSuppression", id: null }, data: { source: oneClick ? "one_click" : "link" } });
    res.type("html").send(page("you're unsubscribed", `<p>tdc news and offers won't be sent to ${esc(masked(email))} any more. Important notices about your account still reach you.</p>
<form method="post" action="${esc(req.params.token)}/resubscribe"><button type="submit" style="${LINK_BTN}">that was a mistake: subscribe again</button></form>`));
  } catch (e) { oops(res, e); }
});

router.post("/unsubscribe/:token/resubscribe", limit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const email = unsub.read(req.params.token);
    if (!email) return badLink(res);
    await unsub.resubscribe(email);
    res.type("html").send(page("you're subscribed", `<p>${esc(masked(email))} gets tdc news and offers again. You can unsubscribe from any of them.</p>`));
  } catch (e) { oops(res, e); }
});

module.exports = router;
