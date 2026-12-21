// services/email/template.js — the tdc e-mail an admin campaign is sent in (feat/email-campaigns). No raw HTML: every
// field is escaped and placed into one fixed layout, so nothing an admin types can break the e-mail or add a script.
//   checkContent(c, { forSend })   the fields, checked (a TypeError, status 400, with a plain message)
//   render(c, person, { unsubscribeUrl, manageUrl })  → { subject, html, text, preheader }
//   preview(c)                     rendered for a sample person, with sample links
// The message (body) understands three things, nothing else:
//   a blank line          a new paragraph (a single line break stays a line break)
//   **words**             bold
//   [text](https://…)     a link (https only; anything else stays plain text)
// Placeholders, in every text field: {first_name} {university} {city}, with a fallback as {first_name|friend}
// (services/push/campaigns.js render: the same rules as push campaigns).
// kind "news": the footer has "unsubscribe"; "important": "why you got this" and "manage e-mails" (never skipped).
const { render: fill } = require("../push/campaigns");

// fix/email-campaign-safety: who sends it, where, and how to reach tdc (owner's wording)
const FOOTER = "tdc · The Deft Crew, Karachi, Pakistan · hello@gettdc.pk";
const LIMITS = { subject: 120, preheader: 140, heading: 120, body: 6000, buttonLabel: 40, url: 500 };
const TOKEN = /\{([a-z_]+)(?:\|([^{}]{0,30}))?\}/g;
const PLACEHOLDERS = ["first_name", "university", "city"];
const bad = (m) => Object.assign(new TypeError(m), { status: 400 });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HTTPS = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d{2,5})?(?:[/?#][^\s<>"']*)?$/i;
const isHttps = (u) => HTTPS.test(String(u || "").trim());

function checkPlaceholders(name, s) {
  for (const m of s.matchAll(TOKEN)) if (!PLACEHOLDERS.includes(m[1])) throw bad(`${name}: unknown placeholder {${m[1]}}. Use {first_name}, {university} or {city}.`);
  if (/[{}]/.test(s.replace(TOKEN, ""))) throw bad(`${name}: a placeholder is written {first_name}, with a fallback as {first_name|friend}.`);
}

/** the content fields, trimmed and checked. forSend: subject, heading and message are needed (a draft may be empty) */
function checkContent(raw = {}, { forSend = false } = {}) {
  const s = (v) => String(v ?? "").trim();
  const out = {
    subject: s(raw.subject).replace(/\s+/g, " "),
    preheader: s(raw.preheader).replace(/\s+/g, " "),
    heading: s(raw.heading).replace(/\s+/g, " "),
    body: s(raw.body).replace(/\r\n?/g, "\n"),
    button: { label: s(raw.button?.label).replace(/\s+/g, " "), url: s(raw.button?.url) },
    imageUrl: s(raw.imageUrl),
  };
  const len = [["subject", out.subject, LIMITS.subject], ["preview line", out.preheader, LIMITS.preheader], ["heading", out.heading, LIMITS.heading],
    ["message", out.body, LIMITS.body], ["button text", out.button.label, LIMITS.buttonLabel], ["button link", out.button.url, LIMITS.url], ["image link", out.imageUrl, LIMITS.url]];
  for (const [name, v, max] of len) if (v.length > max) throw bad(`The ${name} is ${v.length} characters; at most ${max}.`);
  for (const [name, v] of [["subject", out.subject], ["preview line", out.preheader], ["heading", out.heading], ["message", out.body], ["button text", out.button.label]]) checkPlaceholders(name, v);
  if (out.button.url && !isHttps(out.button.url)) throw bad("The button link must be a full https:// address.");
  if (out.button.url && !out.button.label) throw bad("Give the button a text, or remove its link.");
  if (out.button.label && !out.button.url) throw bad("Give the button a link (https://…), or remove its text.");
  if (out.imageUrl && !isHttps(out.imageUrl)) throw bad("The image link must be a full https:// address.");
  if (forSend) {
    if (!out.subject) throw bad("Give the e-mail a subject.");
    if (!out.heading) throw bad("Give the e-mail a heading.");
    if (!out.body) throw bad("Write the message.");
  }
  return out;
}

// **bold** and [text](https://…) inside one escaped line
function inline(line) {
  let s = esc(line);
  // links: the text and the address were escaped with the line; an address that isn't https stays as typed
  s = s.replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g, (all, text, href) => {
    const raw = href.replace(/&amp;/g, "&");
    return isHttps(raw) ? `<a href="${esc(raw)}" style="color:#111111;text-decoration:underline;font-weight:700">${text}</a>` : all;
  });
  s = s.replace(/\*\*([^*\n]{1,300})\*\*/g, "<strong>$1</strong>");
  return s;
}
const paragraphs = (body) => body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
const P = "margin:0 0 16px;font-size:16px;line-height:24px;color:#111111";

function bodyHtml(body) {
  return paragraphs(body).map((p) => `<p style="${P}">${p.split("\n").map(inline).join("<br>")}</p>`).join("\n");
}
function bodyText(body) {
  return paragraphs(body).map((p) => p
    .replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g, (all, text, href) => (isHttps(href) ? `${text} (${href})` : all))
    .replace(/\*\*([^*\n]{1,300})\*\*/g, "$1")).join("\n\n");
}

/** person: { name, universityName, city } (the account; empty for a pasted address) */
function render(c, person = {}, { unsubscribeUrl = "", manageUrl = "" } = {}) {
  const f = (v) => fill(v, person);
  const subject = f(c.subject).slice(0, 200);
  const preheader = f(c.preheader);
  const heading = f(c.heading);
  const body = f(c.body);
  const button = c.button?.label && c.button?.url ? { label: f(c.button.label), url: c.button.url } : null;
  const news = c.kind !== "important";
  const why = news
    ? "You get this because you have a tdc account or signed up for tdc news."
    : "This is an important notice about your tdc account, so it reaches you even if you unsubscribed from news and offers.";
  const footLink = news
    ? (unsubscribeUrl ? `<a href="${esc(unsubscribeUrl)}" style="color:#6B6B6B;text-decoration:underline">unsubscribe</a>` : "")
    : (manageUrl ? `<a href="${esc(manageUrl)}" style="color:#6B6B6B;text-decoration:underline">manage e-mails</a>` : "");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#FAF8F3;font-family:Arial,Helvetica,sans-serif;color:#111111">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#FAF8F3">${esc(preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#FAF8F3"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 4px 16px;font-size:24px;font-weight:700;color:#111111">tdc<span style="color:#F9C349">.</span></td></tr>
<tr><td style="background:#FFFFFF;border:1px solid #ECE7DB;border-radius:16px;padding:28px 24px">
${c.imageUrl ? `<img src="${esc(c.imageUrl)}" alt="" width="510" style="display:block;width:100%;max-width:510px;height:auto;border:0;border-radius:12px;margin:0 0 20px">\n` : ""}<h1 style="margin:0 0 16px;font-size:24px;line-height:30px;font-weight:700;color:#111111">${esc(heading)}<span style="color:#F9C349">.</span></h1>
${bodyHtml(body)}
${button ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px"><tr><td style="background:#111111;border-radius:12px"><a href="${esc(button.url)}" style="display:inline-block;padding:14px 22px;font-size:16px;font-weight:700;color:#FAF8F3;text-decoration:none">${esc(button.label)}</a></td></tr></table>` : ""}
</td></tr>
<tr><td style="padding:18px 4px 0;font-size:12px;line-height:18px;color:#6B6B6B">${esc(why)}<br>${esc(FOOTER)}${footLink ? ` · ${footLink}` : ""}</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    heading, "", bodyText(body),
    ...(button ? ["", `${button.label}: ${button.url}`] : []),
    "", "—", why, FOOTER,
    ...(news && unsubscribeUrl ? [`Unsubscribe: ${unsubscribeUrl}`] : []),
    ...(!news && manageUrl ? [`Manage e-mails: ${manageUrl}`] : []),
  ].join("\n");
  return { subject, preheader, html, text };
}

const SAMPLE = { name: "Ayesha Khan", universityName: "LUMS", city: "Lahore" };
function preview(c) {
  const sample = "https://example.invalid/unsubscribe";
  return { ...render(c, SAMPLE, { unsubscribeUrl: sample, manageUrl: sample }), sample: SAMPLE };
}

module.exports = { FOOTER, checkContent, render, preview, isHttps, esc, LIMITS, PLACEHOLDERS, SAMPLE };
