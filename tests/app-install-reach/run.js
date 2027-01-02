// feat/app-install-reach: the Resend bounce / complaint webhook, bounced addresses skipped by every campaign kind, the
// "get the app" reminder e-mail (two segments, verified only, max 3, 7 days apart, stops once installed, purpose
// app_install, MAIL_CAMPAIGN_DAILY_LIMIT), the install record on save-token, and the audit's push-security lines.
//   routes/emailWebhook.routes.js, models/EmailSuppression.js, services/email/{audience,install,campaignJob,unsubscribe}.js,
//   routes/adminEmail.routes.js (/install/*), routes/notification.routes.js (save-token), scripts/push-audience-audit.js
//   node tests/app-install-reach/run.js [serverDir]
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const Module = require("module");

const h = require(path.join(__dirname, "..", "hiring-fixes", "harness"))(process.argv[2], {
  extraRoutes: [["/api/admin/email", "./routes/adminEmail.routes"], ["/api/email", "./routes/emailPublic.routes"], ["/api/notification", "./routes/notification.routes"]],
  models: ["EmailCampaign", "EmailCampaignSend", "EmailSuppression", "MailDay", "VoucherGroup", "University", "PushTokenRemoval", "PushLog", "InstallReminderConversion", "AdminActionLog"],
});
const { reqS, call, check, oid, user, fake, coll, start, finish } = h;

const mail = { sent: [], async sendMail(m) { this.sent.push(m); return { ok: true, id: `id${this.sent.length}`, provider: "test" }; }, mailProvider: () => "resend", logMailerStatus() {} };
const prevLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const resolved = (() => { try { return Module._resolveFilename(request, parent, isMain); } catch { return ""; } })();
  if (resolved.endsWith(path.join("utils", "mailer.js"))) return mail;
  return prevLoad.apply(this, arguments);
};

const job = reqS("./services/email/campaignJob");
const audience = reqS("./services/email/audience");
const install = reqS("./services/email/install");
const unsub = reqS("./services/email/unsubscribe");
const webhook = reqS("./routes/emailWebhook.routes");
const audit = reqS("./scripts/push-audience-audit");
const express = reqS("express");

const DAY = 864e5;
const D14 = "d14cdf3a-2494-4d4f-bee0-90f862bf3389";
const SUPER = oid(); const STU_ADMIN = oid();
process.env.SUPER_ADMIN_IDS = String(SUPER);
const U = { APP: oid(), CB1: oid(), CB2: oid(), GA1: oid(), GA2: oid(), LEG: oid(), BADTOK: oid(), BOUNCED: oid(), UNV: oid(), SUS: oid(), BRAND: oid() };
const people = [
  user(SUPER, "admin", "Admin Super", { email: "super.one@test.local" }),
  user(U.APP, "student", "Stu App", { emailVerified: true, pushTokens: [{ token: "ExponentPushToken[app1]", projectId: D14, platform: "android" }] }),
  user(U.CB1, "student", "Sara Back", { emailVerified: true }),
  user(U.CB2, "student", "Omar Back", { emailVerified: true }),
  user(U.GA1, "student", "Gul New", { emailVerified: true }),
  user(U.GA2, "student", "Hina New", { emailVerified: true }),
  user(U.LEG, "student", "Ali Legacy"), // an account from before sign-up codes: no emailVerified field
  user(U.BADTOK, "student", "Bad Token", { emailVerified: true, pushTokens: [{ token: "not-a-push-token", platform: "android" }] }),
  user(U.BOUNCED, "student", "Dead Address", { emailVerified: true }),
  user(U.UNV, "student", "Never Verified", { emailVerified: false }),
  user(U.SUS, "student", "Stu Suspended", { emailVerified: true, accountStatus: "suspended" }),
  user(U.BRAND, "brand", "Brand Owner", { emailVerified: true }),
];
fake.seed(coll("User"), people);
fake.seed(coll("PushTokenRemoval"), [{ _id: oid(), user: U.CB1, platform: "android", reason: "DeviceNotRegistered", source: "send", at: new Date(Date.now() - 20 * DAY) }]);
fake.seed(coll("PushLog"), [{ _id: oid(), user: U.CB2, status: "sent", sentAt: new Date(Date.now() - 40 * DAY) }]);

const token = (id, role) => reqS("jsonwebtoken").sign({ id: String(id), role }, "test-only");
const T = { SU: token(SUPER, "admin"), S: token(U.CB1, "student") };
const B = "/api/admin/email";
const store = (name) => fake.STORE.get(coll(name)) || [];
const emailOf = (id) => people.find((p) => String(p._id) === String(id)).email;
const rowOf = (id) => store("EmailCampaign").find((c) => String(c._id) === String(id));
const sendsOf = (id) => store("EmailCampaignSend").filter((s) => String(s.campaign) === String(id));
const setTokens = (id, tokens) => { store("User").find((u) => String(u._id) === String(id)).pushTokens = tokens; };
const noSleep = async () => {};
const clock = () => Date.now();

// the webhook on its own app, with the server's express.json (it keeps the raw body for the signature)
const SECRET_KEY = crypto.randomBytes(24);
const SECRET = `whsec_${SECRET_KEY.toString("base64")}`;
const wapp = express();
wapp.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
wapp.use("/api/email/webhook", webhook);
let WPORT;
const sign = (id, ts, raw, key = SECRET_KEY) => `v1,${crypto.createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64")}`;
function hook(payload, { id = `msg_${crypto.randomUUID()}`, ts = Math.floor(Date.now() / 1000), sig, headers } = {}) {
  const raw = JSON.stringify(payload);
  const hd = headers || { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig ?? sign(id, ts, raw) };
  return new Promise((resolve) => {
    const q = http.request({ host: "127.0.0.1", port: WPORT, method: "POST", path: "/api/email/webhook/resend", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(raw), ...hd } }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, json: j, text: t }); });
    });
    q.on("error", (e) => resolve({ status: 0, text: String(e) }));
    q.write(raw); q.end();
  });
}
const sup = (email) => store("EmailSuppression").find((s) => s._id === email);

(async () => {
  const server = start();
  const wserver = wapp.listen(0); WPORT = wserver.address().port;
  let r;

  console.log("── Resend webhook");
  delete process.env.RESEND_WEBHOOK_SECRET;
  r = await hook({ type: "email.bounced", data: { to: [emailOf(U.BOUNCED)] } });
  check("no RESEND_WEBHOOK_SECRET: 503, nothing done", r.status === 503 && !sup(emailOf(U.BOUNCED)), `${r.status}`);
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  r = await hook({ type: "email.bounced", data: { to: [emailOf(U.BOUNCED)] } }, { sig: sign("other", Math.floor(Date.now() / 1000), "{}") });
  check("a wrong signature: 401, nothing done", r.status === 401 && !sup(emailOf(U.BOUNCED)), `${r.status}`);
  r = await hook({ type: "email.bounced", data: { to: [emailOf(U.BOUNCED)] } }, { headers: {} });
  check("no signature headers: 401", r.status === 401);
  const old = Math.floor(Date.now() / 1000) - 10 * 60;
  r = await hook({ type: "email.bounced", data: { to: [emailOf(U.BOUNCED)] } }, { ts: old });
  check("a timestamp 10 minutes old (replay): 401", r.status === 401 && !sup(emailOf(U.BOUNCED)), `${r.status}`);
  r = await hook({ type: "email.bounced", data: { to: [emailOf(U.BOUNCED)] } }, { sig: sign("x", 1, "y", crypto.randomBytes(24)) });
  check("signed with another secret: 401", r.status === 401);
  r = await hook({ type: "email.bounced", data: { to: ["someone@mailbox.test"], bounce: { type: "Transient" } } });
  check("a temporary bounce: 200, not suppressed", r.status === 200 && r.json?.ignored === true && !sup("someone@mailbox.test"), r.text);
  r = await hook({ type: "email.delivered", data: { to: [emailOf(U.GA1)] } });
  check("another event type: 200, nothing done", r.status === 200 && r.json?.ignored === true && !sup(emailOf(U.GA1)));
  const id1 = "msg_bounce_1"; const ts1 = Math.floor(Date.now() / 1000);
  const body1 = { type: "email.bounced", data: { to: [emailOf(U.BOUNCED).toUpperCase()], bounce: { type: "Permanent" } } };
  r = await hook(body1, { id: id1, ts: ts1, sig: `v1,bm90IHRoaXMgb25l ${sign(id1, ts1, JSON.stringify(body1))}` });
  check("a permanent bounce, correctly signed (one of several v1 signatures): suppressed as 'bounce', lower case", r.status === 200 && r.json?.suppressed === 1 && sup(emailOf(U.BOUNCED))?.source === "bounce", r.text);
  check("…a domain event with a count only", store("DomainEvent").some((e) => e.type === "email.bounce" && e.data?.count === 1 && !JSON.stringify(e).includes("@")));
  await unsub.suppress("link.unsub@mailbox.test", { source: "link" });
  r = await hook({ type: "email.complained", data: { to: ["link.unsub@mailbox.test", "spam.click@mailbox.test"] } });
  check("a complaint: both addresses 'complaint' (an unsubscribe is upgraded)", r.status === 200 && sup("link.unsub@mailbox.test")?.source === "complaint" && sup("spam.click@mailbox.test")?.source === "complaint", r.text);
  check("…the secret never in an answer", !r.text.includes(SECRET.slice(6, 20)));
  check("'subscribe again' doesn't lift a bounce or a complaint", (await unsub.resubscribe(emailOf(U.BOUNCED))) === false && !!sup(emailOf(U.BOUNCED)) && (await unsub.resubscribe("spam.click@mailbox.test")) === false);
  await unsub.suppress("changed.mind@mailbox.test", { source: "link" });
  check("…but still lifts a normal unsubscribe", (await unsub.resubscribe("changed.mind@mailbox.test")) === true && !sup("changed.mind@mailbox.test"));
  check("verify(): a missing raw body or key is refused", webhook._test.verify({ id: "a", timestamp: String(ts1), signature: "v1,x", raw: null, key: SECRET_KEY }) === false && webhook._test.verify({ id: "a", timestamp: String(ts1), signature: "v1,x", raw: Buffer.from("x"), key: null }) === false);

  console.log("── every campaign kind skips bounced / complained");
  await unsub.suppress("plain.unsub@mailbox.test", { source: "link" });
  const list = ["fine.one@mailbox.test", "spam.click@mailbox.test", "plain.unsub@mailbox.test"];
  let n = await audience.count({ mode: "emails", emails: list }, { kind: "news" });
  check("news: 1 bounced / complained, 1 unsubscribed, 1 sendable", n.bounced === 1 && n.unsubscribed === 1 && n.sendable === 1, JSON.stringify(n));
  n = await audience.count({ mode: "emails", emails: list }, { kind: "important" });
  check("important: the unsubscribed one still counts, the complained one doesn't (2 sendable)", n.bounced === 1 && n.unsubscribed === 0 && n.sendable === 2, JSON.stringify(n));
  const rec = await audience.recipients(audience.cleanAudience({ mode: "emails", emails: list }), { kind: "important" });
  check("important recipients: the complained address is skipped as bounced", rec.rows.length === 2 && !rec.rows.some((x) => x.email === "spam.click@mailbox.test") && rec.skipped.bounced === 1, JSON.stringify(rec.skipped));
  // the list was written before the address bounced: the job skips it at send time
  const EmailCampaign = reqS("./models/EmailCampaign");
  const imp = await EmailCampaign.create({ name: "policy", kind: "important", audience: { mode: "emails", emails: ["late.bounce@mailbox.test", "fine.one@mailbox.test"] }, subject: "s", heading: "h", body: "b", status: "preparing", createdBy: SUPER });
  await job._test.prepare(rowOf(imp._id), new Date());
  await hook({ type: "email.bounced", data: { to: ["late.bounce@mailbox.test"] } });
  mail.sent = [];
  await job._test.sendSome(rowOf(imp._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("job: an address that bounced after the list was made is skipped ('bounced'), even for an important notice", mail.sent.length === 1 && mail.sent[0].to === "fine.one@mailbox.test" && sendsOf(imp._id).find((s) => s.email === "late.bounce@mailbox.test")?.reason === "bounced" && rowOf(imp._id).counts.skipped.bounced === 1, JSON.stringify(sendsOf(imp._id).map((s) => [s.email, s.status, s.reason])));

  console.log("── the install reminder: who");
  r = await call("GET", `${B}/install/summary`, { tok: T.S });
  check("a student can't see it", r.status === 403, String(r.status));
  r = await call("GET", `${B}/install/summary`, { tok: T.SU });
  const sm = r.json;
  check("come back: the two who had the app once (a removed token, a push that was sent)", r.status === 200 && sm.segments.come_back.withoutApp === 2 && sm.segments.come_back.sendable === 2, JSON.stringify(sm?.segments?.come_back));
  check("get the app: never had it (incl. an account from before codes and a broken token); the bounced one isn't sendable", sm.segments.get_app.withoutApp === 5 && sm.segments.get_app.bounced === 1 && sm.segments.get_app.sendable === 4, JSON.stringify(sm.segments.get_app));
  check("not verified (never entered the code): left out and counted", sm.unverifiedExcluded === 1);
  check("the rules: max 3, 7 days apart, the campaign daily limit", sm.rules.maxReminders === 3 && sm.rules.gapDays === 7 && sm.rules.dailyLimit === 50);
  check("the preset copy: come back", sm.segments.come_back.preset.subject === "we miss you on tdc" && /^Hi \{first_name\|there\}, looks like tdc isn't on your phone anymore\. New Coach, deals, events and jobs are waiting\./.test(sm.segments.come_back.preset.body) && sm.segments.come_back.preset.body.includes("[Google Play](https://play.google.com/store/apps/details?id=com.aqkhan110.tdc)") && sm.segments.come_back.preset.body.includes("[App Store](https://apps.apple.com/app/id6765877675)") && /Team tdc$/.test(sm.segments.come_back.preset.body));
  check("the preset copy: get the app", sm.segments.get_app.preset.subject === "your tdc app is waiting" && sm.segments.get_app.preset.body.includes("your tdc account is ready, but you're not on the app yet") && sm.segments.get_app.preset.body.includes("[Get it on Google Play](") && sm.segments.get_app.preset.body.includes("[Download on the App Store]("));
  check("counts only: no address or id in the summary", !/@|[a-f0-9]{24}/.test(JSON.stringify(sm)));
  const q = await audience.userQuery(audience.cleanAudience({ mode: "install", segment: "get_app" }));
  const ids = (await reqS("./models/User").find(q).select("_id").lean()).map((u) => String(u._id));
  check("get the app: not the app holder, the unverified, the suspended one or a brand", !ids.includes(String(U.APP)) && !ids.includes(String(U.UNV)) && !ids.includes(String(U.SUS)) && !ids.includes(String(U.BRAND)) && ids.includes(String(U.LEG)) && ids.includes(String(U.BADTOK)), ids.length);
  r = await call("POST", `${B}/audience/count`, { tok: T.SU, body: { audience: { mode: "install", segment: "nobody" } } });
  check("an unknown segment: 400", r.status === 400);

  console.log("── create, send, rules");
  r = await call("POST", `${B}/install/campaign`, { tok: T.SU, body: { segment: "come_back" } });
  check("no reason: 400", r.status === 400 && /why/i.test(r.json?.message || ""), r.text);
  r = await call("POST", `${B}/install/campaign`, { tok: T.SU, body: { segment: "elsewhere", reason: "first reminder after the 1.3.8 release" } });
  check("a bad segment: 400", r.status === 400);
  r = await call("POST", `${B}/install/campaign`, { tok: T.SU, body: { segment: "come_back", reason: "first reminder after the 1.3.8 release" } });
  const cb = r.json;
  check("a draft with the preset copy, purpose app_install, news, the install audience", r.status === 201 && cb.status === "draft" && cb.purpose === "app_install" && cb.kind === "news" && cb.audience.mode === "install" && cb.audience.segment === "come_back" && cb.subject === "we miss you on tdc" && cb.heading === "we miss you on tdc", r.text.slice(0, 300));
  check("…the reason is kept and logged (admin action log + domain event)", cb.noticeReason === "first reminder after the 1.3.8 release" && store("AdminActionLog").some((a) => a.action === "email.install.create" && a.reason === "first reminder after the 1.3.8 release") && store("DomainEvent").some((e) => e.type === "email.campaign.created" && e.data?.purpose === "app_install"));
  r = await call("PUT", `${B}/campaigns/${cb._id}`, { tok: T.SU, body: { kind: "important" } });
  check("it can't be turned into an important notice", r.status === 400, String(r.status));
  r = await call("PUT", `${B}/campaigns/${cb._id}`, { tok: T.SU, body: { audience: { mode: "filters", filters: {} } } });
  check("…nor sent to another audience (the editor can't turn it into every student)", r.status === 400 && rowOf(cb._id).audience.mode === "install" && rowOf(cb._id).purpose === "app_install", r.text);
  r = await call("PUT", `${B}/campaigns/${cb._id}`, { tok: T.SU, body: { subject: "we miss you on tdc!" } });
  check("…the copy can still be edited", r.status === 200 && r.json.subject === "we miss you on tdc!" && r.json.purpose === "app_install", r.text.slice(0, 200));
  await call("PUT", `${B}/campaigns/${cb._id}`, { tok: T.SU, body: { subject: "we miss you on tdc" } });
  r = await call("POST", `${B}/campaigns`, { tok: T.SU, body: { name: "sneaky", kind: "news", audience: { mode: "install", segment: "get_app" } } });
  check("an install audience only through the card (with a reason)", r.status === 400, String(r.status));
  r = await call("POST", `${B}/campaigns/preview`, { tok: T.SU, body: { ...cb, button: { label: "", url: "" } } });
  check("preview: the store links are real links", r.status === 200 && r.json.html.includes('href="https://play.google.com/store/apps/details?id=com.aqkhan110.tdc"') && r.json.html.includes('href="https://apps.apple.com/app/id6765877675"') && !r.json.problem, r.json?.problem);
  r = await call("POST", `${B}/campaigns/${cb._id}/send`, { tok: T.SU, body: {} });
  check("send: starts (preparing), the count says 2", r.status === 200 && r.json.status === "preparing" && r.json.count?.sendable === 2, r.text.slice(0, 200));
  await job._test.prepare(rowOf(cb._id), new Date());
  check("the list: the two come-back students", sendsOf(cb._id).length === 2);
  setTokens(U.CB2, [{ token: "ExponentPushToken[cb2]", projectId: D14, platform: "android" }]); // Omar installs before it goes out
  mail.sent = [];
  await job._test.sendSome(rowOf(cb._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("the job: Sara gets it, with her first name; Omar installed meanwhile: skipped 'installed'", mail.sent.length === 1 && mail.sent[0].to === emailOf(U.CB1) && mail.sent[0].subject === "we miss you on tdc" && /Hi Sara,/.test(mail.sent[0].text) && sendsOf(cb._id).find((s) => String(s.user) === String(U.CB2))?.reason === "installed" && rowOf(cb._id).counts.skipped.installed === 1, JSON.stringify(sendsOf(cb._id).map((s) => [s.status, s.reason])));
  check("…a news e-mail: the unsubscribe headers are there", !!mail.sent[0].headers?.["List-Unsubscribe"]);
  await job._test.sendSome(rowOf(cb._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("…then finished", rowOf(cb._id).status === "sent");

  r = await call("GET", `${B}/install/summary`, { tok: T.SU });
  check("7 days apart: Sara was just reminded, nobody is sendable in come back", r.json.segments.come_back.recentlyReminded === 1 && r.json.segments.come_back.sendable === 0 && r.json.segments.come_back.withoutApp === 1, JSON.stringify(r.json.segments.come_back));
  r = await call("POST", `${B}/install/campaign`, { tok: T.SU, body: { segment: "come_back", reason: "second try a day later" } });
  const cb2 = r.json;
  r = await call("POST", `${B}/campaigns/${cb2._id}/send`, { tok: T.SU, body: {} });
  check("…a second reminder the next day: refused, nobody to send to", r.status === 400, String(r.status));
  const later = (d) => ({ now: new Date(Date.now() + d * DAY) });
  let cq = await audience.userQuery(audience.cleanAudience({ mode: "install", segment: "come_back" }), later(6));
  check("…6 days later: still too soon", (await reqS("./models/User").countDocuments(cq)) === 0);
  cq = await audience.userQuery(audience.cleanAudience({ mode: "install", segment: "come_back" }), later(8));
  check("…8 days later: Sara is in again", (await reqS("./models/User").countDocuments(cq)) === 1);
  // three sent already (older campaigns): never a fourth
  const OLD = await EmailCampaign.create({ name: "old reminder", kind: "news", purpose: "app_install", audience: { mode: "install", segment: "get_app" }, subject: "s", heading: "h", body: "b", status: "sent", createdBy: SUPER });
  const EmailCampaignSend = reqS("./models/EmailCampaignSend");
  for (const d of [60, 40, 20]) await EmailCampaignSend.create({ campaign: OLD._id, email: `gul${d}@x.test`, user: U.GA1, status: "sent", sentAt: new Date(Date.now() - d * DAY) });
  r = await call("GET", `${B}/install/summary`, { tok: T.SU });
  check("max 3: Gul got three already, she is left out for good", r.json.segments.get_app.maxed === 1 && r.json.segments.get_app.sendable === 3, JSON.stringify(r.json.segments.get_app));

  console.log("── MAIL_CAMPAIGN_DAILY_LIMIT, queued counts as reminded");
  r = await call("POST", `${B}/install/campaign`, { tok: T.SU, body: { segment: "get_app", reason: "the get-the-app reminder, first round" } });
  const ga = r.json;
  check("get the app: the other preset", ga.subject === "your tdc app is waiting" && ga.audience.segment === "get_app");
  r = await call("POST", `${B}/campaigns/${ga._id}/send`, { tok: T.SU, body: {} });
  check("send: 3 sendable (not the bounced, not the one with three)", r.status === 200 && r.json.count?.sendable === 3, r.text.slice(0, 200));
  await job._test.prepare(rowOf(ga._id), new Date());
  check("the list: 3 (the bounced one counted as skipped)", sendsOf(ga._id).length === 3 && rowOf(ga._id).counts.skipped.bounced === 1, JSON.stringify(rowOf(ga._id).counts));
  process.env.MAIL_CAMPAIGN_DAILY_LIMIT = "1";
  mail.sent = [];
  const out = await job._test.sendSome(rowOf(ga._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("the daily limit applies: 1 sent today", out.sent === 1 && mail.sent.length === 1, JSON.stringify(out));
  delete process.env.MAIL_CAMPAIGN_DAILY_LIMIT;
  r = await call("GET", `${B}/install/summary`, { tok: T.SU });
  check("…the two still queued count as reminded (no second campaign can double them)", r.json.segments.get_app.recentlyReminded === 3 && r.json.segments.get_app.sendable === 0, JSON.stringify(r.json.segments.get_app));

  console.log("── installed after a reminder (save-token)");
  const conv = () => store("InstallReminderConversion");
  const settle = () => new Promise((res) => setTimeout(res, 100)); // the install note runs after the save answers
  r = await call("PUT", "/api/notification/save-token", { tok: token(U.APP, "student"), body: { token: "ExponentPushToken[app2]", platform: "android", projectId: D14 } });
  await settle();
  check("a student who was never reminded: no record", r.status === 200 && conv().length === 0, r.text);
  r = await call("PUT", "/api/notification/save-token", { tok: T.S, body: { token: "not-a-push-token", platform: "android" } });
  await settle();
  check("Sara saves a broken token: no record", r.status === 200 && conv().length === 0);
  r = await call("PUT", "/api/notification/save-token", { tok: T.S, body: { token: "ExponentPushToken[sara1]", platform: "android", projectId: D14 } });
  await settle();
  const c1 = conv()[0];
  check("Sara installs after her reminder: one record (segment, the reminder, how many)", r.status === 200 && conv().length === 1 && String(c1._id) === String(U.CB1) && c1.segment === "come_back" && String(c1.campaign) === String(cb._id) && c1.reminders === 1, JSON.stringify(c1));
  await call("PUT", "/api/notification/save-token", { tok: T.S, body: { token: "ExponentPushToken[sara1]", platform: "android", projectId: D14 } });
  await settle();
  check("…opening the app again: still one", conv().length === 1);
  r = await call("GET", `${B}/install/summary`, { tok: T.SU });
  check("the summary: 1 installed after a come-back reminder", r.json.segments.come_back.installedAfterReminder === 1 && r.json.segments.get_app.installedAfterReminder === 0);
  r = await call("GET", `${B}/campaigns`, { tok: T.SU });
  check("the campaign list shows the purpose and segment", r.json.items.some((c) => c.purpose === "app_install" && c.audience.segment === "get_app"));
  r = await call("POST", `${B}/campaigns`, { tok: T.SU, body: { name: "plain", kind: "news", audience: { mode: "emails", emails: ["fine.one@mailbox.test"] } } });
  check("a normal campaign has no purpose", r.status === 201 && r.json.purpose === "", r.text.slice(0, 200));

  console.log("── the audit: push security (info only)");
  const NOTE = (n) => `note: Pushes work now. Add ${n} in Railway before turning on Enhanced Push Security.`;
  const none = audit.securityLines({ "112506b0": null, d14cdf3a: null }).join("\n");
  check("no token for either project: an info note for each, naming the variable; no WARNING", none.includes(`112506b0: ${NOTE("EXPO_ACCESS_TOKEN_112506B0")}`) && none.includes(`d14cdf3a: ${NOTE("EXPO_ACCESS_TOKEN_D14CDF3A")}`) && !/WARNING/.test(none) && /info only: nothing is blocked/.test(none), none);
  const one = audit.securityLines({ "112506b0": null, d14cdf3a: "EXPO_ACCESS_TOKEN_D14CDF3A" }).join("\n");
  check("d14 set: 'token set (NAME)'; only 112506b0 has the note", one.includes("d14cdf3a: token set (EXPO_ACCESS_TOKEN_D14CDF3A)") && (one.match(/note:/g) || []).length === 1 && one.includes(NOTE("EXPO_ACCESS_TOKEN_112506B0")), one);
  const both = audit.securityLines({ "112506b0": "EXPO_ACCESS_TOKEN", d14cdf3a: "EXPO_ACCESS_TOKEN" }).join("\n");
  check("both covered (the shared one): no note", !/note:/.test(both) && (both.match(/token set \(EXPO_ACCESS_TOKEN\)/g) || []).length === 2, both);
  check("no sendConfig: no lines", audit.securityLines(undefined).length === 0);

  wserver.close();
  finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
