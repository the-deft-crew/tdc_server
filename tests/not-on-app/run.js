// feat/not-on-app: the push campaigns page's "not on app" tab. Who has no valid push token and why, masked e-mails,
// filters and counts, the picked / filtered students turned into install reminder campaigns (one copy per reason),
// the skip rules (unverified, unsubscribed, bounced, complained), max 3, 7 days apart, stop once a token is saved,
// the daily limit, results (sent, opened via the Resend webhook, installed / logged in), pause / resume / cancel, and
// the email.send permission.
//   services/push/notOnApp.js, services/email/{install,audience}.js, routes/adminEmail.routes.js (/not-on-app*),
//   routes/emailWebhook.routes.js (email.opened), models/EmailCampaignSend.js (openedAt)
//   node tests/not-on-app/run.js [serverDir]
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const Module = require("module");

const h = require(path.join(__dirname, "..", "hiring-fixes", "harness"))(process.argv[2], {
  extraRoutes: [["/api/admin/email", "./routes/adminEmail.routes"]],
  models: ["EmailCampaign", "EmailCampaignSend", "EmailSuppression", "MailDay", "VoucherGroup", "University", "PushTokenRemoval", "PushTokenProblem", "PushLog",
    "InstallReminderConversion", "AdminActionLog", "EngagementProfile", "EngagementEvent"],
});
const { reqS, call, check, oid, user, fake, coll, start, finish } = h;

const mail = { sent: [], async sendMail(m) { this.sent.push(m); return { ok: true, id: `re_${this.sent.length}`, provider: "test" }; }, mailProvider: () => "resend", logMailerStatus() {} };
const prevLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const resolved = (() => { try { return Module._resolveFilename(request, parent, isMain); } catch { return ""; } })();
  if (resolved.endsWith(path.join("utils", "mailer.js"))) return mail;
  return prevLoad.apply(this, arguments);
};

const job = reqS("./services/email/campaignJob");
const audience = reqS("./services/email/audience");
const install = reqS("./services/email/install");
const noa = reqS("./services/push/notOnApp");
const webhook = reqS("./routes/emailWebhook.routes");
const express = reqS("express");

const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY);
const SUPER = oid(); const MEM = oid(); const MAILER = oid();
process.env.SUPER_ADMIN_IDS = String(SUPER);
process.env.MAIL_CAMPAIGN_DAILY_LIMIT = "4";
process.env.FLAG_ADMIN_RBAC_ENFORCE = "on"; // permissions enforced (off = shadow: allowed + logged)
const U = {
  APP: oid(), LOG: oid(), OTH: oid(), GONE: oid(), UNREC: oid(), DEN: oid(), FETCH: oid(), NEW: oid(), SHORT: oid(),
  UNV: oid(), UNSUB: oid(), BOUNCE: oid(), COMPL: oid(), MAXED: oid(), RECENT: oid(), OLDREM: oid(), SUS: oid(), BRAND: oid(),
};
const v = { emailVerified: true };
const people = [
  user(SUPER, "admin", "Admin Super", { email: "super.one@test.local" }),
  user(MEM, "admin", "Member NoMail", { adminAccess: { level: "member", permissions: ["students.view"], status: "active" } }),
  user(MAILER, "admin", "Member Mail", { adminAccess: { level: "member", permissions: ["email.send"], status: "active" } }),
  user(U.APP, "student", "Stu App", { ...v, pushTokens: [{ token: "ExponentPushToken[app1]", platform: "android" }] }),
  user(U.LOG, "student", "Maria Logout", { ...v, email: "maria.logout@mailbox.test", universityName: "LUMS Lahore", city: "Lahore" }),
  user(U.OTH, "student", "Omar Other", { ...v, city: "Lahore" }),
  user(U.GONE, "student", "Gul Gone", v),
  user(U.UNREC, "student", "Usman Unrec", v),
  user(U.DEN, "student", "Dania Denied", v),
  user(U.FETCH, "student", "Faiz Fetch", v),
  user(U.NEW, "student", "Nadia New", { ...v, universityName: "NUST", city: "Karachi" }),
  user(U.SHORT, "student", "Ab Short", { ...v, email: "ab@x.test" }),
  user(U.UNV, "student", "Una Unverified", { emailVerified: false }),
  user(U.UNSUB, "student", "Uzma Unsub", v),
  user(U.BOUNCE, "student", "Bilal Bounce", v),
  user(U.COMPL, "student", "Cyra Complaint", v),
  user(U.MAXED, "student", "Max Three", v),
  user(U.RECENT, "student", "Rida Recent", v),
  user(U.OLDREM, "student", "Owais Older", v),
  user(U.SUS, "student", "Stu Suspended", { ...v, accountStatus: "suspended" }),
  user(U.BRAND, "brand", "Brand Owner", v),
];
fake.seed(coll("User"), people);
const emailOf = (id) => people.find((p) => String(p._id) === String(id)).email;
fake.seed(coll("PushTokenRemoval"), [
  { _id: oid(), user: U.LOG, platform: "android", reason: "logout", source: "logout", at: ago(3) },
  { _id: oid(), user: U.OTH, platform: "ios", reason: "other_account", source: "save", at: ago(5) },
  { _id: oid(), user: U.GONE, platform: "android", reason: "DeviceNotRegistered", source: "send", at: ago(20) },
  { _id: oid(), user: U.FETCH, platform: "android", reason: "DeviceNotRegistered", source: "send", at: ago(30) },
]);
fake.seed(coll("PushTokenProblem"), [{ _id: oid(), user: U.FETCH, day: "2026-12-30", errorType: "SERVICE_NOT_AVAILABLE", platform: "android", at: ago(2) }]);
fake.seed(coll("PushLog"), [{ _id: oid(), user: U.UNREC, status: "sent", sentAt: ago(60) }]);
fake.seed(coll("EngagementProfile"), [
  { _id: oid(), user: U.LOG, stats: { lastActiveAt: ago(2) }, osPushPermission: "granted" },
  { _id: oid(), user: U.DEN, stats: { lastActiveAt: ago(20) }, osPushPermission: "denied", pushPermissionAskedAt: ago(20) },
  { _id: oid(), user: U.GONE, stats: { lastActiveAt: ago(200) } },
]);
fake.seed(coll("EngagementEvent"), [
  { _id: oid(), user: U.LOG, name: "app_open", meta: { appVersion: "1.3.7", platform: "android" }, createdAt: ago(2) },
  { _id: oid(), user: U.LOG, name: "app_open", meta: { appVersion: "1.3.5", platform: "android" }, createdAt: ago(30) },
]);
fake.seed(coll("EmailSuppression"), [
  { _id: emailOf(U.UNSUB), source: "link", at: ago(1) },
  { _id: emailOf(U.BOUNCE), source: "bounce", at: ago(1) },
  { _id: emailOf(U.COMPL), source: "complaint", at: ago(1) },
]);
// earlier reminders: MAXED had 3, RECENT one 2 days ago, OLDREM one 10 days ago
const OLDC = oid();
fake.seed(coll("EmailCampaign"), [{ _id: OLDC, name: "old reminder", kind: "news", purpose: "app_install", audience: { mode: "install", segment: "get_app", userIds: [] }, status: "done", createdBy: SUPER, createdAt: ago(40), counts: { recipients: 5, sent: 5, failed: 0, skipped: {} } }]);
const sentRow = (u, d) => ({ _id: oid(), campaign: OLDC, user: u, email: emailOf(u), status: "sent", sentAt: ago(d), createdAt: ago(d), providerId: "" });
fake.seed(coll("EmailCampaignSend"), [sentRow(U.MAXED, 30), sentRow(U.MAXED, 20), sentRow(U.MAXED, 10), sentRow(U.RECENT, 2), sentRow(U.OLDREM, 10)]);

const token = (id, role) => reqS("jsonwebtoken").sign({ id: String(id), role }, "test-only");
const T = { SU: token(SUPER, "admin"), MEM: token(MEM, "admin"), MAIL: token(MAILER, "admin"), S: token(U.LOG, "student") };
const B = "/api/admin/email";
const store = (name) => fake.STORE.get(coll(name)) || [];
const rowOf = (id) => store("EmailCampaign").find((c) => String(c._id) === String(id));
const sendsOf = (id) => store("EmailCampaignSend").filter((s) => String(s.campaign) === String(id));
const noSleep = async () => {};
const clock = () => Date.now();
const itemOf = (r, id) => (r.json?.items || []).find((x) => x.id === String(id));

const SECRET_KEY = crypto.randomBytes(24);
process.env.RESEND_WEBHOOK_SECRET = `whsec_${SECRET_KEY.toString("base64")}`;
const wapp = express();
wapp.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
wapp.use("/api/email/webhook", webhook);
let WPORT;
function hook(payload) {
  const raw = JSON.stringify(payload); const id = `msg_${crypto.randomUUID()}`; const ts = Math.floor(Date.now() / 1000);
  const sig = `v1,${crypto.createHmac("sha256", SECRET_KEY).update(`${id}.${ts}.${raw}`).digest("base64")}`;
  return new Promise((resolve) => {
    const q = http.request({ host: "127.0.0.1", port: WPORT, method: "POST", path: "/api/email/webhook/resend", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(raw), "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, json: j, text: t }); });
    });
    q.on("error", (e) => resolve({ status: 0, text: String(e) }));
    q.write(raw); q.end();
  });
}

(async () => {
  const server = start();
  const wserver = wapp.listen(0); WPORT = wserver.address().port;
  let r;

  console.log("── permission");
  for (const [m, u, body] of [["GET", "/not-on-app"], ["POST", "/not-on-app/plan", { all: true }], ["POST", "/not-on-app/send", { all: true, reason: "a long enough reason" }], ["GET", "/not-on-app/results"]]) {
    const a = await call(m, `${B}${u}`, { tok: T.MEM, body }); const s = await call(m, `${B}${u}`, { tok: T.S, body }); const n = await call(m, `${B}${u}`, { body });
    check(`${m} ${u}: an admin without email.send 403, a student 403, no login refused`, a.status === 403 && s.status === 403 && [401, 403].includes(n.status), `${a.status} ${s.status} ${n.status}`);
  }
  r = await call("GET", `${B}/not-on-app`, { tok: T.MAIL });
  check("an admin with email.send can open it", r.status === 200, String(r.status));
  check("nothing was created by the refused sends", store("EmailCampaign").length === 1);

  console.log("── masking");
  check("maskEmail: maria.logout@mailbox.test → ma***@mailbox.test", noa.maskEmail("maria.logout@mailbox.test") === "ma***@mailbox.test");
  check("maskEmail: a short name part keeps one letter (ab@x.test → a***@x.test)", noa.maskEmail("ab@x.test") === "a***@x.test" && noa.maskEmail("abc@x.pk") === "a***@x.pk");
  check("maskEmail: upper case is lowered, junk gives ''", noa.maskEmail("MARIA.K@Gmail.com") === "ma***@gmail.com" && noa.maskEmail("nope") === "" && noa.maskEmail("") === "" && noa.maskEmail("@x.pk") === "");

  console.log("── the list");
  r = await call("GET", `${B}/not-on-app?limit=50`, { tok: T.SU });
  const all = r.json;
  const listed = new Set(all.items.map((x) => x.id));
  check("students without a valid token are listed (15), the one with the app, the suspended one and the brand aren't",
    all.total === 15 && !listed.has(String(U.APP)) && !listed.has(String(U.SUS)) && !listed.has(String(U.BRAND)), `${all.total}`);
  check("no full e-mail address anywhere in the answer", people.every((p) => !r.text.includes(p.email)) && all.items.every((x) => /^[a-z0-9.]{1,2}\*\*\*@/.test(x.email)), all.items.map((x) => x.email).join(" ").slice(0, 80));
  check("…no token and no raw e-mail field in a row", !r.text.includes("ExponentPushToken") && all.items.every((x) => !("pushTokens" in x)));
  const LOGrow = itemOf(r, U.LOG);
  check("a row: id, name, masked e-mail, university, city, last seen, last app version + platform",
    LOGrow.name === "Maria Logout" && LOGrow.email === "ma***@mailbox.test" && LOGrow.university === "LUMS Lahore" && LOGrow.city === "Lahore" && !!LOGrow.lastSeenAt && LOGrow.app?.version === "1.3.7" && LOGrow.app?.platform === "android", JSON.stringify(LOGrow));
  const reasons = { LOG: "logged_out", OTH: "other_account", GONE: "uninstalled", UNREC: "removed_unrecorded", DEN: "permission_denied", FETCH: "token_fetch_failed", NEW: "never_installed", UNV: "signup_not_finished" };
  const got = Object.fromEntries(Object.keys(reasons).map((k) => [k, itemOf(r, U[k])?.reason]));
  check("the reason per student (the test push diagnosis's rules; unverified = sign-up not finished)", Object.keys(reasons).every((k) => got[k] === reasons[k]), JSON.stringify(got));
  check("a fetch failure newer than the last removal wins", got.FETCH === "token_fetch_failed");
  check("counts per reason add up to the total", Object.values(all.counts).reduce((a, b) => a + b, 0) === all.total && all.counts.logged_out === 1 && all.counts.never_installed >= 7, JSON.stringify(all.counts));
  check("sorted by last seen, newest first (never seen last)", all.items[0].id === String(U.LOG) && all.items[all.items.length - 1].lastSeenAt === null);
  const st = (k) => itemOf(r, U[k]);
  check("e-mail status: ok / unverified / unsubscribed / bounced / complained",
    st("NEW").emailStatus === "ok" && st("UNV").emailStatus === "unverified" && st("UNSUB").emailStatus === "unsubscribed" && st("BOUNCE").emailStatus === "bounced" && st("COMPL").emailStatus === "complained");
  check("reminders sent and the last one's date", st("MAXED").reminders === 3 && st("RECENT").reminders === 1 && !!st("RECENT").lastReminderAt && st("NEW").reminders === 0 && st("NEW").lastReminderAt === null);
  check("can e-mail: not the unverified / unsubscribed / bounced / complained, not after 3, not within 7 days",
    st("NEW").canEmail && st("OLDREM").canEmail && ["UNV", "UNSUB", "BOUNCE", "COMPL", "MAXED", "RECENT"].every((k) => !st(k).canEmail)
    && st("MAXED").whyNot === "had_3" && st("RECENT").whyNot === "too_recent" && st("UNV").whyNot === "unverified", ["MAXED", "RECENT", "UNV"].map((k) => st(k).whyNot).join());
  check("the copy per reason", st("LOG").copy === "logged_out" && st("OTH").copy === "logged_out" && st("GONE").copy === "come_back" && st("UNREC").copy === "come_back"
    && st("NEW").copy === "get_app" && st("FETCH").copy === "get_app" && st("DEN").copy === "get_app" && st("UNV").copy === null);
  check("the rules and the daily limit come along", all.rules.maxReminders === 3 && all.rules.gapDays === 7 && all.rules.dailyLimit === 4, JSON.stringify(all.rules));

  console.log("── filters");
  r = await call("GET", `${B}/not-on-app?reason=logged_out`, { tok: T.SU });
  check("reason: only those, the counts still show every reason", r.json.total === 1 && r.json.items[0].id === String(U.LOG) && r.json.counts.never_installed === all.counts.never_installed, JSON.stringify(r.json.counts));
  r = await call("GET", `${B}/not-on-app?reason=logged_out,other_account`, { tok: T.SU });
  check("several reasons", r.json.total === 2);
  r = await call("GET", `${B}/not-on-app?city=lahore`, { tok: T.SU });
  check("city (any case), counts follow the filter", r.json.total === 2 && r.json.counts.logged_out === 1 && r.json.counts.never_installed === 0, `${r.json.total}`);
  r = await call("GET", `${B}/not-on-app?university=lum`, { tok: T.SU });
  check("university: part of the name", r.json.total === 1 && r.json.items[0].id === String(U.LOG));
  r = await call("GET", `${B}/not-on-app?university=${encodeURIComponent("(.*")}`, { tok: T.SU });
  check("university: regex characters are plain text", r.status === 200 && r.json.total === 0);
  r = await call("GET", `${B}/not-on-app?seen=d7`, { tok: T.SU });
  check("last seen in 7 days", r.json.total === 1 && r.json.items[0].id === String(U.LOG));
  r = await call("GET", `${B}/not-on-app?seen=d30`, { tok: T.SU });
  check("last seen 8–30 days", r.json.total === 1 && r.json.items[0].id === String(U.DEN));
  r = await call("GET", `${B}/not-on-app?seen=older`, { tok: T.SU });
  check("last seen over 90 days", r.json.total === 1 && r.json.items[0].id === String(U.GONE));
  r = await call("GET", `${B}/not-on-app?seen=never`, { tok: T.SU });
  check("never seen", r.json.total === 12, `${r.json.total}`);
  r = await call("GET", `${B}/not-on-app?reminders=1`, { tok: T.SU });
  check("reminders sent = 1", r.json.total === 2 && new Set(r.json.items.map((x) => x.id)).has(String(U.RECENT)));
  r = await call("GET", `${B}/not-on-app?emailable=1`, { tok: T.SU });
  const EMAILABLE = ["LOG", "OTH", "GONE", "UNREC", "DEN", "FETCH", "NEW", "SHORT", "OLDREM"];
  check("e-mailable only: 9, none skipped", r.json.total === 9 && r.json.items.every((x) => x.canEmail) && r.json.canEmail === 9, `${r.json.total}`);
  for (const q of ["reason=nope", "seen=yesterday", "reminders=4", "reminders=x"]) {
    r = await call("GET", `${B}/not-on-app?${q}`, { tok: T.SU });
    check(`a bad filter (${q}): 400`, r.status === 400, String(r.status));
  }
  r = await call("GET", `${B}/not-on-app?limit=5&page=2`, { tok: T.SU });
  check("paged: 5 a page, page 2 of 3", r.json.items.length === 5 && r.json.page === 2 && r.json.pages === 3 && r.json.total === 15);
  r = await call("GET", `${B}/not-on-app?limit=500`, { tok: T.SU });
  check("at most 50 a page", r.json.limit === 50);

  console.log("── plan (the picked / filtered rows by copy, the skips)");
  const picked = ["LOG", "OTH", "GONE", "NEW", "UNV", "UNSUB", "BOUNCE", "COMPL", "MAXED", "RECENT"].map((k) => String(U[k]));
  r = await call("POST", `${B}/not-on-app/plan`, { tok: T.SU, body: { ids: picked } });
  const g = Object.fromEntries((r.json.groups || []).map((x) => [x.copy, x.count]));
  check("picked rows: logged out 2, come back 1, get the app 1", g.logged_out === 2 && g.come_back === 1 && g.get_app === 1 && r.json.sendable === 4, JSON.stringify(g));
  check("skipped: unverified, unsubscribed, bounced, complained, had 3, too recent (1 each)",
    ["unverified", "unsubscribed", "bounced", "complained", "had_3", "too_recent"].every((k) => r.json.skipped[k] === 1), JSON.stringify(r.json.skipped));
  check("the plan has each copy's preset and no ids", r.json.groups.every((x) => x.preset?.subject && !x.ids) && r.json.groups.find((x) => x.copy === "logged_out").preset.subject === "you're logged out of tdc"
    && r.json.groups.find((x) => x.copy === "come_back").preset.subject === "we miss you on tdc" && r.json.groups.find((x) => x.copy === "get_app").preset.subject === "your tdc app is waiting", JSON.stringify(r.json.groups.map((x) => x.preset.subject)));
  r = await call("POST", `${B}/not-on-app/plan`, { tok: T.SU, body: { ids: [String(U.APP), String(U.BRAND), String(U.NEW)] } });
  check("picked ids that aren't without the app are ignored (notFound 2)", r.json.picked === 1 && r.json.notFound === 2 && r.json.sendable === 1);
  r = await call("POST", `${B}/not-on-app/plan`, { tok: T.SU, body: { all: true, filters: { city: "Lahore" } } });
  check("select all (filtered): the filters decide", r.json.picked === 2 && r.json.groups.length === 1 && r.json.groups[0].copy === "logged_out" && r.json.groups[0].count === 2);
  r = await call("POST", `${B}/not-on-app/plan`, { tok: T.SU, body: {} });
  check("nothing picked: 400", r.status === 400);
  r = await call("POST", `${B}/not-on-app/plan`, { tok: T.SU, body: { ids: [String(U.UNV)] } });
  check("sign-up not finished has no copy (and is unverified): skipped", r.json.sendable === 0 && r.json.skipped.unverified === 1);

  console.log("── the install audience with picked students");
  let bad = null; try { audience.cleanAudience({ mode: "install", segment: "logged_out" }); } catch (e) { bad = e; }
  check("the logged_out copy needs picked students", bad?.status === 400);
  bad = null; try { audience.cleanAudience({ mode: "install", segment: "get_app", userIds: ["nope"] }); } catch (e) { bad = e; }
  check("a bad picked id: 400", bad?.status === 400);
  const n = await audience.count({ mode: "install", segment: "get_app", userIds: ["NEW", "UNV", "MAXED", "RECENT", "UNSUB", "BOUNCE", "APP"].map((k) => String(U[k])) }, { kind: "news" });
  check("count: unverified, 3 already, within 7 days and with the app left out; unsubscribed and bounced counted as skipped; 1 sendable",
    n.total === 3 && n.unsubscribed === 1 && n.bounced === 1 && n.sendable === 1, JSON.stringify(n));

  console.log("── send");
  r = await call("POST", `${B}/not-on-app/send`, { tok: T.SU, body: { ids: picked } });
  check("no reason: 400, nothing made", r.status === 400 && store("EmailCampaign").length === 1);
  r = await call("POST", `${B}/not-on-app/send`, { tok: T.SU, body: { ids: picked, reason: "too short" } });
  check("a reason under 10 characters: 400", r.status === 400 && store("EmailCampaign").length === 1);
  r = await call("POST", `${B}/not-on-app/send`, { tok: T.SU, body: { ids: [String(U.UNV), String(U.MAXED)], reason: "bring them back before exams" } });
  check("nobody sendable: 400, nothing made", r.status === 400 && store("EmailCampaign").length === 1, r.text.slice(0, 120));
  const REASON = "bring students back before the exam deals";
  r = await call("POST", `${B}/not-on-app/send`, { tok: T.MAIL, body: { ids: picked, reason: REASON } });
  check("send: 201, one campaign per copy", r.status === 201 && r.json.campaigns.length === 3 && r.json.sendable === 4, r.text.slice(0, 200));
  const made = r.json.campaigns.map((c) => rowOf(c._id));
  const bySeg = Object.fromEntries(made.map((c) => [c.audience.segment, c]));
  check("…install audience with the picked ids, purpose app_install, news, started (preparing)",
    made.every((c) => c.audience.mode === "install" && c.purpose === "app_install" && c.kind === "news" && c.status === "preparing" && !!c.startedAt)
    && bySeg.logged_out.audience.userIds.map(String).sort().join() === [U.LOG, U.OTH].map(String).sort().join() && bySeg.come_back.audience.userIds.length === 1, JSON.stringify(made.map((c) => [c.audience.segment, c.status])));
  check("…each copy's subject", bySeg.logged_out.subject === "you're logged out of tdc" && bySeg.come_back.subject === "we miss you on tdc" && bySeg.get_app.subject === "your tdc app is waiting");
  check("…no ids or addresses in the answer", !r.text.includes(emailOf(U.LOG)) && !r.text.includes(String(U.OTH)));
  const log = store("AdminActionLog").find((x) => x.action === "email.notonapp.create");
  check("…logged: who, the reason, the campaigns, per copy counts and skips", !!log && String(log.admin) === String(MAILER) && log.reason === REASON && log.after.campaigns.length === 3
    && log.after.byCopy.logged_out === 2 && log.after.skipped.had_3 === 1 && !JSON.stringify(log).includes("@"), JSON.stringify(log?.after));
  check("…the reason is kept on the campaign", made.every((c) => c.notice?.reason === REASON));

  console.log("── sending (the job), the daily limit");
  mail.sent = [];
  await job._test.prepare(rowOf(bySeg.logged_out._id), new Date());
  check("logged out list: the 2 picked students", sendsOf(bySeg.logged_out._id).filter((s) => s.status === "queued").length === 2, JSON.stringify(sendsOf(bySeg.logged_out._id).map((s) => s.status)));
  await job._test.sendSome(rowOf(bySeg.logged_out._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("2 e-mails, the logged out copy, to the picked addresses", mail.sent.length === 2 && mail.sent.every((m) => m.subject === "you're logged out of tdc")
    && mail.sent.map((m) => m.to).sort().join() === [emailOf(U.LOG), emailOf(U.OTH)].sort().join(), JSON.stringify(mail.sent.map((m) => m.subject)));
  // the limit is 4 a day: 2 sent now + the rest
  await job._test.prepare(rowOf(bySeg.come_back._id), new Date());
  await job._test.prepare(rowOf(bySeg.get_app._id), new Date());
  await job._test.sendSome(rowOf(bySeg.come_back._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  await job._test.sendSome(rowOf(bySeg.get_app._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("4 sent today: under MAIL_CAMPAIGN_DAILY_LIMIT=4", mail.sent.length === 4, String(mail.sent.length));
  // the test mailer doesn't count the day (utils/mailer.js does): today's 4 campaign e-mails written as the real one would
  fake.seed(coll("MailDay"), [{ _id: new Date().toISOString().slice(0, 10), sent: 4, campaign: 4 }]);
  const extra = await call("POST", `${B}/not-on-app/send`, { tok: T.SU, body: { ids: [String(U.OLDREM)], reason: "one more reminder for this student" } });
  const xc = rowOf(extra.json.campaigns[0]._id);
  await job._test.prepare(xc, new Date());
  await job._test.sendSome(rowOf(xc._id), new Date(), { send: (m) => mail.sendMail(m), sleep: noSleep, clock });
  check("the 5th e-mail today waits for tomorrow (daily limit)", mail.sent.length === 4 && sendsOf(xc._id).some((s) => s.status === "queued") && rowOf(xc._id).waitReason === "campaign_limit", `${mail.sent.length} ${rowOf(xc._id).waitReason}`);

  console.log("── 7 days apart, max 3");
  r = await call("POST", `${B}/not-on-app/plan`, { tok: T.SU, body: { ids: [String(U.LOG), String(U.OLDREM)] } });
  check("right after a reminder (or one still queued): too recent", r.json.sendable === 0 && r.json.skipped.too_recent === 2, JSON.stringify(r.json.skipped));
  r = await call("POST", `${B}/not-on-app/send`, { tok: T.SU, body: { ids: [String(U.LOG)], reason: "trying to send the same again" } });
  check("…so a second send is refused", r.status === 400);
  let p = await noa.select({}, { ids: [String(U.LOG)], now: new Date(Date.now() + 6 * DAY) });
  check("6 days later: still too recent", p.sendable === 0 && p.skipped.too_recent === 1);
  p = await noa.select({}, { ids: [String(U.LOG)], now: new Date(Date.now() + 8 * DAY) });
  check("8 days later: can get the 2nd", p.sendable === 1 && p.groups[0].copy === "logged_out");
  const q8 = await install.userQuery("logged_out", { now: new Date(Date.now() + 8 * DAY), userIds: [String(U.LOG), String(U.MAXED)] });
  const ids8 = (q8.$and.find((x) => x._id)?._id.$in || []).map(String);
  check("the job's own rule agrees: 8 days later yes, after 3 never", ids8.includes(String(U.LOG)) && !ids8.includes(String(U.MAXED)));
  r = await call("GET", `${B}/not-on-app?reminders=3`, { tok: T.SU });
  check("after 3: not e-mailable", r.json.items.length === 1 && r.json.items[0].whyNot === "had_3");

  console.log("── results: opened, installed / logged in; stop once a token is saved");
  const lsend = sendsOf(bySeg.logged_out._id).find((s) => String(s.user) === String(U.LOG));
  check("the send row keeps Resend's id", !!lsend.providerId);
  r = await hook({ type: "email.opened", data: { email_id: lsend.providerId, to: [emailOf(U.LOG)] } });
  check("webhook email.opened: the row gets openedAt", r.status === 200 && r.json.opened === 1 && !!lsend.openedAt, r.text);
  const first = lsend.openedAt;
  r = await hook({ type: "email.opened", data: { email_id: lsend.providerId } });
  check("…a second open doesn't count again", r.json.opened === 0 && lsend.openedAt === first);
  r = await hook({ type: "email.opened", data: { email_id: "re_unknown" } });
  check("…an unknown id: nothing", r.status === 200 && r.json.opened === 0);
  r = await hook({ type: "email.opened", data: {} });
  check("…no id: ignored", r.status === 200 && r.json.ignored === true);
  store("User").find((u) => String(u._id) === String(U.LOG)).pushTokens = [{ token: "ExponentPushToken[back1]", platform: "android" }];
  await install.noteInstalled(String(U.LOG));
  r = await call("GET", `${B}/not-on-app`, { tok: T.SU });
  check("a saved token: off the list", !itemOf(r, U.LOG) && r.json.total === 14);
  const q = await install.userQuery("logged_out", { now: new Date(Date.now() + 8 * DAY), userIds: [String(U.LOG)] });
  const User = reqS("./models/User");
  check("…and no more reminders to them", (await User.countDocuments(q)) === 0);
  r = await call("GET", `${B}/not-on-app/results`, { tok: T.MAIL });
  const lr = r.json.items.find((x) => x._id === String(bySeg.logged_out._id));
  check("results: the campaign with sent 2, opened 1, installed / logged in 1", r.status === 200 && lr?.sent === 2 && lr.opened === 1 && lr.installed === 1 && lr.segment === "logged_out", JSON.stringify(lr));
  check("…totals over the reminder campaigns", r.json.totals.sent >= 9 && r.json.totals.opened === 1 && r.json.totals.installed === 1, JSON.stringify(r.json.totals));
  check("…no addresses or ids of students", people.every((x) => !r.text.includes(x.email)) && !r.text.includes(String(U.OTH)));

  console.log("── pause / resume / cancel");
  r = await call("POST", `${B}/campaigns/${xc._id}/pause`, { tok: T.MAIL });
  check("pause a waiting reminder campaign", r.status === 200 && rowOf(xc._id).status === "paused", `${r.status} ${rowOf(xc._id).status}`);
  r = await call("POST", `${B}/campaigns/${xc._id}/resume`, { tok: T.MAIL });
  check("resume", r.status === 200 && ["sending", "preparing"].includes(rowOf(xc._id).status));
  r = await call("POST", `${B}/campaigns/${xc._id}/cancel`, { tok: T.MAIL });
  check("cancel", r.status === 200 && rowOf(xc._id).status === "cancelled");
  r = await call("GET", `${B}/not-on-app/results`, { tok: T.SU });
  check("results show the status", r.json.items.find((x) => x._id === String(xc._id))?.status === "cancelled");
  r = await call("POST", `${B}/campaigns/${xc._id}/pause`, { tok: T.MEM });
  check("an admin without email.send can't pause", r.status === 403);

  wserver.close();
  finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
