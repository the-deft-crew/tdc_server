// fix/push-token-diagnosis: why one user's phone does or doesn't get pushes.
//   services/push/userDiagnosis.js: every verdict (has_token, fetch_failed, permission_denied, removed_device_gone,
//     removed_logout, removed_other_account, had_one_no_record, never_saved, not_found); the newest event decides
//     between a fetch failure and a removal; lines carry counts, codes, platforms, versions and dates only
//   the admin test push (one user, not sent): the plain-words reason + the diagnosis; never a token or an e-mail in it
//   the records it reads are kept without pushReachV1 now: logout, a phone moving to another account, token-problem
//   save-token answers without waiting for the install note (feat/app-install-reach)
//   scripts/push-user-check.js: usage, no database variable, not found, a duplicate, the diagnosis (no e-mail, no id)
//   node tests/push-token-diagnosis/run.js [serverDir]
const path = require("path");
const h = require(path.join(__dirname, "..", "hiring-fixes", "harness"))(process.argv[2], {
  extraRoutes: [["/api/notification", "./routes/notification.routes"], ["/api/admin/engagement", "./routes/adminEngagement.routes"]],
});
const { reqS, call, check, oid, user, token, fake, coll, start, finish } = h;

const D14 = "d14cdf3a-2494-4d4f-bee0-90f862bf3389";
const tok = (k) => `ExponentPushToken[${k}]`;
const DAY = 24 * 3600e3;
const ago = (d) => new Date(Date.now() - d * DAY);
const ids = Object.fromEntries(["ADMIN", "HAS", "FETCH", "DENIED", "GONE", "LOGOUT", "OTHER", "HAD", "NEVER", "NEWER", "MOVE", "MOVER", "PROB"].map((k) => [k, oid()]));
fake.seed(coll("User"), [
  user(ids.ADMIN, "admin", "Diag Admin"),
  user(ids.HAS, "student", "Diag Has", { pushTokens: [{ token: tok("has1"), platform: "android", channels: "snd_v2", projectId: D14, updatedAt: ago(2) }, { token: tok("has2"), platform: "ios", channels: "snd_v2", updatedAt: ago(1) }] }),
  ...["FETCH", "DENIED", "GONE", "LOGOUT", "OTHER", "HAD", "NEVER", "NEWER", "PROB"].map((k) => user(ids[k], "student", `Diag ${k.toLowerCase()}`, { pushTokens: [] })),
  user(ids.MOVE, "student", "Diag Move", { pushTokens: [{ token: tok("move1"), platform: "android", channels: "snd_v2", projectId: D14, updatedAt: ago(3) }] }),
  user(ids.MOVER, "student", "Diag Mover", { pushTokens: [] }),
]);
fake.seed(coll("EngagementProfile"), [
  { _id: oid(), user: ids.FETCH, osPushPermission: "granted", pushPermissionAskedAt: ago(5), stats: { lastActiveAt: ago(1) }, notifPrefs: {}, push: {} },
  { _id: oid(), user: ids.DENIED, osPushPermission: "denied", pushPermissionAskedAt: ago(4), stats: { lastActiveAt: ago(2) }, notifPrefs: {}, push: {} },
  { _id: oid(), user: ids.NEVER, osPushPermission: "undetermined", stats: { lastActiveAt: null }, notifPrefs: {}, push: {} },
]);
fake.seed(coll("PushTokenProblem"), [
  { _id: oid(), user: ids.FETCH, day: "2026-12-30", kind: "fetch_failed", errorType: "E_REGISTRATION_FAILED", platform: "android", at: ago(3) },
  { _id: oid(), user: ids.NEWER, day: "2026-12-20", kind: "fetch_failed", errorType: "E_REGISTRATION_FAILED", platform: "android", at: ago(12) },
]);
fake.seed(coll("PushTokenRemoval"), [
  { _id: oid(), user: ids.GONE, platform: "android", reason: "DeviceNotRegistered", source: "receipts", at: ago(6) },
  { _id: oid(), user: ids.LOGOUT, platform: "ios", reason: "logout", source: "logout", at: ago(7) },
  { _id: oid(), user: ids.OTHER, platform: "android", reason: "other_account", source: "save-token", at: ago(8) },
  { _id: oid(), user: ids.NEWER, platform: "android", reason: "DeviceNotRegistered", source: "send", at: ago(2) },
]);
fake.seed(coll("PushLog"), [{ _id: oid(), user: ids.HAD, status: "sent", type: "daily_drop", createdAt: ago(40) }]);
fake.seed(coll("EngagementEvent"), [
  { _id: oid(), user: ids.FETCH, name: "app_open", source: "client", meta: { appVersion: "1.3.7", platform: "android" }, createdAt: ago(1) },
  { _id: oid(), user: ids.FETCH, name: "app_open", source: "client", meta: { appVersion: "1.3.5", platform: "android" }, createdAt: ago(9) },
]);
const T = { ADMIN: token(ids.ADMIN, "admin"), MOVE: token(ids.MOVE, "student"), MOVER: token(ids.MOVER, "student"), PROB: token(ids.PROB, "student") };
const rows = (m) => fake.STORE.get(coll(m)) || [];
const SECRET = /ExponentPushToken|@test\.local|Diag [A-Za-z]/;

(async () => {
  const server = start();
  const { diagnose } = reqS("./services/push/userDiagnosis");
  const v = async (k) => diagnose(ids[k]);

  console.log("── verdicts");
  let d = await v("HAS");
  check("has_token: 2 tokens by platform and project", d.verdict.code === "has_token" && d.tokens.count === 2 && d.tokens.byPlatform.android === 1 && d.tokens.byPlatform.ios === 1 && d.tokens.byProject.d14cdf3a === 1 && d.tokens.byProject["not recorded"] === 1, JSON.stringify(d.tokens));
  d = await v("FETCH");
  check("fetch_failed: the code, platform and date; permission granted", d.verdict.code === "fetch_failed" && /could not get a push token \(error E_REGISTRATION_FAILED, android, \d{4}-\d{2}-\d{2}\)/.test(d.verdict.text) && d.permission.status === "granted", d.verdict.text);
  check("…the last app version + platform (newest open), last seen", d.app.version === "1.3.7" && d.app.platform === "android" && d.lines.some((l) => /^last app version: 1\.3\.7 on android \(\d{4}-\d{2}-\d{2}\)$/.test(l)) && d.lines.some((l) => /^last seen: \d{4}-\d{2}-\d{2}$/.test(l)), d.lines.join(" | "));
  d = await v("DENIED");
  check("permission_denied: turned off on the phone, with the date", d.verdict.code === "permission_denied" && /turned off for tdc on the phone \(reported \d{4}-/.test(d.verdict.text), d.verdict.text);
  d = await v("GONE");
  check("removed_device_gone (DeviceNotRegistered)", d.verdict.code === "removed_device_gone" && /no longer on that phone/.test(d.verdict.text) && d.removed.count === 1 && d.removed.last.platform === "android", d.verdict.text);
  d = await v("LOGOUT");
  check("removed_logout", d.verdict.code === "removed_logout" && /logged out/.test(d.verdict.text));
  d = await v("OTHER");
  check("removed_other_account", d.verdict.code === "removed_other_account" && /another account/.test(d.verdict.text));
  d = await v("HAD");
  check("had_one_no_record: pushes were sent, no removal row", d.verdict.code === "had_one_no_record" && d.pushesSent === 1);
  d = await v("NEVER");
  check("never_saved; permission 'not answered yet'; app version not reported; last seen never", d.verdict.code === "never_saved" && d.lines.includes("permission: not answered yet (or never reported)") && d.lines.some((l) => l.startsWith("last app version: not reported")) && d.lines.includes("last seen: never"), d.lines.join(" | "));
  d = await v("NEWER");
  check("a removal newer than the fetch failure decides (removed_device_gone)", d.verdict.code === "removed_device_gone" && d.fetchFailed.count === 1, d.verdict.code);
  check("not_found: an unknown id and a bad id", (await diagnose(oid())).verdict.code === "not_found" && (await diagnose("nope")).verdict.code === "not_found");
  const all = [];
  for (const k of Object.keys(ids)) all.push(JSON.stringify(await v(k)));
  check("no diagnosis carries a token, an e-mail or a name", !all.some((s) => SECRET.test(s)));

  console.log("── admin test push, one user");
  let r = await call("POST", "/api/admin/engagement/test-push", { tok: T.ADMIN, body: { audience: "single", userId: String(ids.FETCH) } });
  check("sent 0 / 1 → the message says why in plain words", r.status === 200 && r.json.sent === 0 && r.json.total === 1 && r.json.reasons.no_token === 1 && /could not get a push token \(error E_REGISTRATION_FAILED/.test(r.json.message), r.text.slice(0, 300));
  check("…with the diagnosis: verdict, lines, token count, permission, app, last seen", r.json.diagnosis?.verdict?.code === "fetch_failed" && Array.isArray(r.json.diagnosis.lines) && r.json.diagnosis.tokens === 0 && r.json.diagnosis.permission === "granted" && r.json.diagnosis.app?.version === "1.3.7" && !!r.json.diagnosis.lastSeenAt, JSON.stringify(r.json.diagnosis));
  check("…no token or e-mail in the diagnosis", !SECRET.test(JSON.stringify(r.json.diagnosis)));
  r = await call("POST", "/api/admin/engagement/test-push", { tok: T.ADMIN, body: { audience: "single", userId: String(ids.NEVER) } });
  check("never saved → 'no token was ever saved'", r.json.diagnosis?.verdict?.code === "never_saved" && /no token was ever saved/.test(r.json.message), r.json.message);
  r = await call("POST", "/api/admin/engagement/test-push", { tok: T.ADMIN, body: { audience: "single", userId: String(ids.HAS) } });
  check("a user with tokens Expo can't use (no_valid_token here): the old reason text stays, diagnosis has_token", r.json.sent === 0 && r.json.reasons.no_valid_token === 1 && /old\/invalid tokens/.test(r.json.message) && r.json.diagnosis?.verdict?.code === "has_token", r.text.slice(0, 300));
  r = await call("POST", "/api/admin/engagement/test-push", { tok: T.ADMIN, body: { audience: "student" } });
  check("a whole audience: no per-user diagnosis", r.status === 200 && r.json.diagnosis === undefined);

  console.log("── the records it reads, now without pushReachV1");
  delete process.env.FLAG_PUSH_REACH_V1;
  const before = rows("PushTokenRemoval").length;
  r = await call("PUT", "/api/notification/save-token", { tok: T.MOVER, body: { token: tok("move1"), platform: "android", channels: "snd_v2", projectId: D14 } });
  const moved = rows("PushTokenRemoval").slice(before).find((x) => x.reason === "other_account");
  check("a phone moving to another account: recorded for the old account (flag off)", r.status === 200 && moved && String(moved.user) === String(ids.MOVE), JSON.stringify(moved));
  r = await call("DELETE", "/api/notification/remove-token", { tok: T.MOVER, body: { token: tok("move1") } });
  const out = rows("PushTokenRemoval").find((x) => x.reason === "logout" && String(x.user) === String(ids.MOVER));
  check("logout: recorded (flag off)", r.status === 200 && !!out);
  r = await call("POST", "/api/notification/token-problem", { tok: T.PROB, body: { kind: "fetch_failed", errorType: "E_REGISTRATION_FAILED", platform: "android" } });
  check("token-problem: recorded (flag off), 200", r.status === 200 && r.json.recorded === true && rows("PushTokenProblem").some((p) => String(p.user) === String(ids.PROB) && p.errorType === "E_REGISTRATION_FAILED"), r.text);
  r = await call("POST", "/api/notification/token-problem", { tok: T.PROB, body: { kind: "fetch_failed", errorType: "E_REGISTRATION_FAILED", platform: "android" } });
  check("…the same day again: not recorded twice", r.status === 200 && r.json.recorded === false);
  r = await call("POST", "/api/notification/token-problem", { body: { kind: "fetch_failed", errorType: "X" } });
  check("…signed out: refused", r.status === 401 || r.status === 404, String(r.status));
  check("no record holds a token", !JSON.stringify(rows("PushTokenRemoval")).includes("ExponentPushToken") && !JSON.stringify(rows("PushTokenProblem")).includes("ExponentPushToken"));
  check("the diagnosis now sees the logout", (await diagnose(ids.MOVER)).verdict.code === "removed_logout");

  console.log("── save-token answers at once (the install note isn't awaited)");
  const install = reqS("./services/email/install");
  const realNote = install.noteInstalled;
  install.noteInstalled = () => new Promise(() => {}); // never settles
  const t0 = Date.now();
  r = await Promise.race([call("PUT", "/api/notification/save-token", { tok: T.PROB, body: { token: tok("prob1"), platform: "android", channels: "snd_v2", projectId: D14 } }), new Promise((res) => setTimeout(() => res({ status: "timeout" }), 3000))]);
  install.noteInstalled = realNote;
  check("a slow install note doesn't hold the save back", r.status === 200 && Date.now() - t0 < 3000, String(r.status));

  console.log("── scripts/push-user-check.js");
  const script = reqS("./scripts/push-user-check");
  const run = async (argv, env = { MONGO_URI: "mongodb://fake" }, extra = {}) => {
    const logs = []; const errs = [];
    const code = await script.main({ argv, env, connect: async () => {}, log: (s) => logs.push(s), logError: (s) => errs.push(s), envPath: path.join(__dirname, "no-such.env"), ...extra });
    return { code, out: logs.join("\n"), err: errs.join("\n") };
  };
  let s = await run([]);
  check("no argument: usage, exit 2", s.code === 2 && /usage/.test(s.err));
  s = await run(["not-an-email"]);
  check("not an e-mail: usage, exit 2", s.code === 2);
  s = await run(["a@b.co", "c@d.co"]);
  check("two e-mails: usage, exit 2 (one user only)", s.code === 2);
  s = await run(["diagfetch@test.local"], {});
  check("no database variable: a safe diagnosis, exit 1", s.code === 1 && /MONGO_URI/.test(s.err) && !/mongodb:\/\//.test(s.err), s.err);
  s = await run(["nobody@test.local"]);
  check("no such user: exit 3, the e-mail not printed back", s.code === 3 && !/nobody@/.test(s.out), s.out);
  s = await run(["DiagFetch@Test.Local"]);
  check("found (any letter case): the diagnosis lines, exit 0", s.code === 0 && /could not get a push token \(error E_REGISTRATION_FAILED/.test(s.out) && /verdict: fetch_failed/.test(s.out) && /last app version: 1\.3\.7 on android/.test(s.out), s.out);
  check("…prints no e-mail, no name, no token, no raw id (a short log id only)", !SECRET.test(s.out) && !s.out.includes(String(ids.FETCH)) && /user u_[0-9a-f]{10}/.test(s.out), s.out);
  fake.seed(coll("User"), [user(oid(), "student", "Dup One", { email: "dup@test.local" }), user(oid(), "student", "Dup Two", { email: "DUP@test.local" })]);
  s = await run(["dup@test.local"]);
  check("two users with the same address (letter case): nothing shown, exit 3", s.code === 3 && /more than one/.test(s.out) && !/Dup/.test(s.out));
  check("the script never writes (no insert, update or delete in it)", !/\.(create|insertMany|updateOne|updateMany|deleteOne|deleteMany|findOneAndUpdate|save)\(/.test(require("fs").readFileSync(path.join(__dirname, "..", "..", "scripts", "push-user-check.js"), "utf8")));

  finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
