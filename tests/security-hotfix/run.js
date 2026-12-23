// fix/security-hotfix (audit 23 Dec): H1 bookings, H3 listing owner fields, H4 user search, H5 AI chat gate, login.
// In memory (tests/hiring-fixes/harness: fake-mongo, no network, no database). H2 (Shopify webhook) is in
// tests/woo-webhook-confirm, C1 (no secrets tracked) in tests/no-tracked-secrets.
//   node tests/security-hotfix/run.js [serverDir]
const h = require("../hiring-fixes/harness")(process.argv[2], {
  extraRoutes: [
    ["/api/auth", "./routes/auth.routes"],
    ["/api/bookings", "./routes/booking.routes"],
    ["/api/admin", "./routes/admin.routes"],
    ["/api/listings", "./routes/listing.routes"],
    ["/api/social", "./routes/social.routes"],
  ],
  models: ["Package", "Booking", "Listing", "BlockedUser", "AiDayUsage"],
});
const { call, check, oid, user, token, fake, coll, rows, same, reqS, app } = h;
const bcrypt = reqS("bcryptjs");

// the AI chat gate in front of a stand-in for chat-service (its compiled routes need OpenAI and Mongo env)
const gate = reqS("./middleware/aiChatGate");
const express = reqS("express");
const stub = express.Router();
let reached = 0;
stub.all(/.*/, (req, res) => { reached += 1; res.json({ ok: true, path: req.path }); });
app.use("/api/v1", gate, stub);

const S = oid(), S2 = oid(), BLK = oid(), BLKD = oid(), SUSP = oid(), BAN = oid(), OLD = oid(), RX = oid(), A = oid(), OWN = oid(), LOG = oid();
const future = new Date(Date.now() + 7 * 864e5), past = new Date(Date.now() - 864e5);
const hash = bcrypt.hashSync("right-password", 4);
fake.seed(coll("User"), [
  user(S, "student", "Sara Search"),
  user(S2, "student", "Sana Search", { connections: [] }),
  user(BLK, "student", "Sadia Search"), // S blocked her
  user(BLKD, "student", "Saima Search"), // she blocked S
  user(SUSP, "student", "Salma Search", { accountStatus: "suspended", suspensionExpiry: future }),
  user(BAN, "student", "Sobia Search", { accountStatus: "banned" }),
  user(OLD, "student", "Samra Search", { accountStatus: "suspended", suspensionExpiry: past }), // ended: shows
  user(RX, "student", "Zed a.b (x)"),
  user(A, "admin", "Ada Admin"),
  user(OWN, "student", "Omar Owner"),
  user(LOG, "student", "Lina Login", { email: "lina@test.local", password: hash }),
]);
fake.seed(coll("BlockedUser"), [
  { _id: oid(), userId: S, blockedUserId: BLK, createdAt: new Date() },
  { _id: oid(), userId: BLKD, blockedUserId: S, createdAt: new Date() },
]);
const PKG = oid();
fake.seed(coll("Package"), [{ _id: PKG, name: "Hunza 5 days", category: "Adventure", location: "Hunza", price: 100, createdAt: new Date() }]);
const L1 = oid();
fake.seed(coll("Listing"), [{
  _id: L1, ownerId: OWN, type: "barter", title: "Guitar for Python", description: "trade", status: "open",
  skillOffered: { skillName: "Guitar", yearsOfExperience: 2, proficiencyLevel: "advanced" },
  skillWanted: { skillName: "Python" }, createdAt: new Date(), updatedAt: new Date(),
}]);
const T = { S: token(S, "student"), SUSP: token(SUSP, "student"), BAN: token(BAN, "student"), A: token(A, "admin"), OWN: token(OWN, "student") };
const emailsIn = (v) => /@test\.local/.test(JSON.stringify(v || ""));

(async () => {
  const server = h.start();

  console.log("-- H1 bookings: status and total from the server");
  const book = (body, tok = T.S) => call("POST", "/api/bookings", { tok, body: { packageId: String(PKG), travelDate: "2027-01-10", numberOfTravelers: 2, customerName: "Sara", customerPhone: "0300", ...body } });
  let r = await book({ status: "confirmed", totalAmount: 1, adminNotes: "free", confirmedBy: String(A), packagePrice: 1 });
  check("a booking is created", r.status === 201, r.text);
  check("status is pending whatever the client sends", r.json?.status === "pending");
  check("totalAmount = listing price × travelers × 280 (the app's PKR rate), never the client's", r.json?.totalAmount === 100 * 2 * 280);
  check("packagePrice from the package; adminNotes / confirmedBy ignored", r.json?.packagePrice === 100 && !r.json?.adminNotes && !r.json?.confirmedBy);
  const BK = r.json?._id;
  check("a bad packageId → 400", (await book({ packageId: "nope" })).status === 400);
  check("a {\"$ne\": null} packageId → 400", (await book({ packageId: { $ne: null } })).status === 400);
  check("an unknown package → 404", (await book({ packageId: String(oid()) })).status === 404);
  check("0 or 51 travelers → 400", (await book({ numberOfTravelers: 0 })).status === 400 && (await book({ numberOfTravelers: 51 })).status === 400);
  check("a bad date → 400", (await book({ travelDate: "soon" })).status === 400);
  process.env.BOOKING_PKR_RATE = "300";
  r = await book({});
  check("BOOKING_PKR_RATE=300: total = price × travelers × 300", r.status === 201 && r.json?.totalAmount === 100 * 2 * 300, r.text);
  process.env.BOOKING_PKR_RATE = "abc";
  r = await book({});
  check("a bad BOOKING_PKR_RATE falls back to 280", r.json?.totalAmount === 100 * 2 * 280);
  process.env.BOOKING_PKR_RATE = "0";
  check("BOOKING_PKR_RATE=0 falls back to 280", reqS("./routes/booking.routes").pkrRate() === 280);
  delete process.env.BOOKING_PKR_RATE;
  r = await call("PUT", `/api/admin/bookings/${BK}`, { tok: T.A, body: { status: "confirmed", adminNotes: "paid at office" } });
  const saved = rows("Booking", (b) => same(b._id, BK))[0];
  check("admin confirm: 200, records who and when", r.status === 200 && saved?.status === "confirmed" && same(saved?.confirmedBy, A) && saved?.confirmedAt instanceof Date, r.text);
  check("admin: an unknown status → 400", (await call("PUT", `/api/admin/bookings/${BK}`, { tok: T.A, body: { status: "free" } })).status === 400);
  check("a student can't confirm through the admin route", (await call("PUT", `/api/admin/bookings/${BK}`, { tok: T.S, body: { status: "confirmed" } })).status === 403);

  console.log("-- H3 listings: no owner e-mail in public replies");
  r = await call("GET", "/api/listings");
  check("public list: 200 with the owner's name, no e-mail", r.status === 200 && /Omar Owner/.test(r.text) && !emailsIn(r.json), r.text.slice(0, 200));
  r = await call("GET", `/api/listings/${L1}`);
  check("public listing: no owner e-mail", r.status === 200 && /Omar Owner/.test(r.text) && !emailsIn(r.json), r.text.slice(0, 200));
  r = await call("GET", `/api/listings/${L1}/suggested-matches`);
  check("suggested matches: no owner e-mail", r.status === 200 && !emailsIn(r.json), r.text.slice(0, 200));
  r = await call("GET", "/api/listings/mine", { tok: T.OWN });
  check("the owner's own list still has their e-mail", r.status === 200 && /omarowner@test\.local/.test(r.text), r.text.slice(0, 200));

  console.log("-- H4 user search");
  const search = (q, extra = "", tok = T.S) => call("GET", `/api/social/users/search?q=${encodeURIComponent(q)}${extra}`, { tok });
  r = await search("search", "", null);
  check("a signed-out caller → 401", r.status === 401 && r.json?.code === "SIGN_IN_REQUIRED", r.text);
  r = await search("search", "", "guest-token-2024");
  check("the guest token → 401", r.status === 401, r.text);
  r = await search("search");
  const names = (r.json?.users || []).map((u) => u.name);
  check("finds students by name", r.status === 200 && names.includes("Sana Search") && names.includes("Samra Search"), names.join(","));
  check("hides myself", !names.includes("Sara Search"));
  check("hides someone I blocked and someone who blocked me", !names.includes("Sadia Search") && !names.includes("Saima Search"), names.join(","));
  check("hides a running suspension and a ban (flag off too)", !names.includes("Salma Search") && !names.includes("Sobia Search"), names.join(","));
  check("no e-mails in results", !emailsIn(r.json));
  r = await search("s");
  check("q under 2 characters → empty", r.status === 200 && r.json.users.length === 0 && r.json.total === 0);
  r = await search(".*");
  check("regex characters are plain text (.* finds nothing)", r.status === 200 && r.json.users.length === 0, r.text.slice(0, 200));
  r = await search("a.b (x");
  check("an unbalanced ( doesn't 500 and matches literally", r.status === 200 && r.json.users.map((u) => u.name).join() === "Zed a.b (x)", r.text.slice(0, 200));
  r = await search("search", "&limit=500");
  check("limit is at most 20", r.status === 200 && r.json.limit === 20);
  r = await search("search", "&limit=1&page=2");
  check("paging still works", r.status === 200 && r.json.users.length === 1 && r.json.limit === 1);
  r = await call("GET", "/api/social/users/search?q[$ne]=x", { tok: T.S });
  check("an object q → empty, not a query", r.status === 200 && r.json.users.length === 0);

  console.log("-- H5 AI chat gate");
  const ai = (method, p, tok, body) => call(method, `/api/v1${p}`, { tok, body });
  check("/health stays public", (await ai("GET", "/health")).status === 200);
  r = await ai("POST", "/chat/message", null, { message: "hi" });
  check("a signed-out chat → 401", r.status === 401, r.text);
  r = await ai("POST", "/chat/message", "guest-token-2024", { message: "hi" });
  check("a guest chat → 401 SIGN_IN_REQUIRED", r.status === 401 && r.json?.code === "SIGN_IN_REQUIRED", r.text);
  r = await ai("POST", "/knowledge/search", "guest-token-2024", { query: "x" });
  check("a guest knowledge search → 401", r.status === 401, r.text);
  r = await ai("POST", "/knowledge/embeddings", "guest-token-2024", {});
  check("guest embeddings / other knowledge routes → 401", r.status === 401, r.text);
  r = await ai("POST", "/chat/message", T.SUSP, { message: "hi" });
  check("a suspended account → 403 even with the flag off", r.status === 403 && r.json?.code === "AI_CHAT_ACCOUNT_LOCKED", r.text);
  r = await ai("POST", "/chat/message", T.BAN, { message: "hi" });
  check("a banned account → 403", r.status === 403, r.text);
  process.env.FLAG_ACCOUNT_STATUS_ENFORCE = "on";
  r = await ai("POST", "/chat/message", T.SUSP, { message: "hi" });
  check("flag on: the main auth refuses it first (401 ACCOUNT_SUSPENDED)", r.status === 401 && r.json?.code === "ACCOUNT_SUSPENDED", r.text);
  delete process.env.FLAG_ACCOUNT_STATUS_ENFORCE;
  const before = reached;
  check("a student's chat passes", (await ai("POST", "/chat/message", T.S, { message: "hi" })).status === 200 && reached === before + 1);
  check("only /health and the student reached chat-service (no guest, no locked account)", reached === 2, String(reached));

  gate._reset();
  process.env.RATE_LIMIT_AI_CHAT_PER_MINUTE = "3";
  const fast = [];
  for (let i = 0; i < 4; i++) fast.push((await ai("GET", "/chat/sessions", T.S)).status);
  check("per minute: the 4th call over a limit of 3 → 429", fast.join() === "200,200,200,429", fast.join());
  check("429 AI_CHAT_TOO_FAST code", (await ai("GET", "/chat/sessions", T.S)).json?.code === "AI_CHAT_TOO_FAST");
  delete process.env.RATE_LIMIT_AI_CHAT_PER_MINUTE;

  gate._reset();
  process.env.RATE_LIMIT_AI_CHAT_PER_MINUTE = "100";
  process.env.RATE_LIMIT_AI_CHAT_DAY_MAX = "2";
  const day = [];
  for (let i = 0; i < 3; i++) day.push((await ai("POST", "/chat/message", T.OWN, { message: "hi" })).status);
  r = await ai("POST", "/chat/stream", T.OWN, { message: "hi" });
  check("daily cap 2: the 3rd paid call → 429, and a stream counts too", day.join() === "200,200,429" && r.status === 429, day.join() + " " + r.status);
  check("429 AI_CHAT_DAILY_LIMIT with the friendly message", r.json?.code === "AI_CHAT_DAILY_LIMIT" && /tomorrow/.test(r.json?.message));
  check("reading history isn't a paid call", (await ai("GET", "/chat/sessions", T.OWN)).status === 200);
  check("the cap is kept in AiDayUsage kind chat", rows("AiDayUsage", (u) => u.kind === "chat").length >= 1);
  let adminOk = true;
  for (let i = 0; i < 4; i++) adminOk = adminOk && (await ai("POST", "/knowledge/search", T.A, { query: "x" })).status === 200;
  check("an admin isn't capped", adminOk);
  delete process.env.RATE_LIMIT_AI_CHAT_DAY_MAX; delete process.env.RATE_LIMIT_AI_CHAT_PER_MINUTE;
  check("isPaid: only the OpenAI calls", gate.isPaid("POST", "/chat/message") && gate.isPaid("POST", "/knowledge/search") && !gate.isPaid("GET", "/chat/sessions") && !gate.isPaid("POST", "/chat/sessions"));
  check("lockedNow: an ended suspension isn't locked, no end is", !gate.lockedNow({ accountStatus: "suspended", suspensionExpiry: past }) && gate.lockedNow({ accountStatus: "suspended" }));

  console.log("-- login");
  const login = (body) => call("POST", "/api/auth/login", { body });
  const noUser = await login({ email: "nobody@test.local", password: "whatever-1" });
  const wrongPw = await login({ email: "lina@test.local", password: "wrong-password" });
  check("unknown e-mail → 401 with the one message", noUser.status === 401 && noUser.json?.message === "email or password is incorrect", noUser.text);
  check("wrong password → the same 401 and the same body", wrongPw.status === 401 && wrongPw.text === noUser.text, wrongPw.text);
  r = await login({ email: { $ne: null }, password: "right-password" });
  check("an object e-mail ({\"$ne\": null}) never signs in", r.status === 401 && !r.json?.token, r.text);
  r = await login({ email: "lina@test.local", password: { $ne: null } });
  check("an object password never signs in", r.status === 401 && !r.json?.token, r.text);
  r = await login({ email: "lina@test.local", password: "right-password" });
  check("the right password still signs in", r.status === 200 && !!r.json?.token, r.text.slice(0, 200));
  // same work both ways: a bcrypt compare runs with no account too
  let compares = 0;
  const orig = bcrypt.compare;
  bcrypt.compare = function (...a) { compares += 1; return orig.apply(this, a); };
  await login({ email: "ghost@test.local", password: "x-password" });
  bcrypt.compare = orig;
  check("no account: a bcrypt compare still runs", compares === 1, String(compares));
  r = await call("POST", "/api/auth/signup", { body: { email: { $ne: null }, password: "pass-123456", role: "student" } });
  check("signup: an object e-mail → 400", r.status === 400, r.text);

  console.log("-- the read-only count script");
  const script = reqS("./scripts/count-confirmed-bookings");
  fake.seed(coll("Booking"), [{ _id: oid(), userId: S, packageId: PKG, packageName: "x", packageCategory: "x", packagePrice: 1, customerName: "x", customerEmail: "x@test.local", customerPhone: "1", travelDate: new Date(), numberOfTravelers: 1, totalAmount: 1, status: "confirmed", createdAt: new Date("2026-11-05") }]);
  const c = await script.count({ Booking: reqS("./models/Booking"), Notification: reqS("./models/Notification") });
  check("bookings: the admin-confirmed one has a record, the self-confirmed one doesn't", c.confirmed === 2 && c.withRecord === 1 && c.withoutRecord === 1 && c.withoutRecordByMonth["2026-11"] === 1, JSON.stringify(c));
  check("bookings: counts only (no ids, no e-mails)", !/[0-9a-f]{24}|@/.test(JSON.stringify(c)));
  fake.seed(coll("User"), [
    user(oid(), "brand", "Shop One", { shopifyStoreUrl: "one.myshopify.com", shopifyWebhookSecret: "s1" }),
    user(oid(), "brand", "Shop Two", { shopifyStoreUrl: "two.myshopify.com" }),
    user(oid(), "brand", "No Shop"),
  ]);
  const sc = await script.countShopifySecrets({ User: reqS("./models/User") });
  check("brands: 2 with a shop, 1 with its own secret, 1 without", sc.brandsWithShop === 2 && sc.withOwnSecret === 1 && sc.withoutOwnSecret === 1, JSON.stringify(sc));
  check("brands: never the secret", !/s1/.test(JSON.stringify(sc)));

  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
