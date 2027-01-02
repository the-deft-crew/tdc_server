// scripts/push-user-check.js — fix/push-token-diagnosis (READ-ONLY; never writes): why one user's phone does or doesn't
// get pushes, the same diagnosis as the admin test push (services/push/userDiagnosis.js).
//   railway run node -r ./scripts/preload-dns.js scripts/push-user-check.js <email>
// Prints for that user only: token count by platform and project, the last removal (reason, date), the permission the
// app reported, the last token-fetch error code, the last app version + platform, last seen. Never a token, the
// e-mail, a name, the user id, another user, nor the database address (the user is shown by a short log id).
// Needs the database variable: MONGO_URI (or MONGODB_URI / MONGO_URL); a failure prints a safe diagnosis
// (scripts/lib/scriptDb.js).
const mongoose = require("mongoose");
const db = require("./lib/scriptDb");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function format(d, ref) {
  return [`push check (read-only) — user ${ref}`, ...d.lines.map((l) => `  ${l}`), `  verdict: ${d.verdict.code}`].join("\n");
}

async function main({ argv = process.argv.slice(2), env = process.env, connect = (uri) => mongoose.connect(uri), log = console.log, logError = console.error, envPath, diagnose } = {}) {
  const email = String(argv[0] || "").trim().toLowerCase();
  if (!EMAIL.test(email) || argv.length !== 1) {
    logError("usage: node scripts/push-user-check.js <email>   (exactly one e-mail address)");
    return 2;
  }
  const used = db.loadEnv({ env, path: envPath });
  const ctx = { envName: used.name, envSource: used.source };
  if (!used.name) {
    logError(db.diagnose({ name: "ConfigError", missingEnv: true }, { stage: "start", ...ctx }).join("\n"));
    return 1;
  }
  try {
    await connect(env[used.name]);
  } catch (e) {
    logError(db.diagnose(e, { stage: "connect", ...ctx }).join("\n"));
    return 1;
  }
  try {
    const User = mongoose.models.User || require("../models/User");
    // exact address, any letter case; at most 2 read so a duplicate is noticed (and nothing of either is printed)
    const found = await User.find({ email: new RegExp(`^${escapeRe(email)}$`, "i") }).select("_id").limit(2).lean();
    if (!found.length) { log("push check (read-only): no user with that e-mail"); return 3; }
    if (found.length > 1) { log("push check (read-only): more than one user has that e-mail (letter case); nothing shown"); return 3; }
    const d = await (diagnose || require("../services/push/userDiagnosis").diagnose)(found[0]._id);
    log(format(d, require("../utils/logId")(found[0]._id)));
    return 0;
  } catch (e) {
    logError(db.diagnose(e, { stage: "check", ...ctx }).join("\n"));
    return 1;
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(db.diagnose(e, { stage: "start" }).join("\n")); process.exit(1); });
module.exports = { main, format };
