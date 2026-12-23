// scripts/admin-rbac-shadow-report.js
// READ ONLY (chore/env-flags-deps, H6). Before FLAG_ADMIN_RBAC_ENFORCE is turned on: would anyone be locked out?
// In shadow mode (the flag off) every "would deny" (a member admin used a route without its permission and was
// allowed anyway) is logged in AdminAccessShadow (services/adminAccess.js, at most one row per admin + permission +
// route per hour, kept 30 days). This prints:
//   - whether FLAG_ADMIN_RBAC_ENFORCE is set: yes / no (never its value)
//   - the shadow denials of the last 7 days by permission name: rows and distinct admins (counts only)
//   - how many admin accounts are member / legacy / super / suspended (only members are affected by the flag)
// Never ids, names, e-mails or routes. Never writes.
//   railway run node scripts/admin-rbac-shadow-report.js
const mongoose = require("mongoose");

const DAYS = 7;

/** env → "yes" | "no": is the variable present with a non-blank value (the value itself is never read out) */
const flagSet = (env = process.env) => (typeof env.FLAG_ADMIN_RBAC_ENFORCE === "string" && env.FLAG_ADMIN_RBAC_ENFORCE.trim() !== "" ? "yes" : "no");

/** models: { AdminAccessShadow, User } → { since, total, admins, byPermission: [{ permission, rows, admins }], levels } */
async function report({ AdminAccessShadow, User }, now = new Date()) {
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60 * 1000);
  const rows = await AdminAccessShadow.find({ at: { $gte: since } }).select("admin permission").lean();
  const per = new Map();
  const everyone = new Set();
  for (const r of rows) {
    const p = String(r.permission || "(none)");
    if (!per.has(p)) per.set(p, { permission: p, rows: 0, admins: new Set() });
    const e = per.get(p);
    e.rows++;
    e.admins.add(String(r.admin));
    everyone.add(String(r.admin));
  }
  const byPermission = [...per.values()]
    .map((e) => ({ permission: e.permission, rows: e.rows, admins: e.admins.size }))
    .sort((a, b) => b.rows - a.rows || a.permission.localeCompare(b.permission));
  const { levelOf } = require("../services/adminAccess");
  const admins = await User.find({ role: "admin" }).select("_id role adminAccess.level adminAccess.status").lean();
  const levels = { member: 0, legacy: 0, super: 0, suspended: 0 };
  for (const a of admins) { const l = levelOf(a); if (l in levels) levels[l]++; }
  return { since, total: rows.length, admins: everyone.size, byPermission, levels };
}

async function main() {
  require("dotenv").config();
  console.log(`FLAG_ADMIN_RBAC_ENFORCE set: ${flagSet()}`);
  if (!process.env.MONGO_URI) { console.error("Refusing to run: MONGO_URI is not set."); process.exit(1); }
  const where = (() => { try { const u = new URL(process.env.MONGO_URI); return `${u.hostname}${u.pathname}`; } catch { return "(unreadable MONGO_URI)"; } })();
  console.log(`database: ${where} (read only)`);
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const r = await report({ AdminAccessShadow: require("../models/AdminAccessShadow"), User: require("../models/User") });
    console.log(`admin accounts: member ${r.levels.member}, legacy ${r.levels.legacy}, super ${r.levels.super}, suspended ${r.levels.suspended}`);
    console.log(`  (only "member" admins can be refused when the flag is on; legacy and super admins keep their access)`);
    console.log(`shadow denials since ${r.since.toISOString().slice(0, 10)} (last ${DAYS} days): ${r.total} rows, ${r.admins} distinct admins`);
    if (!r.byPermission.length) console.log("  none: turning the flag on would refuse nobody who used the portal this week");
    for (const p of r.byPermission) console.log(`  ${p.permission}: ${p.rows} rows, ${p.admins} admins`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main().catch((e) => { console.error("failed:", e.name || "Error"); process.exit(1); });
module.exports = { report, flagSet, DAYS };
