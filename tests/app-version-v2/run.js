// feat/app-version-v2: the app update policy per store, with an on/off switch and two message lines
//   GET /api/app/version-policy?platform=android|ios   that store's minimum / recommended (an empty box → the shared one)
//   no ?platform (apps 1.3.7 / 1.3.8)                  the shared values, message = the English line
//   enabled false                                      minimum and recommended empty for every phone (kept for later)
//   PUT /api/admin/features/app-version                per-store x.y.z or empty; minimum ≤ recommended for what each
//                                                      phone sees; messages ≤ 200; logged; store links never editable
//   the app-update push carries the highest recommended version
//   node tests/app-version-v2/run.js [serverDir]
const h = require("../hiring-fixes/harness")(process.argv[2], {
  extraRoutes: [
    ["/api/app", "./routes/appFlags.routes"],
    ["/api/admin/features", "./routes/adminFeatures.routes"],
    ["/api/admin/engagement", "./routes/adminEngagement.routes"],
  ],
  models: ["AppVersionPolicy", "AdminActionLog", "EngagementProfile", "PushLog"],
});
const { call, check, oid, user, token, fake, coll, rows, reqS } = h;

const ADMIN = oid(); const STU = oid();
fake.seed(coll("User"), [user(ADMIN, "admin", "Ada Admin"), user(STU, "student", "Sam Student")]);
const T = { admin: token(ADMIN, "admin"), stu: token(STU, "student") };
const gateway = reqS("./services/engagement/pushGateway");
let lastBroadcast = null;
gateway.broadcastToAll = async (msg) => { lastBroadcast = msg; return { total: 0, sent: 0, skipped: 0, failed: 0, reasons: {} }; };

const put = (body) => call("PUT", "/api/admin/features/app-version", { tok: T.admin, body: { reason: "release", ...body } });
const get = (platform) => call("GET", `/api/app/version-policy${platform ? `?platform=${platform}` : ""}`, {});
const FULL = {
  enabled: true, minimum: "1.3.5", recommended: "1.3.8",
  android: { minimum: "", recommended: "1.3.9" }, ios: { minimum: "1.3.6", recommended: "" },
  message_en: "faster deals and a new coach", message_roman_ur: "naya coach aur tez deals",
};

(async () => {
  const server = h.start();

  console.log("-- nothing saved yet");
  let r = await get("ios");
  check("?platform=ios: empty, switched on, the platform echoed, both fixed store links", r.status === 200 && r.json.enabled === true && r.json.platform === "ios" && r.json.minimum === "" && r.json.recommended === "" && r.json.message_en === "" && r.json.message_roman_ur === "" && /id6765877675/.test(r.json.stores.ios) && /com\.aqkhan110\.tdc/.test(r.json.stores.android), r.text.slice(0, 200));
  r = await call("GET", "/api/admin/features/app-version", { tok: T.admin });
  check("admin read before any save: every box empty, on", r.status === 200 && r.json.data.enabled === true && r.json.data.android.minimum === "" && r.json.data.ios.recommended === "");

  console.log("-- per store");
  r = await put(FULL);
  check("saved: shared, android, iPhone, both messages", r.status === 200 && r.json.data.android.recommended === "1.3.9" && r.json.data.ios.minimum === "1.3.6" && r.json.data.message_en === FULL.message_en && r.json.data.message_roman_ur === FULL.message_roman_ur, r.text.slice(0, 200));
  const a = (await get("android")).json; const i = (await get("ios")).json; const old = (await get()).json;
  check("android: its own recommended (1.3.9), the shared minimum (1.3.5)", a.minimum === "1.3.5" && a.recommended === "1.3.9" && a.platform === "android", JSON.stringify(a));
  check("iPhone: its own minimum (1.3.6), the shared recommended (1.3.8)", i.minimum === "1.3.6" && i.recommended === "1.3.8", JSON.stringify(i));
  check("no ?platform (apps 1.3.7 / 1.3.8): the shared values only", old.minimum === "1.3.5" && old.recommended === "1.3.8" && old.platform === null, JSON.stringify(old));
  check("…and message is the English line (what the old apps show)", old.message === FULL.message_en && old.message_en === FULL.message_en && old.message_roman_ur === FULL.message_roman_ur);
  check("?platform=IOS (any case) = ios; ?platform=web → the shared values", (await get("IOS")).json.minimum === "1.3.6" && (await get("web")).json.platform === null && (await get("web")).json.minimum === "1.3.5");

  console.log("-- the switch");
  r = await put({ ...FULL, enabled: false });
  check("switched off: saved, the versions kept in the admin view", r.status === 200 && r.json.data.enabled === false && r.json.data.android.recommended === "1.3.9" && r.json.data.minimum === "1.3.5");
  const offs = [await get("android"), await get("ios"), await get()].map((x) => x.json);
  check("…every phone (android, iPhone, old apps) gets empty versions: nothing shown", offs.every((p) => p.enabled === false && p.minimum === "" && p.recommended === ""), JSON.stringify(offs.map((p) => [p.minimum, p.recommended])));
  const { enabled: _drop, ...noSwitch } = FULL; // eslint-disable-line no-unused-vars
  r = await put(noSwitch);
  check("a save without \"enabled\" (the old portal) keeps it off", r.status === 200 && r.json.data.enabled === false);
  r = await put({ ...FULL, enabled: true });
  check("switched on again: the saved versions come back at once", r.json.data.enabled === true && (await get("android")).json.recommended === "1.3.9");

  console.log("-- checks (nothing saved on a 400)");
  const before = JSON.stringify((await call("GET", "/api/admin/features/app-version", { tok: T.admin })).json.data);
  for (const [what, body, re] of [
    ["android minimum above android recommended", { ...FULL, android: { minimum: "1.4.0", recommended: "1.3.9" } }, /android: minimum/],
    ["iPhone minimum above the shared recommended it falls back to", { ...FULL, ios: { minimum: "1.3.9", recommended: "" } }, /iPhone: minimum/],
    ["shared minimum above the shared recommended", { ...FULL, minimum: "1.4.0" }, /minimum can't be above/],
    ["an android version that isn't x.y.z", { ...FULL, android: { minimum: "1.3", recommended: "" } }, /android minimum/],
    ["an iPhone version with letters", { ...FULL, ios: { minimum: "", recommended: "1.3.9-beta" } }, /iPhone recommended/],
    ["a Roman Urdu line over 200 characters", { ...FULL, message_roman_ur: "x".repeat(201) }, /Roman Urdu/],
    ["an English line over 200 characters", { ...FULL, message_en: "x".repeat(201) }, /English/],
  ]) {
    r = await put(body);
    check(`${what}: 400 with a clear message`, r.status === 400 && re.test(JSON.stringify(r.json)), `${r.status} ${r.text.slice(0, 140)}`);
  }
  check("…and nothing of them was saved", JSON.stringify((await call("GET", "/api/admin/features/app-version", { tok: T.admin })).json.data) === before);
  check("a store's own recommended may sit above the shared minimum, below the shared recommended (1.3.5 ≤ 1.3.7)", (await put({ ...FULL, android: { minimum: "", recommended: "1.3.7" } })).status === 200);
  await put(FULL);

  console.log("-- store links stay fixed");
  r = await put({ ...FULL, stores: { android: "https://example.com/evil", ios: "https://example.com/evil" } });
  const s = (await get("android")).json.stores;
  check("a \"stores\" field in the save is ignored: the links are the real store pages", r.status === 200 && /^https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.aqkhan110\.tdc$/.test(s.android) && /^https:\/\/apps\.apple\.com\/app\/id6765877675$/.test(s.ios) && !JSON.stringify(rows("AppVersionPolicy")).includes("example.com"));

  console.log("-- the old portal's save");
  r = await put({ enabled: undefined, minimum: "1.3.5", recommended: "1.3.8", message: "old portal line" });
  check("{ minimum, recommended, message } only: message → the English line, the store boxes emptied", r.status === 200 && r.json.data.message_en === "old portal line" && r.json.data.android.recommended === "" && r.json.data.ios.minimum === "");
  await put(FULL);

  console.log("-- log, access");
  const logs = rows("AdminActionLog", (l) => l.action === "app.version.update");
  const last = logs[logs.length - 1];
  check("every save logged: who, why, before and after with the store boxes and the switch", last && String(last.admin) === String(ADMIN) && last.reason === "release" && last.after?.android?.recommended === "1.3.9" && last.after?.enabled === true && last.before && "ios" in last.before && "messageRomanUr" in last.after, JSON.stringify(last?.after));
  r = await call("PUT", "/api/admin/features/app-version", { tok: T.stu, body: FULL });
  check("a student can't save: 403", r.status === 403);
  r = await call("GET", "/api/admin/features/app-version", {});
  check("signed out can't read the admin view: 401", r.status === 401);

  console.log("-- the app-update push");
  r = await call("POST", "/api/admin/engagement/broadcast/app-update", { tok: T.admin, body: {} });
  check("no version given: the highest recommended anywhere (android 1.3.9)", r.status === 200 && lastBroadcast?.data?.version === "1.3.9", JSON.stringify(lastBroadcast?.data));

  console.log("-- a database problem never blocks the app");
  const Model = reqS("./models/AppVersionPolicy");
  const orig = Model.findOne;
  Model.findOne = () => ({ lean: async () => { throw new Error("db down"); } });
  reqS("./services/appVersion")._reset();
  const quiet = console.error; console.error = () => {};
  r = await get("android");
  console.error = quiet;
  Model.findOne = orig;
  check("?platform=android with the database down: 200, empty versions, both lines empty", r.status === 200 && r.json.minimum === "" && r.json.recommended === "" && r.json.message_roman_ur === "" && r.json.platform === "android", r.text.slice(0, 160));

  h.finish(server);
})();
