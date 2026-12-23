// Admin e-mail campaigns (feat/email-campaigns): models/EmailCampaign.js, EmailCampaignSend.js, EmailSuppression.js,
// services/email/{template,unsubscribe,audience,campaignJob}.js, routes/adminEmail.routes.js, routes/emailPublic.routes.js.
//   permission email.send (engagement; growth & marketing; legacy admins have it); a student → 403; a member without
//   it → 403 when enforced
//   the template: everything escaped, **bold**, [links](https only), paragraphs, placeholders, button / image https only,
//   news → unsubscribe link, important → manage link; preview without saving
//   audience: filters (student by city / university, brands, employers, a voucher group), picked people (any role, a
//   suspended one left out), pasted addresses (checked, de-duplicated); news leaves out unsubscribed, important doesn't
//   drafts: create / edit / delete; send refuses an empty message; test → the admin's own address only
//   the job: writes the list once, sends with List-Unsubscribe headers, at most MAIL_CAMPAIGN_DAILY_LIMIT a day (then
//   waits for the next UTC day), stops on EMAIL_DEFERRED / EMAIL_QUOTA without losing a row, retries a failure 3 times,
//   a refused address fails at once, pause / resume / cancel, scheduled ones start when due, nobody gets it twice
//   unsubscribe: a signed link (a changed one is refused), the page changes nothing, the button / one-click post
//   unsubscribes, subscribe again; allowed signed out (rejectGuestWrites)
//   node tests/email-campaigns/run.js [serverDir]
const path = require("path");
const Module = require("module");

const h = require(path.join(__dirname, "..", "hiring-fixes", "harness"))(process.argv[2], {
  extraRoutes: [["/api/admin/email", "./routes/adminEmail.routes"], ["/api/email", "./routes/emailPublic.routes"]],
  models: ["EmailCampaign", "EmailCampaignSend", "EmailSuppression", "MailDay", "VoucherGroup", "University"],
});
const { reqS, call, check, oid, user, fake, coll, start, finish } = h;

// one shared mailer stub (the harness gives each require its own): records every e-mail; a test can make it fail
const mail = { sent: [], fail: null, async sendMail(m) { if (this.fail) { const f = this.fail(m); if (f) throw f; } this.sent.push(m); return { ok: true, id: `id${this.sent.length}`, provider: "test" }; }, mailProvider: () => "resend", logMailerStatus() {} };
const prevLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const resolved = (() => { try { return Module._resolveFilename(request, parent, isMain); } catch { return ""; } })();
  if (resolved.endsWith(path.join("utils", "mailer.js"))) return mail;
  return prevLoad.apply(this, arguments);
};
const err = (code, status) => Object.assign(new Error(code), { code, status });

const job = reqS("./services/email/campaignJob");
const template = reqS("./services/email/template");
const unsub = reqS("./services/email/unsubscribe");
const P = reqS("./config/adminPermissions");
const access = reqS("./services/adminAccess");
const { karachi } = reqS("./services/push/campaigns");
const { ALLOW } = reqS("./middleware/rejectGuestWrites");
const flags = reqS("./config/featureFlags");

const ADMIN = oid(); const MEMBER = oid(); const NOPERM = oid(); const STU = oid(); const SUPER = oid(); const NOTICER = oid();
process.env.SUPER_ADMIN_IDS = String(SUPER);
const UNI = oid(); const OTHER_UNI = oid();
const BRAND = oid(); const EMPLOYER = oid(); const ORGANIZER = oid(); const BANNED = oid();
const L = [oid(), oid(), oid(), oid()]; // Lahore students at UNI
const K = [oid(), oid()]; // Karachi students at OTHER_UNI
const people = [
  user(SUPER, "admin", "Admin Super", { email: "super.one@test.local" }),
  user(NOTICER, "admin", "Admin Noticer", { adminAccess: { level: "member", status: "active", permissions: ["email.send", "email.notice"] } }),
  user(ADMIN, "admin", "Admin One", { email: "admin.one@test.local" }),
  user(MEMBER, "admin", "Admin Member", { adminAccess: { level: "member", status: "active", permissions: ["email.send"] } }),
  user(NOPERM, "admin", "Admin Noperm", { adminAccess: { level: "member", status: "active", permissions: ["analytics.view"] } }),
  user(STU, "student", "Plain Student", { city: "Peshawar" }),
  ...L.map((id, i) => user(id, "student", `Stu Lahore ${i}`, { city: "Lahore", university: UNI, universityName: "Sample University" })),
  ...K.map((id, i) => user(id, "student", `Stu Karachi ${i}`, { city: "Karachi", university: OTHER_UNI, universityName: "Other University" })),
  user(BRAND, "brand", "Brand Owner", { brandName: "Sample Cafe", city: "Karachi" }),
  user(EMPLOYER, "employee", "Hiring Person", { companyName: "Sample Labs" }),
  user(ORGANIZER, "organizer", "Event Person"),
  user(BANNED, "student", "Stu Banned", { city: "Lahore", university: UNI, accountStatus: "banned" }),
];
fake.seed(coll("User"), people);
fake.seed(coll("University"), [{ _id: UNI, name: "Sample University", city: "Lahore", status: "approved" }, { _id: OTHER_UNI, name: "Other University", city: "Karachi", status: "approved" }]);
const GROUP = oid();
fake.seed(coll("VoucherGroup"), [{ _id: GROUP, name: "Top crew", kind: "manual", audience: { students: [L[0], K[0]] } }]);

const token = (id, role) => reqS("jsonwebtoken").sign({ id: String(id), role }, "test-only");
const T = { SU: token(SUPER, "admin"), NO: token(NOTICER, "admin"), A: token(ADMIN, "admin"), M: token(MEMBER, "admin"), N: token(NOPERM, "admin"), S: token(STU, "student") };
const B = "/api/admin/email";
const store = (name) => fake.STORE.get(coll(name)) || [];
const rowOf = (id) => store("EmailCampaign").find((c) => String(c._id) === String(id));
const sendsOf = (id) => store("EmailCampaignSend").filter((s) => String(s.campaign) === String(id));
const emailOf = (id) => people.find((p) => String(p._id) === String(id)).email;
const draft = (extra = {}) => ({ name: "Lahore launch", kind: "news", audience: { mode: "filters", filters: { cities: ["Lahore"] } }, subject: "{first_name}, something new", preheader: "a short line", heading: "Hello {first_name|friend}", body: "Line one with **bold**.\n\nSee [the site](https://gettdc.pk/x?a=1&b=2).", button: { label: "open tdc", url: "https://gettdc.pk" }, imageUrl: "", ...extra });
const noSleep = async () => {};
const tick = (o = {}) => job.tick({ sleep: noSleep, send: (m) => mail.sendMail(m), ...o });
const runUntilIdle = async (o = {}) => { const out = []; for (let i = 0; i < 30; i += 1) { const r = await tick(o); out.push(r); if (r.idle || r.waiting || r.finished) break; } return out; };

(async () => {
  const server = start();

  console.log("── permission");
  const perm = P.PERMISSIONS.find((p) => p.key === "email.send");
  check("email.send is a permission (engagement)", !!perm && perm.group === "engagement");
  check("growth & marketing template has it", P.TEMPLATES.find((t) => t.id === "growth_marketing").permissions.includes("email.send"));
  const u = (id) => store("User").find((x) => String(x._id) === String(id));
  check("a legacy admin has it; a member given it has it; a member without it doesn't", access.has(u(ADMIN), "email.send") && access.has(u(MEMBER), "email.send") && !access.has(u(NOPERM), "email.send"));
  let r = await call("GET", `${B}/campaigns`, { tok: T.S });
  check("a student → 403", r.status === 403, String(r.status));
  process.env.FLAG_ADMIN_RBAC_ENFORCE = "on";
  r = await call("GET", `${B}/campaigns`, { tok: T.N });
  check("enforced: a member without email.send → 403 ADMIN_PERMISSION_REQUIRED", r.status === 403 && r.json?.permission === "email.send", `${r.status} ${JSON.stringify(r.json)}`);
  r = await call("GET", `${B}/campaigns`, { tok: T.M });
  check("enforced: a member with email.send → 200", r.status === 200, String(r.status));
  delete process.env.FLAG_ADMIN_RBAC_ENFORCE;
  check("the job is listed (JOB_EMAIL_CAMPAIGNS)", typeof flags.jobEnabled("emailCampaigns") === "boolean");

  console.log("── template");
  for (const [what, body, re] of [
    ["an unknown placeholder", { subject: "hi {last_name}" }, /unknown placeholder/],
    ["a stray brace", { body: "50% {off" }, /placeholder is written/],
    ["an http button link", { button: { label: "go", url: "http://x.com" } }, /https/],
    ["a javascript: button link", { button: { label: "go", url: "javascript:alert(1)" } }, /https/],
    ["a button link with no text", { button: { label: "", url: "https://x.com" } }, /button a text/],
    ["an image that isn't https", { imageUrl: "data:image/png;base64,AAAA" }, /image link/],
    ["a subject over 120", { subject: "x".repeat(121) }, /subject is 121/],
  ]) {
    let m = "";
    try { template.checkContent({ subject: "s", heading: "h", body: "b", ...body }, { forSend: true }); } catch (e) { m = e.message; }
    check(`refused: ${what}`, re.test(m), m);
  }
  let m = ""; try { template.checkContent({ subject: "", heading: "", body: "" }, { forSend: true }); } catch (e) { m = e.message; }
  check("to send: a subject is needed (a draft may be empty)", /subject/.test(m) && template.checkContent({}).subject === "");
  const evil = template.checkContent({ subject: "<b>x</b>", heading: "<img src=x onerror=alert(1)>", body: "<script>alert(1)</script>\n[click](javascript:alert(1)) [ok](https://gettdc.pk/a?b=1&c=2) **strong** <a href=\"https://evil\">x</a>" });
  const out = template.render({ ...evil, kind: "news" }, { name: "Ayesha Khan" }, { unsubscribeUrl: "https://srv.example/u/1" });
  check("escaped: no script, no raw tag from the admin", !/<script|<img src=x|<a href="https:\/\/evil/i.test(out.html) && /&lt;script&gt;/.test(out.html), out.html.slice(0, 200));
  check("a javascript: link stays text; an https link is a link (& kept once)", !/href="javascript/i.test(out.html) && out.html.includes('href="https://gettdc.pk/a?b=1&amp;c=2"'));
  check("**bold** → <strong>", out.html.includes("<strong>strong</strong>"));
  const nice = template.render({ ...template.checkContent(draft()), kind: "news" }, { name: "Ayesha Khan" }, { unsubscribeUrl: "https://srv.example/u/1" });
  check("placeholders filled: subject, heading", nice.subject === "Ayesha, something new" && nice.html.includes("Hello Ayesha"));
  check("fallback for no name", template.render({ ...template.checkContent(draft()), kind: "news" }, {}, {}).html.includes("Hello friend"));
  check("paragraphs and the button", (nice.html.match(/<p style/g) || []).length === 2 && nice.html.includes('href="https://gettdc.pk"') && nice.html.includes("open tdc"));
  check("news: unsubscribe link in the html and the text", nice.html.includes("https://srv.example/u/1") && /unsubscribe/.test(nice.html) && nice.text.includes("Unsubscribe: https://srv.example/u/1"));
  const imp = template.render({ ...template.checkContent(draft()), kind: "important" }, {}, { manageUrl: "https://srv.example/u/2" });
  check("important: manage link, says it's an account notice", imp.html.includes("manage e-mails") && /important notice/.test(imp.html) && !/>unsubscribe</.test(imp.html));
  r = await call("POST", `${B}/campaigns/preview`, { tok: T.A, body: draft() });
  check("preview: rendered for a sample person, no problem", r.status === 200 && r.json.subject === "Ayesha, something new" && r.json.problem === null && r.json.html.includes("tdc"), JSON.stringify(r.json).slice(0, 160));
  r = await call("POST", `${B}/campaigns/preview`, { tok: T.A, body: draft({ subject: "" }) });
  check("preview: a missing subject is the problem (still 200)", r.status === 200 && /subject/.test(r.json.problem || ""));
  check("nothing saved by preview", store("EmailCampaign").length === 0);

  console.log("── audience");
  const count = async (audience, kind = "news") => (await call("POST", `${B}/audience/count`, { tok: T.A, body: { audience, kind } })).json;
  let c = await count({ mode: "filters", filters: { cities: ["Lahore"] } });
  check("Lahore students: 4 (the banned one left out)", c.total === 4 && c.sendable === 4 && c.dailyLimit === 50 && c.days === 1, JSON.stringify(c));
  c = await count({ mode: "filters", filters: { universityIds: [String(OTHER_UNI)] } });
  check("one university: 2", c.total === 2, JSON.stringify(c));
  c = await count({ mode: "filters", filters: { userTypes: ["brand", "employee"] } });
  check("brands and employers: 2", c.total === 2, JSON.stringify(c));
  c = await count({ mode: "filters", filters: { userTypes: ["organizer"] } });
  check("organizers: 1", c.total === 1, JSON.stringify(c));
  c = await count({ mode: "filters", filters: { includeGroupIds: [String(GROUP)] } });
  check("a voucher group (a group of students): 2", c.total === 2, JSON.stringify(c));
  c = await count({ mode: "people", userIds: [String(BRAND), String(EMPLOYER), String(L[1]), String(BANNED), String(BANNED)] });
  check("picked people: 3 (the banned one left out, the repeat once)", c.total === 3, JSON.stringify(c));
  c = await count({ mode: "emails", emails: "a@x.com, B@X.com\nb@x.com; c@y.org" });
  check("pasted: de-duplicated, any case", c.total === 3 && c.sendable === 3, JSON.stringify(c));
  r = await call("POST", `${B}/audience/count`, { tok: T.A, body: { audience: { mode: "emails", emails: "a@x.com, not-an-email" } } });
  check("a bad pasted address → 400 naming it", r.status === 400 && /not-an-email/.test(r.json.message), JSON.stringify(r.json));
  r = await call("POST", `${B}/audience/count`, { tok: T.A, body: { audience: { mode: "filters", filters: { userTypes: ["admin"] } } } });
  check("admins can't be a user type → 400", r.status === 400, String(r.status));
  r = await call("POST", `${B}/audience/count`, { tok: T.A, body: { audience: { mode: "filters", filters: { excludePushedToday: true } } } });
  check("a push-only filter → 400", r.status === 400, String(r.status));
  r = await call("POST", `${B}/audience/count`, { tok: T.A, body: { audience: { mode: "filters", filters: { citiez: ["Lahore"] } } } });
  check("a typo'd filter → 400 (never widens the audience)", r.status === 400, String(r.status));
  await unsub.suppress(emailOf(L[3]));
  c = await count({ mode: "filters", filters: { cities: ["Lahore"] } });
  const ci = await count({ mode: "filters", filters: { cities: ["Lahore"] } }, "important");
  check("news leaves out the unsubscribed; important doesn't", c.unsubscribed === 1 && c.sendable === 3 && ci.unsubscribed === 0 && ci.sendable === 4, JSON.stringify([c, ci]));
  r = await call("GET", `${B}/people?q=sample`, { tok: T.A });
  check("people search: brand and employer by their business name", r.status === 200 && r.json.items.some((x) => x.label === "Sample Cafe" && x.role === "brand") && r.json.items.some((x) => x.label === "Sample Labs" && x.role === "employee"), JSON.stringify(r.json));
  r = await call("GET", `${B}/people?q=Stu&role=student`, { tok: T.A });
  check("people search by role: students only, never banned", r.status === 200 && r.json.items.length === 7 && r.json.items.every((x) => x.role === "student"), String(r.json?.items?.length));
  r = await call("GET", `${B}/people?q=(.*)`, { tok: T.A });
  check("a regex in the search is plain text", r.status === 200 && r.json.items.length === 0);
  r = await call("GET", `${B}/groups`, { tok: T.A });
  check("groups: name and size", r.status === 200 && r.json.items[0].name === "Top crew" && r.json.items[0].size === 2);

  console.log("── drafts");
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "" }) });
  check("a name is needed", r.status === 400, String(r.status));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ kind: "spam" }) });
  check("kind news / important only", r.status === 400, String(r.status));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ replyTo: "nope" }) });
  check("a bad reply-to → 400", r.status === 400);
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ audience: { mode: "filters", filters: { includeGroupIds: [String(oid())] } } }) });
  check("a group that doesn't exist → 400", r.status === 400, String(r.status));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ subject: "", body: "" }) });
  check("an empty draft is fine", r.status === 201 && r.json.status === "draft", JSON.stringify(r.json).slice(0, 200));
  const empty = r.json._id;
  r = await call("POST", `${B}/campaigns/${empty}/send`, { tok: T.A, body: {} });
  check("…but it can't be sent", r.status === 400 && /subject/.test(r.json.message), JSON.stringify(r.json));
  r = await call("PUT", `${B}/campaigns/${empty}`, { tok: T.A, body: { name: "renamed" } });
  check("edit a draft", r.status === 200 && r.json.name === "renamed" && r.json.subject === "");
  r = await call("DELETE", `${B}/campaigns/${empty}`, { tok: T.A });
  check("delete a draft", r.status === 200 && !rowOf(empty));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ audience: { mode: "people", userIds: [String(BRAND), String(EMPLOYER)] } }) });
  const picked = r.json._id;
  r = await call("GET", `${B}/campaigns/${picked}`, { tok: T.A });
  check("a people campaign shows the picked accounts' labels", r.status === 200 && r.json.people.map((p) => p.label).sort().join() === "Sample Cafe,Sample Labs", JSON.stringify(r.json.people));

  console.log("── test send");
  mail.sent = [];
  r = await call("POST", `${B}/campaigns/${picked}/test`, { tok: T.A });
  check("test: to the admin's own address only, [test] subject", r.status === 200 && mail.sent.length === 1 && mail.sent[0].to === "admin.one@test.local" && /^\[test\] /.test(mail.sent[0].subject) && mail.sent[0].kind === "campaign_test", JSON.stringify(mail.sent.map((x) => x.to)));
  mail.fail = () => err("EMAIL_DEFERRED");
  r = await call("POST", `${B}/campaigns/${picked}/test`, { tok: T.A });
  check("test: today's e-mails used up → 409 with a plain reason", r.status === 409 && /used up/.test(r.json.message), JSON.stringify(r.json));
  mail.fail = () => new Error("No email provider configured (set RESEND_API_KEY)");
  r = await call("POST", `${B}/campaigns/${picked}/test`, { tok: T.A });
  check("test: no provider → 409 'isn't set up'", r.status === 409 && /set up/.test(r.json.message), JSON.stringify(r.json));
  mail.fail = null;

  console.log("── send (filters, news)");
  mail.sent = [];
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft() });
  const lahore = r.json._id;
  r = await call("POST", `${B}/campaigns/${lahore}/send`, { tok: T.A, body: {} });
  check("send now → preparing, with the count", r.status === 200 && r.json.status === "preparing" && r.json.count.sendable === 3, JSON.stringify(r.json).slice(0, 200));
  r = await call("POST", `${B}/campaigns/${lahore}/send`, { tok: T.A, body: {} });
  check("sending twice → 409", r.status === 409, String(r.status));
  r = await call("PUT", `${B}/campaigns/${lahore}`, { tok: T.A, body: { name: "x" } });
  check("no edit once it started → 409", r.status === 409);
  r = await call("DELETE", `${B}/campaigns/${lahore}`, { tok: T.A });
  check("no delete once it started → 409", r.status === 409);
  let runs = await runUntilIdle();
  let row = rowOf(lahore);
  check("the list: 3 rows, 1 skipped as unsubscribed", sendsOf(lahore).length === 3 && row.counts.recipients === 3 && row.counts.skipped.unsubscribed === 1, JSON.stringify(row.counts));
  check("sent: 3 e-mails, status sent", row.status === "sent" && row.counts.sent === 3 && mail.sent.length === 3 && sendsOf(lahore).every((s) => s.status === "sent"), JSON.stringify(runs));
  const targets = mail.sent.map((x) => x.to).sort();
  check("to the 3 Lahore students (not unsubscribed, not banned, not Karachi)", targets.join() === [L[0], L[1], L[2]].map(emailOf).sort().join(), targets.join());
  const one = mail.sent[0];
  check("kind campaign, normal priority, personalised", one.kind === "campaign" && !one.priority && /^Stu, something new$/.test(one.subject), one.subject);
  const link = /<(https:[^>]+)>/.exec(one.headers?.["List-Unsubscribe"] || "")?.[1] || "";
  check("List-Unsubscribe + one-click headers, the link is this person's", one.headers["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click" && unsub.read(link.split("/").pop()) === one.to && one.html.includes(link), JSON.stringify(one.headers));
  r = await call("GET", `${B}/campaigns/${lahore}/results`, { tok: T.A });
  check("results: counts, 100% done, nothing queued", r.status === 200 && r.json.sent === 3 && r.json.queued === 0 && r.json.done === 100 && r.json.skippedTotal === 1, JSON.stringify(r.json));
  check("results carry no address", !/@test\.local/.test(JSON.stringify(r.json)));

  console.log("── recipients (feat/email-campaigns-redesign: read only, 50 a page)");
  const BIG = oid();
  fake.seed(coll("EmailCampaign"), [{ _id: BIG, name: "Big list", kind: "news", status: "sent", audience: { mode: "emails", emails: [] }, counts: { recipients: 120, sent: 100, failed: 0, skipped: { unsubscribed: 20 } }, createdAt: new Date() }]);
  const bigRows = Array.from({ length: 120 }, (_, i) => ({ _id: oid(), campaign: BIG, email: `r${i}@example.org`, firstName: "Secret", university: "Hidden U", city: "Lahore", status: i < 100 ? "sent" : "skipped", reason: i < 100 ? "" : "unsubscribed", providerId: `pid${i}`, tries: 1, sentAt: i < 100 ? new Date(Date.UTC(2026, 11, 20, 10, 0, i % 60)) : null, createdAt: new Date(Date.UTC(2026, 11, 20, 9)) }));
  fake.seed(coll("EmailCampaignSend"), bigRows);
  const RB = `${B}/campaigns/${BIG}/recipients`;
  r = await call("GET", RB, { tok: T.S });
  check("recipients: a student → 403", r.status === 403, String(r.status));
  process.env.FLAG_ADMIN_RBAC_ENFORCE = "on";
  r = await call("GET", RB, { tok: T.N });
  check("recipients, enforced: a member without email.send → 403 ADMIN_PERMISSION_REQUIRED", r.status === 403 && r.json?.permission === "email.send", `${r.status} ${JSON.stringify(r.json)}`);
  r = await call("GET", RB, { tok: T.M });
  check("recipients, enforced: a member with email.send → 200", r.status === 200, String(r.status));
  delete process.env.FLAG_ADMIN_RBAC_ENFORCE;
  check("recipients need the same permission as viewing a campaign", access.has(u(MEMBER), "email.send"));
  r = await call("GET", RB, { tok: T.A });
  check("page 1: 50 rows, total 120, 3 pages", r.status === 200 && r.json.items.length === 50 && r.json.total === 120 && r.json.pages === 3 && r.json.page === 1 && r.json.limit === 50, JSON.stringify({ ...r.json, items: r.json.items?.length }));
  check("only address, status, skip reason and time (no name, university, provider id)", r.json.items.every((x) => Object.keys(x).sort().join() === "at,email,reason,status") && !/Secret|Hidden U|pid\d/.test(JSON.stringify(r.json)));
  const p1 = r.json.items.map((x) => x.email);
  r = await call("GET", `${RB}?limit=500`, { tok: T.A });
  check("limit is capped at 50", r.status === 200 && r.json.items.length === 50 && r.json.limit === 50 && r.json.pages === 3, String(r.json.items?.length));
  r = await call("GET", `${RB}?page=2&limit=50`, { tok: T.A });
  check("page 2: the next 50, none from page 1", r.json.items.length === 50 && r.json.page === 2 && !r.json.items.some((x) => p1.includes(x.email)));
  r = await call("GET", `${RB}?page=3`, { tok: T.A });
  check("page 3: the last 20", r.json.items.length === 20 && r.json.page === 3);
  r = await call("GET", `${RB}?page=9`, { tok: T.A });
  check("past the end: empty, total still 120", r.status === 200 && r.json.items.length === 0 && r.json.total === 120);
  r = await call("GET", `${RB}?limit=10&page=2`, { tok: T.A });
  check("a smaller page: 10 rows, 12 pages", r.json.items.length === 10 && r.json.pages === 12);
  r = await call("GET", `${RB}?page=abc&limit=-4`, { tok: T.A });
  check("nonsense page / limit → page 1, at least 1 row a page", r.status === 200 && r.json.page === 1 && r.json.limit === 1 && r.json.items.length === 1);
  r = await call("GET", `${RB}?status=skipped`, { tok: T.A });
  check("status=skipped: 20, each with its reason", r.json.total === 20 && r.json.items.every((x) => x.status === "skipped" && x.reason === "unsubscribed"));
  r = await call("GET", `${RB}?status=sent&limit=5`, { tok: T.A });
  check("status=sent: 100, no reason, the time sent", r.json.total === 100 && r.json.items.every((x) => x.status === "sent" && x.reason === "" && x.at));
  r = await call("GET", `${RB}?status=opened`, { tok: T.A });
  check("an unknown status → 400", r.status === 400, String(r.status));
  r = await call("GET", `${RB}?q=R11`, { tok: T.A });
  check("search by address (case ignored): r11, r110…r119", r.json.total === 11 && r.json.items.every((x) => x.email.includes("r11")), String(r.json.total));
  r = await call("GET", `${RB}?q=${encodeURIComponent("r.+")}`, { tok: T.A });
  check("search is plain text, not a pattern", r.status === 200 && r.json.total === 0, String(r.json.total));
  r = await call("GET", `${B}/campaigns/${oid()}/recipients`, { tok: T.A });
  check("an unknown campaign → 404", r.status === 404, String(r.status));
  r = await call("GET", `${B}/campaigns/not-an-id/recipients`, { tok: T.A });
  check("a bad id → 400 INVALID_ID (fix/api-hardening: one id check)", r.status === 400 && r.json?.code === "INVALID_ID", String(r.status));
  const before = store("EmailCampaignSend").length;
  check("reading changes nothing", store("EmailCampaignSend").length === before && store("EmailCampaignSend").filter((s) => String(s.campaign) === String(BIG)).length === 120);
  await tick();
  check("the job again: nobody gets it twice", mail.sent.length === 3);

  console.log("── important notice: email.notice, a reason, the typed confirm");
  check("email.notice: a permission; super has it, a legacy admin doesn't, a member given it does; core team doesn't",
    P.KEYS.includes("email.notice") && access.has(u(SUPER), "email.notice") && !access.has(u(ADMIN), "email.notice") && access.has(u(NOTICER), "email.notice")
    && !P.TEMPLATES.find((t) => t.id === "core_team").permissions.includes("email.notice") && !P.TEMPLATES.find((t) => t.id === "growth_marketing").permissions.includes("email.notice"));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ kind: "important", name: "Policy" }) });
  check("a legacy admin can't make an important notice → 403 email.notice", r.status === 403 && r.json.permission === "email.notice", JSON.stringify(r.json));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Will be important" }) });
  const sneaky = r.json._id;
  r = await call("PUT", `${B}/campaigns/${sneaky}`, { tok: T.A, body: { kind: "important" } });
  check("…nor turn a news draft into one", r.status === 403 && rowOf(sneaky).kind === "news", String(r.status));
  mail.sent = [];
  r = await call("POST", `${B}/campaigns`, { tok: T.SU, body: draft({ kind: "important", name: "Policy", noticeReason: "too short" }) });
  const policy = r.json._id;
  check("a super admin can; the reason is kept", r.status === 201 && r.json.noticeReason === "too short" && String(rowOf(policy).notice.by) === String(SUPER), JSON.stringify(r.json).slice(0, 160));
  r = await call("POST", `${B}/campaigns/${policy}/send`, { tok: T.SU, body: { confirm: "send to unsubscribed" } });
  check("send: a reason under 15 characters → 400", r.status === 400 && /at least 15/.test(r.json.message), JSON.stringify(r.json));
  await call("PUT", `${B}/campaigns/${policy}`, { tok: T.SU, body: { noticeReason: "Privacy policy changes on 1 January" } });
  r = await call("POST", `${B}/campaigns/${policy}/send`, { tok: T.SU, body: {} });
  check("send: without the typed confirm → 400", r.status === 400 && /send to unsubscribed/.test(r.json.message), JSON.stringify(r.json));
  r = await call("POST", `${B}/campaigns/${policy}/send`, { tok: T.A, body: { confirm: "send to unsubscribed" } });
  check("send: a legacy admin → 403", r.status === 403, String(r.status));
  r = await call("POST", `${B}/campaigns/${policy}/send`, { tok: T.SU, body: { confirm: "Send to unsubscribed" } });
  check("send: super admin, reason and confirm → started", r.status === 200 && r.json.status === "preparing", JSON.stringify(r.json).slice(0, 160));
  const logRow = store("AdminActionLog").find((x) => x.action === "email.notice.send" && x.targetId === String(policy));
  check("the admin log: who, which, why, how many", !!logRow && String(logRow.admin) === String(SUPER) && logRow.reason === "Privacy policy changes on 1 January" && logRow.after?.sendable === 4, JSON.stringify(logRow || {}).slice(0, 200));
  await runUntilIdle();
  r = await call("POST", `${B}/campaigns`, { tok: T.NO, body: draft({ kind: "important", name: "Member notice", noticeReason: "Security notice about sign-in codes" }) });
  check("a member given email.notice can make one", r.status === 201, String(r.status));
  check("important: all 4 Lahore students, no List-Unsubscribe", mail.sent.length === 4 && mail.sent.every((x) => !x.headers["List-Unsubscribe"]) && rowOf(policy).status === "sent", String(mail.sent.length));

  console.log("── pasted addresses that aren't tdc accounts");
  c = await count({ mode: "emails", emails: [emailOf(L[0]), "stranger@example.org", "other@example.org"] });
  check("the count says how many aren't accounts", c.nonAccounts === 2 && c.total === 3, JSON.stringify(c));
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "No consent", audience: { mode: "emails", emails: [emailOf(L[0]), "stranger@example.org"] } }) });
  const noConsent = r.json._id;
  check("saved without the tick", r.status === 201 && r.json.consentConfirmed === false);
  r = await call("POST", `${B}/campaigns/${noConsent}/send`, { tok: T.A, body: {} });
  check("news to a non-account without the tick → 400, plain words", r.status === 400 && /1 of these addresses isn't a tdc account/.test(r.json.message) && /agreed to get e-mails from tdc/.test(r.json.message), JSON.stringify(r.json));
  r = await call("PUT", `${B}/campaigns/${noConsent}`, { tok: T.A, body: { consentConfirmed: true } });
  check("the tick is kept, with who ticked it", r.json.consentConfirmed === true && String(rowOf(noConsent).consent.by) === String(ADMIN));
  r = await call("POST", `${B}/campaigns/${noConsent}/send`, { tok: T.A, body: {} });
  check("…then it can be sent", r.status === 200, JSON.stringify(r.json).slice(0, 120));
  await call("POST", `${B}/campaigns/${noConsent}/cancel`, { tok: T.A });
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Accounts only", audience: { mode: "emails", emails: [emailOf(L[0]), emailOf(L[1])] } }) });
  const accountsOnly = r.json._id;
  r = await call("POST", `${B}/campaigns/${accountsOnly}/send`, { tok: T.A, body: {} });
  check("pasted addresses that are all accounts: no tick needed", r.status === 200, JSON.stringify(r.json).slice(0, 120));
  await call("POST", `${B}/campaigns/${accountsOnly}/cancel`, { tok: T.A });

  console.log("── pasted addresses, daily limit, provider trouble");
  const many = Array.from({ length: 8 }, (_, i) => `person${i}@example.org`);
  process.env.MAIL_CAMPAIGN_DAILY_LIMIT = "5";
  mail.sent = [];
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Pasted", consentConfirmed: true, audience: { mode: "emails", emails: many.join("\n") } }) });
  const pasted = r.json._id;
  await call("POST", `${B}/campaigns/${pasted}/send`, { tok: T.A, body: {} });
  // the mailer counts campaign e-mails in MailDay.campaign; the stub doesn't, so the test does
  const today = () => new Date().toISOString().slice(0, 10);
  const day = () => store("MailDay").find((d) => d._id === today());
  const realSend = (m) => mail.sendMail(m).then(async (x) => { await reqS("./models/MailDay").updateOne({ _id: today() }, { $inc: { sent: 1, campaign: 1 } }, { upsert: true }); return x; });
  fake.STORE.set(coll("MailDay"), []);
  runs = await runUntilIdle({ send: realSend });
  row = rowOf(pasted);
  check("the daily limit: 5 sent today, then it waits for the next UTC day", mail.sent.length === 5 && row.status === "sending" && row.waitReason === "campaign_limit" && +row.waitUntil === +job.nextUtcDay(new Date()), JSON.stringify({ n: mail.sent.length, s: row.status, w: row.waitReason }));
  r = await call("GET", `${B}/campaigns/${pasted}`, { tok: T.A });
  check("the portal is told why it waits", /tomorrow/.test(r.json.waitLabel), r.json.waitLabel);
  r = await tick({ send: realSend });
  check("before then: the job leaves it alone", r.idle === "nothing_to_send" && mail.sent.length === 5, JSON.stringify(r));
  const tomorrow = new Date(+job.nextUtcDay(new Date()) + 60 * 1000);
  fake.STORE.set(coll("MailDay"), []); // a new UTC day
  mail.fail = (x) => (x.to === many[5] ? err("EMAIL_DEFERRED") : null);
  r = await tick({ now: tomorrow, send: realSend });
  row = rowOf(pasted);
  check("EMAIL_DEFERRED (the codes' reserve): stops, waits, the e-mail stays queued", r.waiting?.reason === "shared_reserve" && sendsOf(pasted).filter((s) => s.status === "queued").length === 3, JSON.stringify(r));
  mail.fail = (x) => (x.to === many[5] ? err("EMAIL_QUOTA", 429) : null);
  r = await tick({ now: new Date(+row.waitUntil + 1000), send: realSend });
  check("EMAIL_QUOTA: waits an hour, still queued", r.waiting?.reason === "provider_quota" && sendsOf(pasted).filter((s) => s.status === "queued").length === 3, JSON.stringify(r));
  let tries = 0;
  mail.fail = (x) => (x.to === many[5] ? (tries += 1, err("EMAIL_FAILED", 500)) : x.to === many[6] ? err("EMAIL_FAILED", 422) : null);
  let when = new Date(+rowOf(pasted).waitUntil + 1000);
  for (let i = 0; i < 4 && rowOf(pasted).status === "sending"; i += 1) { await tick({ now: when, send: realSend }); when = new Date(+when + 60 * 1000); }
  const st = Object.fromEntries(sendsOf(pasted).map((s) => [s.email, s.status]));
  check("a server error: tried 3 times, then failed", st[many[5]] === "failed" && tries === 3, JSON.stringify({ tries, s: st[many[5]] }));
  check("a refused address (422): failed at once", st[many[6]] === "failed" && sendsOf(pasted).find((s) => s.email === many[6]).tries === 1);
  row = rowOf(pasted);
  check("the rest sent; finished: sent 6, failed 2", row.status === "sent" && row.counts.sent === 6 && row.counts.failed === 2, JSON.stringify({ s: row.status, c: row.counts }));
  mail.fail = null;
  delete process.env.MAIL_CAMPAIGN_DAILY_LIMIT;

  console.log("── no provider set up");
  mail.sent = [];
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "No provider", consentConfirmed: true, audience: { mode: "emails", emails: ["np@example.org"] } }) });
  const np = r.json._id;
  await call("POST", `${B}/campaigns/${np}/send`, { tok: T.A, body: {} });
  mail.fail = () => new Error("No email provider configured (set RESEND_API_KEY)");
  await runUntilIdle();
  row = rowOf(np);
  check("waits an hour with the reason; the e-mail stays queued", row.waitReason === "provider_error" && /provider/.test(row.lastError) && sendsOf(np)[0].status === "queued", JSON.stringify({ w: row.waitReason, e: row.lastError }));
  mail.fail = null;
  await runUntilIdle({ now: new Date(Date.now() + 2 * 3600 * 1000) });
  check("…and goes once it is set up", rowOf(np).status === "sent" && mail.sent.length === 1);

  console.log("── pause / resume / cancel / schedule");
  mail.sent = [];
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Pause me", consentConfirmed: true, audience: { mode: "emails", emails: ["p1@example.org", "p2@example.org"] } }) });
  const pz = r.json._id;
  await call("POST", `${B}/campaigns/${pz}/send`, { tok: T.A, body: {} });
  r = await call("POST", `${B}/campaigns/${pz}/pause`, { tok: T.A });
  check("pause while preparing", r.status === 200 && r.json.status === "paused");
  await runUntilIdle();
  check("paused: nothing sent", mail.sent.length === 0);
  r = await call("POST", `${B}/campaigns/${pz}/resume`, { tok: T.A });
  check("resume → back to preparing (the list wasn't written)", r.status === 200 && r.json.status === "preparing", r.json?.status);
  await runUntilIdle();
  check("then sent", rowOf(pz).status === "sent" && mail.sent.length === 2);
  r = await call("POST", `${B}/campaigns/${pz}/cancel`, { tok: T.A });
  check("cancel after it was sent → 409", r.status === 409);

  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Cancel me", consentConfirmed: true, audience: { mode: "emails", emails: ["c1@example.org"] } }) });
  const cx = r.json._id;
  await call("POST", `${B}/campaigns/${cx}/send`, { tok: T.A, body: {} });
  r = await call("POST", `${B}/campaigns/${cx}/cancel`, { tok: T.A });
  mail.sent = [];
  await runUntilIdle();
  check("cancelled: never sent", r.json.status === "cancelled" && mail.sent.length === 0 && rowOf(cx).status === "cancelled");

  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Later", consentConfirmed: true, audience: { mode: "emails", emails: ["s1@example.org"] } }) });
  const later = r.json._id;
  r = await call("POST", `${B}/campaigns/${later}/send`, { tok: T.A, body: { scheduleAt: "2020-01-01T10:00" } });
  check("a time in the past → 400", r.status === 400 && /passed/.test(r.json.message));
  const at = new Date(Date.now() + 3 * 3600 * 1000);
  r = await call("POST", `${B}/campaigns/${later}/send`, { tok: T.A, body: { scheduleAt: karachi(at).replace(" ", "T") } });
  check("scheduled, shown in Karachi time", r.status === 200 && r.json.status === "scheduled" && r.json.scheduleAtKarachi === karachi(at), JSON.stringify(r.json).slice(0, 200));
  mail.sent = [];
  await runUntilIdle();
  check("not before its time", rowOf(later).status === "scheduled" && mail.sent.length === 0);
  r = await call("PUT", `${B}/campaigns/${later}`, { tok: T.A, body: { subject: "changed {first_name}" } });
  check("an edit of a scheduled one puts it back to draft", r.status === 200 && r.json.status === "draft" && r.json.scheduleAt === null);
  await call("POST", `${B}/campaigns/${later}/send`, { tok: T.A, body: { scheduleAt: karachi(at).replace(" ", "T") } });
  await runUntilIdle({ now: new Date(+at + 60 * 1000) });
  check("starts when due and sends (pasted address: the fallback name)", rowOf(later).status === "sent" && mail.sent.length === 1 && mail.sent[0].subject === "changed there", mail.sent[0]?.subject);

  console.log("── status");
  r = await call("GET", `${B}/status`, { tok: T.A });
  check("status: provider name only, limits, counts", r.status === 200 && r.json.provider === "resend" && r.json.campaignLimit === 50 && r.json.dailyLimit === 100 && r.json.criticalReserve === 30 && typeof r.json.queued === "number" && r.json.linksReady === true, JSON.stringify(r.json));
  check("status: no key or secret", !/re_|key|secret/i.test(Object.values(r.json).join(" ")));

  console.log("── footer and the unsubscribe secret");
  check("footer: tdc · The Deft Crew, Karachi, Pakistan · hello@gettdc.pk, then the link", nice.html.includes("tdc · The Deft Crew, Karachi, Pakistan · hello@gettdc.pk · <a href=\"https://srv.example/u/1\"") && nice.text.includes("tdc · The Deft Crew, Karachi, Pakistan · hello@gettdc.pk"));
  {
    const jwtToken = unsub.token("old@example.org"); // UNSUBSCRIBE_SECRET unset: signed with JWT_SECRET
    check("unset: a startup warning", /UNSUBSCRIBE_SECRET is not set/.test(unsub.secretWarning() || ""));
    process.env.UNSUBSCRIBE_SECRET = "a-separate-test-secret";
    const ownToken = unsub.token("old@example.org");
    check("set: no warning; new links use it", unsub.secretWarning() === null && ownToken !== jwtToken && unsub.read(ownToken) === "old@example.org");
    check("an old link (JWT_SECRET) still works", unsub.read(jwtToken) === "old@example.org");
    const jwt = process.env.JWT_SECRET; process.env.JWT_SECRET = "another";
    check("a link signed with any other secret is refused", unsub.read(jwtToken) === null && unsub.read(ownToken) === "old@example.org");
    process.env.JWT_SECRET = jwt; delete process.env.UNSUBSCRIBE_SECRET;
  }

  console.log("── unsubscribe link");
  const victim = "person0@example.org";
  const tk = unsub.token(victim);
  check("ALLOW: the unsubscribe posts are public on purpose", ALLOW.some(([mm, re]) => mm === "POST" && re.test(`/email/unsubscribe/${tk}`)) && ALLOW.some(([mm, re]) => mm === "POST" && re.test(`/email/unsubscribe/${tk}/resubscribe`)) && !ALLOW.some(([mm, re]) => mm === "POST" && re.test("/email/unsubscribe/abc/other")));
  r = await call("GET", `/api/email/unsubscribe/${tk}`);
  check("the page: a button, the address masked, nothing changed yet", r.status === 200 && /<form method="post">/.test(r.text) && /pe•+@example\.org/.test(r.text) && !r.text.includes(victim) && !(await unsub.isSuppressed(victim)), r.text.slice(0, 300));
  const forged = unsub.token("other@example.org").split(".")[0] + "." + tk.split(".")[1];
  r = await call("POST", `/api/email/unsubscribe/${forged}`);
  check("a link for another address with this signature → refused", r.status === 400 && !(await unsub.isSuppressed("other@example.org")));
  r = await call("POST", `/api/email/unsubscribe/${tk}`, { raw: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
  check("one-click post: unsubscribed", r.status === 200 && (await unsub.isSuppressed(victim)) && store("EmailSuppression").find((s) => s._id === victim)?.source === "one_click", r.text.slice(0, 200));
  r = await call("GET", `/api/email/unsubscribe/${tk}`);
  check("the page again: 'you're unsubscribed', with subscribe again", /you&#39;re unsubscribed/.test(r.text) && /resubscribe/.test(r.text));
  check("the page (redesign): tdc wordmark, centred card, a clear success state, changed your mind link", /class="logo"/.test(r.text) && /class="icon ok"/.test(r.text) && /changed your mind\? resubscribe/.test(r.text) && /<meta name="viewport"/.test(r.text) && !/style="/.test(r.text));
  r = await call("POST", `/api/email/unsubscribe/${tk}/resubscribe`);
  check("subscribe again", r.status === 200 && !(await unsub.isSuppressed(victim)));
  r = await call("POST", `/api/email/unsubscribe/${tk}`);
  check("the page's button post: unsubscribed (source link)", r.status === 200 && store("EmailSuppression").find((s) => s._id === victim)?.source === "link");

  console.log("── unsubscribed after the list was made");
  mail.sent = [];
  r = await call("POST", `${B}/campaigns`, { tok: T.A, body: draft({ name: "Late unsub", consentConfirmed: true, audience: { mode: "emails", emails: ["late@example.org", "stay@example.org"] } }) });
  const late = r.json._id;
  await call("POST", `${B}/campaigns/${late}/send`, { tok: T.A, body: {} });
  await job._test.prepare(rowOf(late), new Date());
  await unsub.suppress("late@example.org");
  await runUntilIdle();
  check("skipped, not sent", mail.sent.map((x) => x.to).join() === "stay@example.org" && sendsOf(late).find((s) => s.email === "late@example.org").status === "skipped" && rowOf(late).counts.skipped.unsubscribed === 1, JSON.stringify(mail.sent.map((x) => x.to)));

  console.log("── list view");
  r = await call("GET", `${B}/campaigns`, { tok: T.A });
  const pastedRow = r.json.items.find((x) => String(x._id) === String(pasted));
  check("the list doesn't carry pasted addresses, only how many", r.status === 200 && pastedRow.audience.size === 8 && !("emails" in pastedRow.audience) && !/example\.org/.test(JSON.stringify(r.json)), JSON.stringify(pastedRow.audience));

  finish(server);
})();
