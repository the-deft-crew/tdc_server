// services/admin/userList.js — feat/admin-paging: the admin portal's student / brand / employer / traveler lists,
// paged on the server (they loaded every account and filtered in the browser).
// GET /api/admin/users/:role?page=…  (routes/admin.routes.js; without page the old full array is still served, so a
// portal that isn't deployed yet keeps working)
//   query   page (1…), pageSize (default 50, max 100), q (name, email, referral code, brand, company; any case),
//           status all|verified|pending, referral all|high|medium|low|none, university all|<id>|__none__|name:<name>,
//           city all|__none__|city:<name>, sort name|email|createdAt|referralCount|status|rollNo|brandName|companyName,
//           dir asc|desc
//   → { items, total, page, pageSize, pages, stats, facets: { universities, cities } }
// The same rules as the portal's old in-browser filters (portal/idSelection.js: university and city keys), so the
// numbers don't change. ids(): the matching accounts' ids (for "select all filtered"); csv(): every matching row,
// streamed in batches of 500 (never the whole list in memory).
const mongoose = require("mongoose");
const escapeRegex = require("../../utils/escapeRegex");

const ROLES = ["student", "brand", "employee", "traveler", "admin"];
const DEFAULT_PAGE = 50;
const MAX_PAGE = 100;
const MAX_IDS = 20000;
const EXPORT_BATCH = 500;
const NONE = "__none__";

// what the list screen and its quick view read (never the password, tokens or the big arrays)
const LIST_FIELDS = [
  "name", "email", "phone", "role", "status", "accountStatus", "suspensionExpiry", "isVip", "isAlumni", "referralCode",
  "referralCount", "referredBy", "university", "universityName", "city", "rollNo", "brandName", "companyName", "logo",
  "profileImage", "promoCode", "category", "websiteUrl", "location", "address", "brandApprovalStatus", "cardStatus",
  "paymentStatus", "designation", "company", "createdAt", "updatedAt", "verifiedAt",
].join(" ");
const SORTS = { name: "name", email: "email", createdAt: "createdAt", referralCount: "referralCount", status: "status", rollNo: "rollNo", brandName: "brandName", companyName: "companyName" };

// the portal's normalisations (portal/idSelection.js), kept identical
const normalized = (v) => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();
const directoryName = (v) => normalized(String(v || "").normalize("NFKD").replace(/\p{M}/gu, "").replace(/&/g, " and ").replace(/[^a-zA-Z0-9]+/g, " "));

const isId = (v) => mongoose.isValidObjectId(v) && /^[0-9a-fA-F]{24}$/.test(String(v));
const int = (v, def, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };

/** the directory (approved universities with ids): { byId, byName } like directoryUniversityResolver */
async function directory(University) {
  const list = University ? await University.find({}).select("name aliases").lean() : [];
  const byId = new Map();
  const byName = new Map();
  for (const u of list) {
    byId.set(String(u._id), u);
    for (const n of [u.name, ...(u.aliases || [])]) {
      const k = directoryName(n);
      if (!k) continue;
      if (!byName.has(k)) byName.set(k, u);
      else if (byName.get(k) && String(byName.get(k)._id) !== String(u._id)) byName.set(k, null);
    }
  }
  return { list, byId, byName };
}

/** a student's university key, after the directory resolver: "<id>" | "name:<name>" | "__none__" */
function universityKeyOf(dir, universityId, universityName) {
  const byId = universityId && dir.byId.get(String(universityId));
  const byName = dir.byName.get(directoryName(universityName));
  const match = byId || byName;
  if (match) return String(match._id);
  if (universityId) return String(universityId);
  const name = normalized(universityName);
  return name ? `name:${name}` : NONE;
}

/** the university and city groups of a role: [{ university, universityName, city, n }] (a few hundred rows) */
async function groups(User, role) {
  return User.aggregate([
    { $match: { role } },
    { $group: { _id: { u: "$university", n: "$universityName", c: "$city" }, n: { $sum: 1 } } },
  ]);
}

/** the mongo filter for the query; needs the groups (university / city keys are resolved like the portal) */
function buildFilter(role, query, dir, grp) {
  const and = [{ role }];
  const q = String(query.q || "").trim();
  if (q) {
    const re = new RegExp(escapeRegex(q), "i");
    and.push({ $or: [{ name: re }, { email: re }, { referralCode: re }, { brandName: re }, { companyName: re }] });
  }
  if (query.status === "verified") and.push({ status: "Verified" });
  else if (query.status === "pending") and.push({ status: { $ne: "Verified" } });
  const rc = { high: { $gte: 10 }, medium: { $gte: 5, $lt: 10 }, low: { $gt: 0, $lt: 5 } }[query.referral];
  if (rc) and.push({ referralCount: rc });
  else if (query.referral === "none") and.push({ $or: [{ referralCount: { $exists: false } }, { referralCount: null }, { referralCount: 0 }] });

  if (role === "student") {
    const uni = String(query.university || "all");
    if (uni !== "all") {
      // the (university, universityName) pairs whose key is this one
      const pairs = [];
      const seen = new Set();
      for (const g of grp) {
        if (universityKeyOf(dir, g._id.u, g._id.n) !== uni) continue;
        const k = `${g._id.u || ""}|${g._id.n ?? ""}`;
        if (seen.has(k)) continue;
        seen.add(k);
        pairs.push({ university: g._id.u ?? null, universityName: g._id.n ?? null });
      }
      and.push(pairs.length ? { $or: pairs.map(pairFilter) } : { _id: null });
    }
    const city = String(query.city || "all");
    if (city !== "all") {
      const raw = [...new Set(grp.filter((g) => cityKey(g._id.c) === city).map((g) => g._id.c ?? null))];
      and.push(raw.length ? { $or: raw.map((c) => (c == null ? missing("city") : { city: exactly(c) })) } : { _id: null });
    }
  }
  return and.length === 1 ? and[0] : { $and: and };
}
const cityKey = (c) => { const n = normalized(c); return n ? `city:${n}` : NONE; };
// the stored text exactly: a pattern, because mongoose trims a plain string in a filter (the field has trim) and an
// older value saved with a space ("karachi ") would never match
const exactly = (v) => new RegExp(`^${String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const missing = (field) => ({ $or: [{ [field]: { $exists: false } }, { [field]: null }] });
function pairFilter({ university, universityName }) {
  const u = university == null ? missing("university") : { university };
  const n = universityName == null ? missing("universityName") : { universityName: exactly(universityName) };
  return { $and: [u, n] };
}

/** the stat cards (the whole role, not the filters): the same numbers the portal counted. Counts on the role
 *  indexes, plus one $group for the referral sum. */
async function stats(User, role) {
  const [total, verified, vip, topReferrers, withLogo, sum] = await Promise.all([
    User.countDocuments({ role }),
    User.countDocuments({ role, status: "Verified" }),
    User.countDocuments({ role, isVip: true }),
    User.countDocuments({ role, referralCount: { $gte: 10 } }),
    User.countDocuments({ role, logo: { $exists: true, $nin: ["", null] } }),
    User.aggregate([{ $match: { role } }, { $group: { _id: null, n: { $sum: "$referralCount" } } }]),
  ]);
  return { total, verified, pending: total - verified, vip, totalReferrals: (sum[0] && sum[0].n) || 0, topReferrers, withLogo };
}

/** the filter dropdowns with counts (students): universities (directory first, A–Z) and cities */
function facets(dir, grp) {
  const uni = new Map();
  const city = new Map();
  for (const g of grp) {
    const k = universityKeyOf(dir, g._id.u, g._id.n);
    const e = uni.get(k) || { value: k, label: k === NONE ? "no university" : dir.byId.get(k)?.name || String(g._id.n || "unnamed university").trim(), count: 0 };
    e.count += g.n;
    uni.set(k, e);
    const ck = cityKey(g._id.c);
    const ce = city.get(ck) || { value: ck, label: ck === NONE ? "No city set" : String(g._id.c).trim().replace(/\s+/g, " "), count: 0 };
    ce.count += g.n;
    city.set(ck, ce);
  }
  const az = (a, b) => Number(a.value === NONE) - Number(b.value === NONE) || a.label.localeCompare(b.label);
  const directoryRows = dir.list.map((u) => ({ value: String(u._id), label: u.name, count: uni.get(String(u._id))?.count || 0 })).sort((a, b) => a.label.localeCompare(b.label));
  const others = [...uni.values()].filter((o) => o.value === NONE || o.value.startsWith("name:") || !dir.byId.has(o.value)).sort(az);
  return { universities: [...directoryRows, ...others], cities: [...city.values()].sort(az) };
}

function sortOf(query) {
  const field = SORTS[query.sort] || "name";
  const dir = query.dir === "desc" ? -1 : 1;
  return field === "_id" ? { _id: dir } : { [field]: dir, _id: 1 };
}

async function context(models, role, query) {
  const dir = role === "student" ? await directory(models.University) : { list: [], byId: new Map(), byName: new Map() };
  const grp = role === "student" ? await groups(models.User, role) : [];
  return { dir, grp, filter: buildFilter(role, query, dir, grp) };
}

/** one page → { items, total, page, pageSize, pages, stats, facets } */
async function list(models, role, query = {}) {
  const { User } = models;
  const pageSize = int(query.pageSize ?? query.limit, DEFAULT_PAGE, 1, MAX_PAGE);
  const { dir, grp, filter } = await context(models, role, query);
  const total = await User.countDocuments(filter);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = int(query.page, 1, 1, pages);
  const items = await User.find(filter)
    .select(LIST_FIELDS)
    .populate("university", "name")
    .populate("referredBy", "name")
    .sort(sortOf(query))
    .collation({ locale: "en", strength: 2 })
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .lean();
  return { items, total, page, pageSize, pages, stats: await stats(User, role), facets: role === "student" ? facets(dir, grp) : { universities: [], cities: [] } };
}

/** every matching account, minimal fields (for "select all filtered"): { ids: [{ _id, name, brandName, companyName, status, accountStatus }], total, capped } */
async function ids(models, role, query = {}) {
  const { filter } = await context(models, role, query);
  const rows = await models.User.find(filter).select("name brandName companyName status accountStatus role").sort({ _id: 1 }).limit(MAX_IDS + 1).lean();
  return { ids: rows.slice(0, MAX_IDS), total: Math.min(rows.length, MAX_IDS), capped: rows.length > MAX_IDS };
}

// ---- CSV export (the old Excel button's columns), streamed ----
const CSV_COLUMNS = [
  ["Full Name", (u) => u.name], ["Email", (u) => u.email], ["Phone", (u) => u.phone || "N/A"], ["Role", (u) => u.role],
  ["Status", (u) => u.status], ["Brand/Company", (u) => u.brandName || u.companyName || "N/A"],
  ["University", (u) => u.university?.name || u.universityName || "N/A"], ["Roll No", (u) => u.rollNo || "N/A"],
  ["Referral Code", (u) => u.referralCode || "N/A"], ["Referral Count", (u) => u.referralCount || 0],
  ["Referred By", (u) => u.referredBy?.name || "None"], ["Is VIP", (u) => (u.isVip ? "Yes" : "No")],
  ["Is Alumni", (u) => (u.isAlumni ? "Yes" : "No")], ["Card Status", (u) => u.cardStatus || "None"],
  ["Payment Status", (u) => u.paymentStatus || "None"], ["Joined Date", (u) => (u.createdAt ? new Date(u.createdAt).toISOString().slice(0, 10) : "")],
  ["Has Logo", (u) => (u.logo ? "Yes" : "No")],
];
// a cell: quoted when needed; a leading = + - @ is prefixed with ' so a spreadsheet never runs it as a formula
function csvCell(v) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** writes the CSV of every matching row to res (a cursor: the list is never held in memory) → rows written */
async function csv(models, role, query, res, { batch = EXPORT_BATCH } = {}) {
  const { filter } = await context(models, role, query);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${role}_report_${new Date().toISOString().slice(0, 10)}.csv"`);
  res.write("\ufeff" + CSV_COLUMNS.map(([h]) => csvCell(h)).join(",") + "\r\n");
  // batches of 500 in the list's order: at most one batch in memory, written as it arrives
  let n = 0;
  for (let skip = 0; ; skip += batch) {
    const rows = await models.User.find(filter).select(LIST_FIELDS).populate("university", "name").populate("referredBy", "name")
      .sort(sortOf(query)).collation({ locale: "en", strength: 2 }).skip(skip).limit(batch).lean();
    for (const u of rows) {
      const ok = res.write(CSV_COLUMNS.map(([, f]) => csvCell(f(u))).join(",") + "\r\n");
      n++;
      if (!ok) await new Promise((r) => res.once("drain", r));
    }
    if (rows.length < batch) break;
  }
  res.end();
  return n;
}

module.exports = { list, ids, csv, buildFilter, stats, facets, universityKeyOf, directory, ROLES, DEFAULT_PAGE, MAX_PAGE, LIST_FIELDS, csvCell };
