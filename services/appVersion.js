// services/appVersion.js
// The app version policy (models/AppVersionPolicy.js): what the app needs to decide "update required" / "update
// recommended", and the admin's change of it (logged in AdminActionLog as app.version.update).
//   policy({ platform })  → what a phone sees (cached 60 s):
//        { enabled, platform, minimum, recommended, message, message_en, message_roman_ur, stores, updatedAt }
//        platform "android" | "ios": that store's versions (an empty box falls back to the shared value)
//        no platform (apps before feat/app-version-v2): the shared values
//        switched off: minimum and recommended empty (nothing shown), whatever is saved
//   settings()            → the admin view: { enabled, minimum, recommended, android, ios, message_en, message_roman_ur, … }
//   update({ enabled, minimum, recommended, android, ios, message_en, message_roman_ur, reason }, adminId)
//        → settings(); VersionError (400) when not valid. The old portal's { message } is read as message_en.
//   latestRecommended()   → the highest recommended version set anywhere (the app-update push)
//   compare(a, b) → -1 | 0 | 1 for "x.y.z" versions
// The store links are fixed here (never editable): an admin account can't point phones somewhere else.
const AppVersionPolicy = require("../models/AppVersionPolicy");

const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const PLATFORMS = ["android", "ios"];
// the same store pages the app links to (app/src/update/versionPolicy.js)
const STORES = Object.freeze({
  android: "https://play.google.com/store/apps/details?id=com.aqkhan110.tdc",
  ios: "https://apps.apple.com/app/id6765877675",
});
const CACHE_MS = 60 * 1000;
const MSG_MAX = 200;

class VersionError extends Error {
  constructor(message, code = "INVALID_VERSION") {
    super(message);
    this.status = 400;
    this.code = code;
  }
}

function compare(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

const platformOf = (p) => (PLATFORMS.includes(String(p || "").toLowerCase()) ? String(p).toLowerCase() : null);
const on = (doc) => !doc || doc.enabled !== false;
/** one store's versions: its own box, else the shared value */
const effective = (doc, p) => ({
  minimum: (p && doc?.[p]?.minimum) || doc?.minimum || "",
  recommended: (p && doc?.[p]?.recommended) || doc?.recommended || "",
});

const view = (doc, p) => {
  const e = on(doc) ? effective(doc, p) : { minimum: "", recommended: "" };
  const en = doc?.message || "";
  return {
    enabled: on(doc),
    platform: p,
    minimum: e.minimum,
    recommended: e.recommended,
    message: en, // the apps before feat/app-version-v2 read this one
    message_en: en,
    message_roman_ur: doc?.messageRomanUr || "",
    stores: STORES,
    updatedAt: doc?.updatedAt || null,
  };
};

const settingsView = (doc) => ({
  enabled: on(doc),
  minimum: doc?.minimum || "",
  recommended: doc?.recommended || "",
  android: { minimum: doc?.android?.minimum || "", recommended: doc?.android?.recommended || "" },
  ios: { minimum: doc?.ios?.minimum || "", recommended: doc?.ios?.recommended || "" },
  message: doc?.message || "",
  message_en: doc?.message || "",
  message_roman_ur: doc?.messageRomanUr || "",
  stores: STORES,
  updatedAt: doc?.updatedAt || null,
});

let cachedDoc;
let cachedAt = 0;
async function load({ fresh = false } = {}) {
  if (!fresh && cachedAt && Date.now() - cachedAt < CACHE_MS) return cachedDoc;
  cachedDoc = await AppVersionPolicy.findOne({ key: "app" }).lean();
  cachedAt = Date.now();
  return cachedDoc;
}

async function policy({ platform, fresh = false } = {}) {
  return view(await load({ fresh }), platformOf(platform));
}
async function settings() {
  return settingsView(await load({ fresh: true }));
}
async function latestRecommended() {
  const doc = await load();
  const all = [doc?.recommended, doc?.android?.recommended, doc?.ios?.recommended].filter((x) => VERSION_RE.test(String(x || "")));
  return all.sort(compare).pop() || "";
}

function clean(v, what) {
  const s = String(v ?? "").trim();
  if (s && !VERSION_RE.test(s)) throw new VersionError(`${what} must look like 1.3.6 (or stay empty)`);
  return s;
}
function text(v, what) {
  const s = String(v ?? "").trim();
  if (s.length > MSG_MAX) throw new VersionError(`${what}: ${MSG_MAX} characters at most`);
  return s;
}

async function update(body = {}, adminId) {
  const b = body || {};
  const before = await AppVersionPolicy.findOne({ key: "app" }).lean();
  const next = {
    enabled: b.enabled === undefined ? on(before) : b.enabled === true,
    minimum: clean(b.minimum, "minimum"),
    recommended: clean(b.recommended, "recommended"),
    android: { minimum: clean(b.android?.minimum, "android minimum"), recommended: clean(b.android?.recommended, "android recommended") },
    ios: { minimum: clean(b.ios?.minimum, "iPhone minimum"), recommended: clean(b.ios?.recommended, "iPhone recommended") },
    message: text(b.message_en !== undefined ? b.message_en : b.message, "English message"),
    messageRomanUr: text(b.message_roman_ur, "Roman Urdu message"),
  };
  // minimum ≤ recommended for what each phone actually sees (the shared values and each store's)
  for (const [p, label] of [[null, ""], ["android", "android: "], ["ios", "iPhone: "]]) {
    const e = effective(next, p);
    if (e.minimum && e.recommended && compare(e.minimum, e.recommended) > 0) throw new VersionError(`${label}minimum can't be above recommended`);
  }
  await AppVersionPolicy.updateOne({ key: "app" }, { $set: { ...next, updatedBy: adminId } }, { upsert: true });
  const snap = (d) => (d ? {
    enabled: on(d), minimum: d.minimum || "", recommended: d.recommended || "",
    android: { minimum: d.android?.minimum || "", recommended: d.android?.recommended || "" },
    ios: { minimum: d.ios?.minimum || "", recommended: d.ios?.recommended || "" },
    message: d.message || "", messageRomanUr: d.messageRomanUr || "",
  } : null);
  try {
    await require("../models/AdminActionLog").create({
      admin: adminId,
      action: "app.version.update",
      targetType: "AppVersionPolicy",
      targetId: "app",
      before: snap(before),
      after: snap(next),
      reason: String(b.reason || "").trim().slice(0, 500),
    });
  } catch (e) {
    console.error("[appVersion] log", e?.message);
  }
  cachedAt = 0;
  return settings();
}

module.exports = { policy, settings, update, latestRecommended, compare, platformOf, VersionError, STORES, VERSION_RE, _reset: () => { cachedAt = 0; } };
