// fix/api-hardening (audit 23 Dec): one ObjectId check (400), page sizes, escaped user regexes, the e-mail campaign
// row claim, no literal secret fallbacks, no e-mails / phones in logs, chat upload types and size.
// In memory (tests/hiring-fixes/harness: fake-mongo, no network, no database).
//   node tests/api-hardening/run.js [serverDir]
const path = require("path");
const fs = require("fs");
const http = require("http");
const h = require("../hiring-fixes/harness")(process.argv[2], {
  extraRoutes: [
    ["/api/listings", "./routes/listing.routes"],
    ["/api/social", "./routes/social.routes"],
    ["/api/events", "./routes/event.routes"],
    ["/api/engagement", "./routes/engagement.routes"],
    ["/api/chat/upload", "./routes/chatUpload.routes"],
    ["/c", "./routes/publicConfession.routes"],
  ],
  models: ["Listing", "Event", "EngagementProfile", "EmailCampaign", "EmailCampaignSend", "EmailSuppression", "MailDay"],
});
const { call, check, oid, user, token, fake, coll, rows, reqS, SERVER, results } = h;

const S = oid();
fake.seed(coll("User"), [user(S, "student", "Sara Student")]);
fake.seed(coll("EngagementProfile"), [{ _id: oid(), user: S, tooltipsSeen: [], createdAt: new Date() }]);
const T = token(S, "student");

// every file under routes/ that makes a router
const routeFiles = fs.readdirSync(path.join(SERVER, "routes")).filter((f) => f.endsWith(".js"));
const src = (f) => fs.readFileSync(path.join(SERVER, f), "utf8");

function upload(url, tok, filename, type, bytes) {
  const b = "----tdc" + Math.random().toString(16).slice(2);
  const raw = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
  return call("POST", url, { tok, raw, headers: { "content-type": `multipart/form-data; boundary=${b}` } });
}

(async () => {
  const server = h.start();

  console.log("-- 1. one ObjectId check: 400 INVALID_ID, never a 500");
  const raw = routeFiles.filter((f) => /express\.Router\(\)/.test(src(`routes/${f}`)) && !/objectIdParams"\)\(express\.Router\(\)\)/.test(src(`routes/${f}`)));
  const wrapped = routeFiles.filter((f) => /objectIdParams"\)\(express\.Router\(\)\)/.test(src(`routes/${f}`))).length;
  check(`every router uses the check (${wrapped} files), none bare`, raw.length === 0 && wrapped >= 77, raw.join(", "));
  let r = await call("GET", "/api/listings/not-an-id");
  check("GET /api/listings/not-an-id → 400 INVALID_ID", r.status === 400 && r.json?.code === "INVALID_ID" && /id is not a valid id/.test(r.json?.message), r.text);
  r = await call("GET", "/api/social/posts/123", { tok: T });
  check("GET /api/social/posts/123 → 400", r.status === 400 && r.json?.code === "INVALID_ID", r.text);
  r = await call("DELETE", "/api/social/posts/comment/xx/yy", { tok: T });
  check("two bad ids → 400 on the first", r.status === 400, r.text);
  r = await call("GET", `/api/listings/${oid()}`);
  check("a well-formed id that doesn't exist: past the check (404)", r.status === 404, r.text);
  r = await call("GET", "/api/social/admin/reports/stats", { tok: T });
  check("/admin/reports/stats is reachable again (not taken as an id)", r.status !== 400, String(r.status));
  r = await call("POST", "/api/engagement/tooltips/streak_intro/seen", { tok: T });
  check("a tooltip key (not an id) still works", r.status === 200 && r.json?.ok === true, r.text);
  check("the key is saved", rows("EngagementProfile", (p) => String(p.user) === String(S))[0]?.tooltipsSeen?.includes("streak_intro"));
  r = await call("GET", "/c/not-an-id");
  check("the public confession page keeps its own 404 page", r.status === 404 && !/INVALID_ID/.test(r.text), String(r.status));
  const ids = reqS("./middleware/objectIdParams");
  check("isObjectId: 24 hex only", ids.isObjectId("a".repeat(24)) && !ids.isObjectId("g".repeat(24)) && !ids.isObjectId("a".repeat(23)) && !ids.isObjectId(undefined));

  console.log("-- 2. page sizes");
  const { clamp } = reqS("./middleware/pageLimit");
  check("limit 500 → 100", clamp({ limit: "500" }, "/api/listings").limit === "100");
  check("limit abc / 0 / -3 → 50", ["abc", "0", "-3"].every((v) => clamp({ limit: v }, "/api/x").limit === "50"));
  check("limit 20 unchanged (no copy)", clamp({ limit: "20" }, "/api/x") === null);
  check("no limit: the route's own default (unchanged)", clamp({ q: "x" }, "/api/x") === null);
  check("pageSize too", clamp({ pageSize: "1000" }, "/api/x").pageSize === "100");
  check("page 0 / x → 1", clamp({ page: "0" }, "/api/x").page === "1" && clamp({ page: "x" }, "/api/x").page === "1");
  check("admin routes keep their own caps (5000 stays)", clamp({ limit: "5000" }, "/api/admin/engagement/profiles") === null && clamp({ limit: "300" }, "/api/loyalty/admin/ledger") === null);
  check("/api/brands: up to 200 (the store app asks for 200)", clamp({ limit: "200" }, "/api/brands") === null && clamp({ limit: "900" }, "/api/brands").limit === "200");
  check("/api/jobs/candidates: the portal's own cap", clamp({ limit: "1000" }, "/api/jobs/candidates/all") === null);
  // through Express 5 (req.query is a getter there)
  const express = reqS("express");
  const probe = express();
  probe.use("/api", reqS("./middleware/pageLimit"));
  probe.get("/api/x", (req, res) => res.json(req.query));
  const ps = probe.listen(0);
  const got = await new Promise((resolve) => http.get({ host: "127.0.0.1", port: ps.address().port, path: "/api/x?limit=999&page=-1&q=a" }, (res) => { let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => resolve(JSON.parse(t))); }));
  ps.close();
  check("Express 5: the route sees limit 100, page 1, other keys kept", got.limit === "100" && got.page === "1" && got.q === "a", JSON.stringify(got));
  check("server.js mounts it on /api", /app\.use\("\/api", require\("\.\/middleware\/pageLimit"\)\)/.test(src("server.js")));

  console.log("-- 3. user text in a regex is plain text");
  const esc = reqS("./utils/escapeRegex");
  check("escapeRegex: special characters escaped, 200 characters at most", esc("a.b*(") === "a\\.b\\*\\(" && esc("x".repeat(500)).length === 200 && esc(undefined) === "");
  fake.seed(coll("Listing"), [{ _id: oid(), ownerId: S, type: "barter", title: "Guitar lessons", description: "x", status: "open", skillOffered: { skillName: "Guitar", yearsOfExperience: 1, proficiencyLevel: "beginner" }, skillWanted: { skillName: "C++ (basics)" }, createdAt: new Date(), updatedAt: new Date() }]);
  r = await call("GET", `/api/listings?search=${encodeURIComponent("(")}`);
  check("listings: search '(' → 200, not a 500", r.status === 200, r.text.slice(0, 120));
  r = await call("GET", `/api/listings?search=${encodeURIComponent(".*")}`);
  check("listings: '.*' matches nothing", r.status === 200 && !/Guitar lessons/.test(r.text), r.text.slice(0, 160));
  r = await call("GET", `/api/listings?search=${encodeURIComponent("C++ (basics)")}`);
  check("listings: 'C++ (basics)' matches literally", r.status === 200 && /Guitar lessons/.test(r.text), r.text.slice(0, 160));
  r = await call("GET", `/api/events/search?q=${encodeURIComponent("[")}`);
  check("events search '[' → not a 500", r.status < 500, String(r.status));
  r = await call("GET", `/api/events/feed?city=${encodeURIComponent("(")}&category=${encodeURIComponent("*")}&search=${encodeURIComponent("+")}`);
  check("events feed: bad city / category / search → not a 500", r.status < 500, String(r.status));
  const unescaped = [];
  for (const f of ["routes/event.routes.js", "routes/jobs.routes.js", "routes/listing.routes.js", "routes/social.routes.js"]) {
    for (const [i, line] of src(f).split(/\r?\n/).entries()) if (/new RegExp\((search|q|term|city|category)\b|\$regex: (search|term)\b|new RegExp\(`\^\$\{(city|category)\}/.test(line)) unescaped.push(`${f}:${i + 1}`);
  }
  check("no unescaped search text left in those routes", unescaped.length === 0, unescaped.join(" | "));

  console.log("-- 4. e-mail campaigns: a row is claimed before it is sent");
  const job = reqS("./services/email/campaignJob");
  const C = oid();
  fake.seed(coll("EmailCampaign"), [{ _id: C, name: "Overlap", kind: "important", subject: "Hi", body: "Hello", status: "sending", audience: { mode: "emails", emails: [] }, counts: { recipients: 4, sent: 0, failed: 0, skipped: {} }, startedAt: new Date(), createdAt: new Date() }]);
  fake.seed(coll("EmailCampaignSend"), ["a", "b", "c", "d"].map((x) => ({ _id: oid(), campaign: C, email: `${x}@test.local`, status: "queued", tries: 0, createdAt: new Date() })));
  const sent = [];
  const send = async (m) => { await new Promise((res) => setImmediate(res)); sent.push(m.to); return { id: "p" }; };
  const camp = rows("EmailCampaign", (c) => String(c._id) === String(C))[0];
  process.env.MAIL_CAMPAIGN_DAILY_LIMIT = "100";
  const opts = { send, sleep: async () => {}, clock: Date.now };
  await Promise.all([job._test.sendSome(camp, new Date(), opts), job._test.sendSome(camp, new Date(), opts)]);
  const per = {}; for (const e of sent) per[e] = (per[e] || 0) + 1;
  check("two servers at once: each address gets it exactly once", Object.keys(per).length === 4 && Object.values(per).every((n) => n === 1), JSON.stringify(per));
  check("every row ends sent", rows("EmailCampaignSend", (x) => String(x.campaign) === String(C)).every((x) => x.status === "sent"));
  // a crash mid-send leaves a claimed row: never sent again, failed "interrupted" once the lease is over
  const C2 = oid();
  fake.seed(coll("EmailCampaign"), [{ _id: C2, name: "Crash", kind: "important", subject: "Hi", body: "Hello", status: "sending", audience: { mode: "emails", emails: [] }, counts: { recipients: 1, sent: 0, failed: 0, skipped: {} }, startedAt: new Date(), createdAt: new Date() }]);
  fake.seed(coll("EmailCampaignSend"), [{ _id: oid(), campaign: C2, email: "crash@test.local", status: "sending", claimedAt: new Date(Date.now() - 11 * 60 * 1000), tries: 0, createdAt: new Date() }]);
  sent.length = 0;
  const out = await job._test.sendSome(rows("EmailCampaign", (c) => String(c._id) === String(C2))[0], new Date(), opts);
  const crashed = rows("EmailCampaignSend", (x) => String(x.campaign) === String(C2))[0];
  check("a row left 'sending' by a crash is not sent again", sent.length === 0 && crashed.status === "failed" && crashed.reason === "interrupted", JSON.stringify({ sent, status: crashed.status }));
  check("…and the campaign then finishes", out.finished === true && rows("EmailCampaign", (c) => String(c._id) === String(C2))[0].status === "sent");
  // a fresh claim (another server sending right now): wait, don't finish
  const C3 = oid();
  fake.seed(coll("EmailCampaign"), [{ _id: C3, name: "Busy", kind: "important", subject: "Hi", body: "Hello", status: "sending", audience: { mode: "emails", emails: [] }, counts: { recipients: 1 }, startedAt: new Date(), createdAt: new Date() }]);
  fake.seed(coll("EmailCampaignSend"), [{ _id: oid(), campaign: C3, email: "busy@test.local", status: "sending", claimedAt: new Date(), tries: 0, createdAt: new Date() }]);
  const busy = await job._test.sendSome(rows("EmailCampaign", (c) => String(c._id) === String(C3))[0], new Date(), opts);
  check("a row another server is sending now: the campaign waits", !busy.finished && rows("EmailCampaign", (c) => String(c._id) === String(C3))[0].status === "sending");
  // quota: the claimed row goes back to the queue
  const C4 = oid();
  fake.seed(coll("EmailCampaign"), [{ _id: C4, name: "Quota", kind: "important", subject: "Hi", body: "Hello", status: "sending", audience: { mode: "emails", emails: [] }, counts: { recipients: 1 }, startedAt: new Date(), createdAt: new Date() }]);
  fake.seed(coll("EmailCampaignSend"), [{ _id: oid(), campaign: C4, email: "quota@test.local", status: "queued", tries: 0, createdAt: new Date() }]);
  const quota = await job._test.sendSome(rows("EmailCampaign", (c) => String(c._id) === String(C4))[0], new Date(), { ...opts, send: async () => { throw Object.assign(new Error("q"), { code: "EMAIL_QUOTA" }); } });
  check("provider quota: the row is queued again (sent later, once)", quota.waiting?.reason === "provider_quota" && rows("EmailCampaignSend", (x) => String(x.campaign) === String(C4))[0].status === "queued");
  delete process.env.MAIL_CAMPAIGN_DAILY_LIMIT;

  console.log("-- 5. no literal secret fallbacks");
  const secrets = reqS("./utils/secrets");
  const saved = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  let msg = ""; try { secrets.jwtSecret(); } catch (e) { msg = e.message; }
  check("JWT_SECRET unset: an error naming it", /^JWT_SECRET is not set/.test(msg), msg);
  msg = ""; try { secrets.firstOf("PROOF_LINK_SECRET", "JWT_SECRET"); } catch (e) { msg = e.message; }
  check("firstOf: names every variable it tried", /PROOF_LINK_SECRET or JWT_SECRET is not set/.test(msg), msg);
  process.env.JWT_SECRET = saved;
  check("firstOf: the dedicated secret first", (process.env.PROOF_LINK_SECRET = "p1", secrets.firstOf("PROOF_LINK_SECRET", "JWT_SECRET")) === "p1");
  delete process.env.PROOF_LINK_SECRET;
  const fallbacks = [];
  const scan = (dir) => { for (const e of fs.readdirSync(path.join(SERVER, dir), { withFileTypes: true })) { if (["node_modules", "tests", "dist", "scratch", "uploads"].includes(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) scan(p); else if (p.endsWith(".js")) src(p).split(/\r?\n/).forEach((l, i) => { if (/process\.env\.[A-Z_]*(SECRET|SALT|_KEY|TOKEN)[A-Z_]*\s*(\|\||\?\?)\s*(["'`][^"'`]+["'`])/.test(l)) fallbacks.push(`${p}:${i + 1}`); }); } };
  for (const d of ["routes", "services", "utils", "middleware", "config"]) scan(d);
  check("no secret falls back to a literal (\"tdc\", \"dev-proof-secret\", ...); `|| \"\"` presence checks are fine", fallbacks.length === 0, fallbacks.join(" | "));
  check("server.js refuses to start without JWT_SECRET", /if \(!process\.env\.JWT_SECRET\)[\s\S]{0,200}process\.exit\(1\)/.test(src("server.js")));

  console.log("-- 6. logs: no e-mails, phones or names");
  const leaks = [];
  const scanLogs = (dir) => { for (const e of fs.readdirSync(path.join(SERVER, dir), { withFileTypes: true })) { if (["node_modules", "tests", "dist", "scratch", "uploads", "ingestion"].includes(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) scanLogs(p); else if (p.endsWith(".js")) src(p).split(/\r?\n/).forEach((l, i) => { if (/console\.(log|warn|error|info)\(/.test(l) && /\$\{[^}]*\b(email|phone|customerEmail|fullName)\b[^}]*\}|\$\{(referee|user|u|targetUser|adminUser)\.name\}|,\s*[a-zA-Z.]*\.(email|phone)\s*\)/.test(l)) leaks.push(`${p}:${i + 1}`); }); } };
  for (const d of ["routes", "services", "utils", "middleware"]) scanLogs(d);
  check("no log line prints an e-mail, phone or person's name", leaks.length === 0, leaks.join(" | "));
  const logId = reqS("./utils/logId");
  check("logId: a stable short tag, not the id", logId(S) === logId(String(S)) && /^u_[0-9a-f]{10}$/.test(logId(S)) && !logId(S).includes(String(S)) && logId(null) === "none");
  const lines = [];
  const orig = console.log;
  console.log = (...a) => { lines.push(a.join(" ")); };
  try { await reqS("./services/engagement/referral").creditReferral(String(S)); } catch {}
  console.log = orig;
  check("referral log: no name or e-mail, a hashed id", lines.length > 0 && !lines.some((l) => /Sara|@test\.local|[0-9a-f]{24}/.test(l)), lines.join(" | "));

  console.log("-- 7. chat upload: types and size");
  const chat = reqS("./routes/chatUpload.routes");
  check("allowed: photo, video, voice note, PDF, Word", ["image/jpeg a.jpg", "video/mp4 a.mp4", "audio/x-m4a a.m4a", "application/pdf a.pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document a.docx"].every((x) => { const [m, n] = x.split(" "); return chat.kindOf({ mimetype: m, originalname: n }); }));
  check("refused: HTML, SVG, JS, an .exe, a png named .html", ["text/html a.html", "image/svg+xml a.svg", "application/javascript a.js", "application/x-msdownload a.exe", "image/png a.html", "application/octet-stream a.bin"].every((x) => { const [m, n] = x.split(" "); return !chat.kindOf({ mimetype: m, originalname: n }); }));
  r = await upload("/api/chat/upload", T, "page.html", "text/html", Buffer.from("<script>alert(1)</script>"));
  check("POST an .html → 400 CHAT_FILE_TYPE", r.status === 400 && r.json?.code === "CHAT_FILE_TYPE", r.text);
  r = await upload("/api/chat/upload", T, "x.png", "image/svg+xml", Buffer.from("<svg/>"));
  check("POST an SVG named .png → 400", r.status === 400 && r.json?.code === "CHAT_FILE_TYPE", r.text);
  process.env.CHAT_UPLOAD_MAX_MB = "0.001";
  r = await upload("/api/chat/upload", T, "big.pdf", "application/pdf", Buffer.alloc(4096, 1));
  check("CHAT_UPLOAD_MAX_MB: too big → 400 CHAT_FILE_TOO_BIG", r.status === 400 && r.json?.code === "CHAT_FILE_TOO_BIG", r.text);
  delete process.env.CHAT_UPLOAD_MAX_MB;
  r = await upload("/api/chat/upload", "guest-token-2024", "a.pdf", "application/pdf", Buffer.from("%PDF-1.4"));
  check("a guest can't upload → 401", r.status === 401, r.text);
  r = await upload("/api/chat/upload", null, "a.pdf", "application/pdf", Buffer.from("%PDF-1.4"));
  check("signed out → 401", r.status === 401, r.text);

  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
