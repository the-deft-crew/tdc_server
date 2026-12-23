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

const router = require("../middleware/objectIdParams")(express.Router());
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// the page (feat/email-campaigns-redesign: markup and CSS only): the tdc wordmark, a centred card on cream, black
// buttons, yellow accents; an icon per state (ask / ok / bad); readable on a phone. Colours: the portal's tokens.
const CSS = `*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;background:#FAF8F3;color:#111111;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;padding:32px 20px}
.wrap{width:100%;max-width:440px;text-align:center}
.logo{font-size:32px;font-weight:800;letter-spacing:-.5px;margin:0 0 24px}.dot{color:#F9C349}
.card{background:#FFFFFF;border:1px solid #ECE7DB;border-radius:20px;padding:32px 24px 28px;box-shadow:0 10px 28px rgba(17,17,17,.06)}
.icon{width:60px;height:60px;border-radius:50%;margin:0 auto 18px;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:800;line-height:1}
.icon.ask{background:#FFF1CC}.icon.ok{background:#F9C349;color:#111111}.icon.bad{background:#FDECEA;color:#B42318}
h1{font-size:24px;line-height:1.25;margin:0 0 10px}
p{font-size:16px;line-height:1.55;margin:0 0 22px;color:#3B3833}.card>p:last-child{margin-bottom:0}
.addr{font-weight:700;color:#111111;overflow-wrap:anywhere}
form{margin:0}
.btn{display:block;width:100%;font:inherit;font-size:16px;font-weight:700;min-height:50px;padding:12px 20px;border:0;border-radius:25px;background:#111111;color:#FAF8F3;cursor:pointer}
.btn:hover{background:#000000}
.link{font:inherit;font-size:15px;padding:10px;border:0;background:none;color:#6B675E;text-decoration:underline;cursor:pointer}
.btn:focus-visible,.link:focus-visible{outline:3px solid #F9C349;outline-offset:3px}
.foot{font-size:13px;line-height:1.5;color:#6B675E;margin:22px 0 0}`;
const ICON = { ask: "&#9993;", ok: "&#10003;", bad: "!" };
const page = (title, body, state = "ask") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head>
<body><main class="wrap"><div class="logo" aria-label="tdc">tdc<span class="dot">.</span></div>
<div class="card"><div class="icon ${state}" aria-hidden="true">${ICON[state] || ""}</div><h1>${esc(title)}<span class="dot">.</span></h1>${body}</div>
<p class="foot">tdc · The Deft Crew, Karachi, Pakistan</p></main></body></html>`;
const addr = (email) => `<span class="addr">${esc(masked(email))}</span>`;
// hide most of the address on the page (whoever has the link already knows it; a forwarded e-mail shows less)
const masked = (e) => { const [u, d] = String(e).split("@"); return `${u.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, u.length - 2)))}@${d}`; };
const limit = require("../middleware/publicLimit")("email-unsubscribe", "RATE_LIMIT_EMAIL_UNSUBSCRIBE_MAX", 30);
const badLink = (res) => res.status(400).type("html").send(page("this link isn't valid", "<p>Open the unsubscribe link from the e-mail again, or reply to the e-mail and we'll take you off the list.</p>", "bad"));
const oops = (res, e) => { console.error(`[email unsubscribe] failed (${e?.name})`); res.status(500).type("html").send(page("something went wrong", "<p>Try again in a minute.</p>", "bad")); };

router.get("/unsubscribe/:token", limit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const email = unsub.read(req.params.token);
    if (!email) return badLink(res);
    if (await unsub.isSuppressed(email)) {
      return res.type("html").send(page("you're unsubscribed", `<p>${addr(email)} doesn't get tdc news and offers. Important notices about your account still reach you.</p>
<form method="post" action="${esc(req.params.token)}/resubscribe"><button type="submit" class="link">changed your mind? resubscribe</button></form>`, "ok"));
    }
    res.type("html").send(page("unsubscribe?", `<p>Stop tdc news and offers e-mails to ${addr(email)}? Important notices about your account (sign-in codes, security, your orders and tickets) still reach you.</p>
<form method="post"><button type="submit" class="btn">unsubscribe</button></form>`));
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
    res.type("html").send(page("you're unsubscribed", `<p>tdc news and offers won't be sent to ${addr(email)} any more. Important notices about your account still reach you.</p>
<form method="post" action="${esc(req.params.token)}/resubscribe"><button type="submit" class="link">changed your mind? resubscribe</button></form>`, "ok"));
  } catch (e) { oops(res, e); }
});

router.post("/unsubscribe/:token/resubscribe", limit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const email = unsub.read(req.params.token);
    if (!email) return badLink(res);
    await unsub.resubscribe(email);
    res.type("html").send(page("you're subscribed", `<p>${addr(email)} gets tdc news and offers again. You can unsubscribe from any of them.</p>`, "ok"));
  } catch (e) { oops(res, e); }
});

module.exports = router;
