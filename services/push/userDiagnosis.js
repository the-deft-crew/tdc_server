// services/push/userDiagnosis.js — fix/push-token-diagnosis: why one user's phone does or doesn't get pushes, in plain
// words. Used by the admin test push (a single user that wasn't sent to) and scripts/push-user-check.js.
// Counts, short codes, platforms, app versions and dates only: never a token, a name, an e-mail or another user.
//   diagnose(userId, { now }) → {
//     found, tokens: { count, byPlatform, byProject, lastSavedAt },
//     removed: { count, last: { reason, platform, at } | null },
//     permission: { status, reportedAt },
//     fetchFailed: { count, last: { errorType, platform, at } | null },
//     app: { version, platform, at } | null, lastSeenAt, pushesSent,
//     verdict: { code, text }, lines: [plain sentences]
//   }
// verdict codes: has_token | fetch_failed | permission_denied | removed_device_gone | removed_logout |
//   removed_other_account | had_one_no_record | never_saved | not_found
const mongoose = require("mongoose");

const model = (name) => mongoose.models[name] || require(`../../models/${name}`);
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const inc = (o, k) => { o[k] = (o[k] || 0) + 1; };

const REMOVED = {
  DeviceNotRegistered: { code: "removed_device_gone", text: (r) => `token removed on ${day(r.at)}: Expo said the app is no longer on that phone (uninstalled, reinstalled or its data cleared)` },
  logout: { code: "removed_logout", text: (r) => `token removed on ${day(r.at)}: the user logged out on that phone` },
  other_account: { code: "removed_other_account", text: (r) => `token removed on ${day(r.at)}: that phone signed in to another account` },
};

function verdictOf(d) {
  if (d.tokens.count > 0) {
    return { code: "has_token", text: `has ${d.tokens.count} saved token${d.tokens.count === 1 ? "" : "s"} (last saved ${day(d.tokens.lastSavedAt) || "unknown"}): the push was refused later (see the reason)` };
  }
  const rem = d.removed.last; const prob = d.fetchFailed.last;
  const newest = (a, b) => (a && (!b || +new Date(a.at) >= +new Date(b.at)) ? a : null);
  // the newest thing we know decides: a fetch failure after the last removal, or the other way round
  if (prob && newest(prob, rem) && d.permission.status !== "denied") {
    return { code: "fetch_failed", text: `the phone allows notifications but could not get a push token (error ${prob.errorType}, ${prob.platform}, ${day(prob.at)})` };
  }
  if (d.permission.status === "denied") {
    return { code: "permission_denied", text: `notifications are turned off for tdc on the phone (reported ${day(d.permission.reportedAt) || "earlier"})` };
  }
  if (rem) {
    const r = REMOVED[rem.reason] || REMOVED.DeviceNotRegistered;
    return { code: r.code, text: r.text(rem) };
  }
  if (d.pushesSent > 0) return { code: "had_one_no_record", text: "had a token before (pushes were sent to it) that was removed before removals were recorded" };
  return { code: "never_saved", text: "no token was ever saved: the user hasn't opened the app signed in on a real phone with notifications allowed" };
}

function linesOf(d) {
  const out = [d.verdict.text];
  if (d.tokens.count) out.push(`tokens: ${d.tokens.count} (${Object.entries(d.tokens.byPlatform).map(([k, v]) => `${k} ${v}`).join(", ")}; project ${Object.entries(d.tokens.byProject).map(([k, v]) => `${k} ${v}`).join(", ")})`);
  if (d.removed.count) out.push(`tokens removed so far: ${d.removed.count}${d.removed.last ? ` (last: ${d.removed.last.reason}, ${d.removed.last.platform}, ${day(d.removed.last.at)})` : ""}`);
  const perm = { none: "never reported by the app", undetermined: "not answered yet (or never reported)" }[d.permission.status] || d.permission.status;
  out.push(`permission: ${perm}${d.permission.reportedAt ? ` (reported ${day(d.permission.reportedAt)})` : ""}`);
  if (d.fetchFailed.count) out.push(`token fetch failed: ${d.fetchFailed.count} day(s) (last: ${d.fetchFailed.last.errorType}, ${d.fetchFailed.last.platform}, ${day(d.fetchFailed.last.at)})`);
  out.push(d.app ? `last app version: ${d.app.version} on ${d.app.platform} (${day(d.app.at)})` : "last app version: not reported (an old build, or never opened)");
  out.push(`last seen: ${day(d.lastSeenAt) || "never"}`);
  return out;
}

async function diagnose(userId, { now = new Date() } = {}) {
  void now;
  if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) return notFound();
  const id = new mongoose.Types.ObjectId(String(userId));
  const User = model("User");
  const user = await User.findById(id).select("pushTokens").lean();
  if (!user) return notFound();
  const [profile, removals, problems, lastOpen, pushesSent] = await Promise.all([
    model("EngagementProfile").findOne({ user: id }).select("stats.lastActiveAt osPushPermission pushPermissionAskedAt").lean(),
    model("PushTokenRemoval").find({ user: id }).select("reason platform at").sort({ at: -1 }).limit(50).lean(),
    model("PushTokenProblem").find({ user: id }).select("errorType platform at").sort({ at: -1 }).limit(50).lean(),
    model("EngagementEvent").findOne({ user: id, name: "app_open", "meta.appVersion": { $exists: true } }).select("meta createdAt").sort({ createdAt: -1 }).lean(),
    model("PushLog").countDocuments({ user: id, status: "sent" }),
  ]);
  const tokens = { count: 0, byPlatform: {}, byProject: {}, lastSavedAt: null };
  const seen = new Set();
  for (const t of user.pushTokens || []) {
    if (!t?.token || seen.has(t.token)) continue;
    seen.add(t.token);
    tokens.count += 1;
    inc(tokens.byPlatform, ["android", "ios", "web"].includes(t.platform) ? t.platform : "unknown");
    inc(tokens.byProject, t.projectId ? String(t.projectId).slice(0, 8).toLowerCase() : "not recorded");
    if (t.updatedAt && (!tokens.lastSavedAt || +new Date(t.updatedAt) > +new Date(tokens.lastSavedAt))) tokens.lastSavedAt = t.updatedAt;
  }
  const pick = (r, keys) => (r ? Object.fromEntries(keys.map((k) => [k, r[k] ?? null])) : null);
  const d = {
    found: true,
    tokens,
    removed: { count: removals.length, last: pick(removals[0], ["reason", "platform", "at"]) },
    permission: { status: profile?.osPushPermission && profile.osPushPermission !== "undetermined" ? profile.osPushPermission : profile?.osPushPermission || "none", reportedAt: profile?.pushPermissionAskedAt || null },
    fetchFailed: { count: problems.length, last: pick(problems[0], ["errorType", "platform", "at"]) },
    app: lastOpen?.meta?.appVersion ? { version: String(lastOpen.meta.appVersion).slice(0, 20), platform: ["android", "ios"].includes(lastOpen.meta.platform) ? lastOpen.meta.platform : "unknown", at: lastOpen.createdAt || null } : null,
    lastSeenAt: profile?.stats?.lastActiveAt || null,
    pushesSent,
  };
  d.verdict = verdictOf(d);
  d.lines = linesOf(d);
  return d;
}

function notFound() {
  const verdict = { code: "not_found", text: "no user with that id" };
  return { found: false, verdict, lines: [verdict.text] };
}

module.exports = { diagnose, verdictOf, linesOf };
