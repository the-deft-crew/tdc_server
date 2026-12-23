// feat/admin-paging: the admin portal's student / brand / employer / traveler lists are paged on the server.
//   GET /api/admin/users/:role?page=…  one page (default 50, max 100) with search, status / referral / university /
//     city filters and sort; total, pages, the stat cards and the filter dropdowns with counts; the SAME rows and
//     numbers the portal's old in-browser filters gave (compared below with a copy of that code)
//   GET /api/admin/users/:role (no page): the old full array, unchanged (a portal not deployed yet keeps working)
//   GET /api/admin/users/:role/ids: every matching account (minimal fields) for "select all filtered"
//   GET /api/admin/users/:role/export.csv: every matching row, streamed (formula cells defused)
//   admins only; never a password, token or push token; indexes for the paged queries
//   node tests/admin-paging/run.js [serverDir]
const h = require("../hiring-fixes/harness")(process.argv[2], {
  extraRoutes: [["/api/admin", "./routes/admin.routes"]],
  models: ["University"],
});
const { reqS, call, check, oid, user, token, fake, coll } = h;

// ---------- seed ----------
const uniA = oid(), uniB = oid(), uniGone = oid();
const id = { admin: oid(), student: oid() };
fake.seed(coll("University"), [
  { _id: uniA, name: "Alpha University", aliases: ["AU", "Alpha Uni"], key: "alpha" },
  { _id: uniB, name: "Beta Institute & College", aliases: [], key: "beta" },
]);
const cities = ["Karachi", "karachi ", "Lahore", "", undefined, "Islamabad"];
const students = [];
for (let i = 0; i < 137; i++) {
  const extra = {
    status: i % 3 === 0 ? "Verified" : i % 3 === 1 ? "Pending" : "Not Verified",
    referralCount: [0, 1, 4, 5, 9, 10, 25, undefined][i % 8],
    isVip: i % 11 === 0,
    referralCode: `REF${String(i).padStart(3, "0")}`,
    createdAt: new Date(Date.UTC(2026, 0, 1) + i * 36e5),
    pushTokens: [{ token: `ExponentPushToken[t${i}]` }],
  };
  const c = cities[i % cities.length];
  if (c !== undefined) extra.city = c;
  // universities: by id, by a name the directory knows (an alias, other spacing/case), unknown names, nothing
  const u = i % 7;
  if (u === 0) extra.university = uniA;
  else if (u === 1) extra.universityName = "alpha  uni";
  else if (u === 2) extra.universityName = "Beta Institute and College";
  else if (u === 3) extra.universityName = "Gamma School";
  else if (u === 4) extra.universityName = "gamma school ";
  else if (u === 5) extra.university = uniGone; // points at a university no longer in the directory
  const name = i === 5 ? "Zara (formula) Khan" : `Student ${String(i).padStart(3, "0")}`;
  students.push({ ...user(oid(), "student", name, extra), email: `s${i}@test.local` });
}
students[7].name = "=HYPERLINK(\"x\")"; // a cell that a spreadsheet would run
const brands = Array.from({ length: 12 }, (_, i) => user(oid(), "brand", `Brand ${i}`, { brandName: `Shop ${String.fromCharCode(65 + i)}`, logo: i % 2 ? "https://img/logo.png" : "", status: i % 2 ? "Verified" : "Pending" }));
fake.seed(coll("User"), [user(id.admin, "admin", "Admin One"), ...students, ...brands]);
const T = { admin: token(id.admin, "admin"), student: token(students[0]._id, "student") };
const A = "/api/admin/users";

// ---------- the portal's old in-browser code (edu-boost src/screens/AdminUserList.js + portal/idSelection.js) ----------
const NONE = "__none__";
const normalized = (v) => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();
const directoryName = (v) => normalized(String(v || "").normalize("NFKD").replace(/\p{M}/gu, "").replace(/&/g, " and ").replace(/[^a-zA-Z0-9]+/g, " "));
const directoryList = [{ id: String(uniA), name: "Alpha University", aliases: ["AU", "Alpha Uni"] }, { id: String(uniB), name: "Beta Institute & College", aliases: [] }];
function resolver(directory) {
  const byId = new Map(), byName = new Map();
  for (const u of directory) { byId.set(String(u.id), u); for (const n of [u.name, ...(u.aliases || [])]) { const k = directoryName(n); if (!k) continue; if (!byName.has(k)) byName.set(k, u); else if (byName.get(k)?.id !== u.id) byName.set(k, null); } }
  return (user) => { const cur = user.university; const m = byId.get(String(cur?._id || cur?.id || cur || "")) || byName.get(directoryName(user.universityName || cur?.name)); return m ? { ...user, university: { _id: m.id, name: m.name } } : user; };
}
const universityKey = (u) => { const i = u?.university?._id || u?.university?.id || (u?.university && typeof u.university !== "object" ? u.university : null); const n = normalized(u?.universityName); return i ? String(i) : n ? `name:${n}` : NONE; };
const cityKey = (u) => { const c = normalized(u?.city); return c ? `city:${c}` : NONE; };
function oldFilter(all, f) {
  const rows = all.map(resolver(directoryList));
  const s = (f.q || "").toLowerCase();
  return rows.filter((u) => {
    const ms = [u.name, u.email, u.referralCode, u.brandName, u.companyName].some((x) => x?.toLowerCase().includes(s));
    const st = !f.status || f.status === "all" || (f.status === "verified" && u.status === "Verified") || (f.status === "pending" && u.status !== "Verified");
    const rc = u.referralCount || 0;
    const rf = !f.referral || f.referral === "all" || (f.referral === "high" && rc >= 10) || (f.referral === "medium" && rc >= 5 && rc < 10) || (f.referral === "low" && rc > 0 && rc < 5) || (f.referral === "none" && rc === 0);
    const un = !f.university || f.university === "all" || universityKey(u) === f.university;
    const ct = !f.city || f.city === "all" || cityKey(u) === f.city;
    return ms && st && rf && un && ct;
  });
}
const qs = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
const sameIds = (a, b) => JSON.stringify(a.map(String).sort()) === JSON.stringify(b.map(String).sort());

(async () => {
  const server = h.start();
  let r;

  console.log("── 1. access");
  r = await call("GET", `${A}/student?page=1`);
  check("no token: refused (403, like every admin route)", r.status === 401 || r.status === 403);
  r = await call("GET", `${A}/student?page=1`, { tok: T.student });
  check("a student: 403", r.status === 403);
  r = await call("GET", `${A}/nobody?page=1`, { tok: T.admin });
  check("unknown role: 400", r.status === 400);

  console.log("── 2. one page instead of everything");
  r = await call("GET", `${A}/student?page=1`, { tok: T.admin });
  check("page 1: 50 rows of 137, 3 pages", r.status === 200 && r.json.items.length === 50 && r.json.total === 137 && r.json.pages === 3 && r.json.page === 1 && r.json.pageSize === 50, JSON.stringify({ n: r.json?.items?.length, total: r.json?.total }));
  const p1 = r.json.items.map((x) => x._id);
  r = await call("GET", `${A}/student?page=3`, { tok: T.admin });
  check("last page: the 37 left", r.json.items.length === 37 && r.json.page === 3);
  const p3 = r.json.items.map((x) => x._id);
  r = await call("GET", `${A}/student?page=2`, { tok: T.admin });
  const p2 = r.json.items.map((x) => x._id);
  check("pages don't overlap and cover everyone", new Set([...p1, ...p2, ...p3]).size === 137);
  r = await call("GET", `${A}/student?page=99`, { tok: T.admin });
  check("a page past the end: the last page", r.json.page === 3 && r.json.items.length === 37);
  r = await call("GET", `${A}/student?page=1&pageSize=1000`, { tok: T.admin });
  check("pageSize is capped at 100", r.json.items.length === 100 && r.json.pageSize === 100);
  r = await call("GET", `${A}/student?page=0&pageSize=-5`, { tok: T.admin });
  check("bad page / pageSize: page 1, size 1", r.json.page === 1 && r.json.items.length === 1);
  const row = (await call("GET", `${A}/student?page=1&pageSize=100`, { tok: T.admin })).json.items[0];
  check("rows have what the table shows, never a password / push tokens", row && row.name && row.email && row.referralCode && !("password" in row) && !("pushTokens" in row));

  console.log("── 3. the same rows as the old in-browser filters");
  const cases = [
    {}, { q: "student 01" }, { q: "REF12" }, { q: "s4" }, { q: "(formula)" }, { q: ".*" },
    { status: "verified" }, { status: "pending" },
    { referral: "high" }, { referral: "medium" }, { referral: "low" }, { referral: "none" },
    { university: String(uniA) }, { university: String(uniB) }, { university: "name:gamma school" }, { university: String(uniGone) }, { university: NONE },
    { city: "city:karachi" }, { city: "city:lahore" }, { city: NONE },
    { status: "pending", referral: "low", university: String(uniA), city: "city:karachi" },
  ];
  for (const c of cases) {
    const want = oldFilter(students, c).map((u) => u._id);
    const got = (await call("GET", `${A}/student?${qs({ ...c, page: 1, pageSize: 100 })}`, { tok: T.admin })).json;
    const all = [...got.items];
    for (let p = 2; p <= got.pages; p++) all.push(...(await call("GET", `${A}/student?${qs({ ...c, page: p, pageSize: 100 })}`, { tok: T.admin })).json.items);
    check(`filter ${JSON.stringify(c)}: ${want.length} rows, same as before`, got.total === want.length && sameIds(all.map((x) => x._id), want), `${got.total} vs ${want.length}`);
  }

  console.log("── 4. sort");
  r = await call("GET", `${A}/student?page=1&pageSize=100&sort=name&dir=asc`, { tok: T.admin });
  const names = r.json.items.map((x) => x.name);
  check("name A–Z", names.every((n, i) => i === 0 || names[i - 1] <= n));
  r = await call("GET", `${A}/student?page=1&pageSize=100&referral=high&sort=referralCount&dir=desc`, { tok: T.admin });
  const refs = r.json.items.map((x) => x.referralCount).filter((v) => v != null);
  check("referrals, most first", refs.every((n, i) => i === 0 || refs[i - 1] >= n) && refs[0] === 25);
  r = await call("GET", `${A}/student?page=1&pageSize=5&sort=createdAt&dir=desc`, { tok: T.admin });
  check("newest first", String(r.json.items[0]._id) === String(students[136]._id));
  r = await call("GET", `${A}/student?page=1&pageSize=5&sort=password`, { tok: T.admin });
  check("an unknown sort field: by name", r.status === 200 && r.json.items[0].name <= r.json.items[1].name);

  console.log("── 5. stat cards and filter dropdowns");
  r = await call("GET", `${A}/student?page=1&q=nobody-matches`, { tok: T.admin });
  const s = r.json.stats;
  const n = (f) => students.filter(f).length;
  check("stats count the whole role, not the filter", r.json.total === 0 && s.total === 137 && s.verified === n((u) => u.status === "Verified") && s.pending === n((u) => u.status !== "Verified") && s.vip === n((u) => u.isVip) && s.topReferrers === n((u) => (u.referralCount || 0) >= 10) && s.totalReferrals === students.reduce((t, u) => t + (u.referralCount || 0), 0), JSON.stringify(s));
  const uni = r.json.facets.universities;
  const count = (v) => uni.find((o) => o.value === v)?.count;
  const resolved = students.map(resolver(directoryList));
  const ok = [String(uniA), String(uniB), "name:gamma school", String(uniGone), NONE].every((v) => count(v) === resolved.filter((u) => universityKey(u) === v).length);
  check("university options: directory first, then names, with the same counts", ok && uni[0].label === "Alpha University" && uni[1].label === "Beta Institute & College", JSON.stringify(uni));
  const cityOpts = r.json.facets.cities;
  check("city options: same keys and counts ('Karachi' and 'karachi ' together)", cityOpts.find((o) => o.value === "city:karachi")?.count === n((u) => normalized(u.city) === "karachi") && cityOpts.find((o) => o.value === NONE)?.count === n((u) => !normalized(u.city)), JSON.stringify(cityOpts));
  r = await call("GET", `${A}/brand?page=1`, { tok: T.admin });
  check("brands: 12, withLogo 6, no student dropdowns", r.json.total === 12 && r.json.stats.withLogo === 6 && r.json.facets.universities.length === 0);

  console.log("── 6. the old full list (no page): unchanged");
  r = await call("GET", `${A}/student`, { tok: T.admin });
  check("an array of all 137, as before", Array.isArray(r.json) && r.json.length === 137);

  console.log("── 7. select all filtered");
  r = await call("GET", `${A}/student/ids?status=pending&referral=low`, { tok: T.admin });
  const want = oldFilter(students, { status: "pending", referral: "low" });
  check("ids: every matching account (not just one page)", r.status === 200 && r.json.total === want.length && sameIds(r.json.ids.map((x) => x._id), want.map((u) => u._id)) && r.json.capped === false);
  check("ids carry only what the bulk actions need", r.json.ids.every((x) => !("email" in x) && !("phone" in x) && "status" in x && "name" in x));
  r = await call("GET", `${A}/student/ids`, { tok: T.student });
  check("ids: admins only", r.status === 403);

  console.log("── 8. CSV export (streamed)");
  r = await call("GET", `${A}/student/export.csv?university=${uniA}`, { tok: T.admin });
  const lines = r.text.replace(/^\ufeff/, "").trim().split("\r\n");
  const wantRows = oldFilter(students, { university: String(uniA) });
  check("export: a CSV of every matching row", r.status === 200 && /text\/csv/.test(r.headers["content-type"]) && /attachment; filename="student_report_/.test(r.headers["content-disposition"]) && lines.length === wantRows.length + 1, `${lines.length} lines`);
  check("export: the old Excel columns", lines[0] === "Full Name,Email,Phone,Role,Status,Brand/Company,University,Roll No,Referral Code,Referral Count,Referred By,Is VIP,Is Alumni,Card Status,Payment Status,Joined Date,Has Logo");
  r = await call("GET", `${A}/student/export.csv?q=HYPERLINK`, { tok: T.admin });
  check("export: a formula cell is defused", r.text.includes(`"'=HYPERLINK(""x"")"`), r.text.slice(0, 300));
  r = await call("GET", `${A}/student/export.csv`, { tok: T.student });
  check("export: admins only", r.status === 403);
  const svc = reqS("./services/admin/userList");
  {
    // batches of 50: 137 rows in 3 reads, each written as it arrives, none repeated or lost
    const chunks = [];
    const res = { setHeader() {}, write: (c) => { chunks.push(c); return true; }, once() {}, end() {} };
    const finds = [];
    const User = reqS("./models/User");
    const spy = { User: new Proxy(User, { get: (t, k) => (k === "find" ? (...a) => { finds.push(1); return t.find(...a); } : t[k]) }), University: reqS("./models/University") };
    const n = await svc.csv(spy, "student", {}, res, { batch: 50 });
    const body = chunks.slice(1).join("").trim().split("\r\n");
    check("export reads in batches (3 of 50 for 137 rows), every row once", n === 137 && body.length === 137 && new Set(body).size === 137 && finds.length >= 3, `${n} rows, ${finds.length} reads`);
  }
  check("csvCell: quotes, commas, newlines", svc.csvCell('a,"b"\nc') === '"a,""b""\nc"' && svc.csvCell("+92") === "'+92" && svc.csvCell(null) === "");

  console.log("── 9. indexes for the paged queries");
  const idx = reqS("./models/User").schema.indexes();
  const has = (field) => idx.some(([k, o]) => k.role === 1 && (k[field] === 1 || k[field] === -1) && o.collation && o.collation.locale === "en");
  check("role + name / email / createdAt / referralCount / brandName / companyName (case-insensitive)", ["name", "email", "createdAt", "referralCount", "brandName", "companyName"].every(has));
  const src = require("fs").readFileSync(require("path").join(h.SERVER, "services/admin/userList.js"), "utf8");
  check("the page query uses the same collation as those indexes", /\.collation\(\{ locale: "en", strength: 2 \}\)/.test(src));
  check("search is escaped (\".*\" matches nothing literal)", (await call("GET", `${A}/student?page=1&q=${encodeURIComponent(".*")}`, { tok: T.admin })).json.total === 0);

  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
