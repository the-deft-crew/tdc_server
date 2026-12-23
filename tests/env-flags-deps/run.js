// chore/env-flags-deps: .env.example names every env variable the code reads, the deprecated names are marked, the
// upload storage works without multer-storage-cloudinary, and the read-only RBAC shadow report counts correctly.
//   node tests/env-flags-deps/run.js [serverDir]
const fs = require("fs");
const path = require("path");
const dir = path.resolve(process.argv[2] || path.join(__dirname, "../.."));

let passed = 0, failed = 0;
const check = (name, ok, extra) => { if (ok) { passed++; console.log("PASS ", name); } else { failed++; console.log("FAIL ", name, extra || ""); } };

// a tiny stand-in for a mongoose model: find(filter).select().lean()
const model = (docs) => ({
  find(filter = {}) {
    const match = (d) => Object.entries(filter).every(([k, v]) => {
      if (v && typeof v === "object" && v.$gte) return d[k] >= v.$gte;
      return d[k] === v;
    });
    const out = docs.filter(match);
    const q = { select: () => q, lean: async () => out };
    return q;
  },
});

(async () => {
  console.log("── 1. .env.example");
  const example = fs.readFileSync(path.join(dir, ".env.example"), "utf8").split(/\r?\n/);
  const names = example.map((l) => l.replace(/^\s*#?\s*/, "")).filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l)).map((l) => l.split("=")[0]);
  const live = example.filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l)).map((l) => l.split("=")[0]);
  check("no name is listed twice", new Set(live).size === live.length, live.filter((n, i) => live.indexOf(n) !== i).join(", "));
  for (const n of ["MONGO_URI", "BACKEND_MONGO_URI", "JWT_SECRET"]) {
    const i = example.findIndex((l) => l.startsWith(n + "="));
    const comment = i > 0 ? example.slice(Math.max(0, i - 3), i).join(" ") : "";
    check(`${n} listed and marked REQUIRED`, i >= 0 && /REQUIRED/.test(comment + example[i]));
  }
  // every process.env.NAME the server code reads is in .env.example (FLAG_* rules are documented in config/featureFlags.js)
  const used = new Set();
  const PLATFORM = new Set(["NODE_ENV", "PORT", "TZ", "CI", "HOME", "npm_package_version", "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_GIT_COMMIT_SHA", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_SERVICE_NAME", "RAILWAY_DEPLOYMENT_ID", "RAILWAY_REPLICA_ID"]);
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (["node_modules", ".git", "tests", "scratch", "dist", "coverage"].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) for (const m of fs.readFileSync(p, "utf8").matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(m[1]);
    }
  };
  walk(dir);
  const missing = [...used].filter((n) => !PLATFORM.has(n) && !n.startsWith("FLAG_") && !n.startsWith("JOB_") && !names.includes(n)).sort();
  check(`every env name the code reads is in .env.example (${used.size} read)`, missing.length === 0, missing.join(", "));
  for (const n of ["SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET", "SHOPIFY_WEBHOOK_SECRET", "SHOPIFY_SHOP"]) {
    const i = example.findIndex((l) => l.replace(/^#\s*/, "").startsWith(n + "="));
    check(`${n} marked DEPRECATED`, i > 0 && /DEPRECATED/.test(example.slice(Math.max(0, i - 2), i + 1).join(" ")));
  }
  check(".env.example values are empty (names only, no secrets)", live.every((n) => {
    const l = example.find((x) => x.startsWith(n + "="));
    const v = l.slice(n.length + 1).trim();
    return v === "" || /^(true|false|on|off|\d+(\.\d+)?|[a-z]+(:[a-z]+)?|https?:\/\/localhost[^\s]*)$/i.test(v);
  }));

  console.log("── 2. flags");
  const flagsSrc = fs.readFileSync(path.join(dir, "config/featureFlags.js"), "utf8");
  check("headerSearch (read by no code) is marked DEPRECATED, not deleted", /DEPRECATED[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*headerSearch:/.test(flagsSrc));

  console.log("── 3. packages");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const dep = pkg.dependencies || {};
  check("multer-storage-cloudinary removed", !dep["multer-storage-cloudinary"]);
  check("xlsx removed, exceljs added", !dep.xlsx && !!dep.exceljs);
  const major = (n) => Number(String(require(path.join(dir, "node_modules", n, "package.json")).version).split(".")[0]);
  check("axios 1.x, nodemailer and cloudinary at their fixed versions", major("axios") === 1 && major("nodemailer") >= 7 && major("cloudinary") >= 2);

  console.log("── 4. utils/cloudinaryStorage.js (replaces multer-storage-cloudinary)");
  const { CloudinaryStorage } = require(path.join(dir, "utils/cloudinaryStorage.js"));
  const calls = [];
  const fakeCloud = {
    uploader: {
      upload_stream(opts, cb) {
        calls.push({ opts });
        const { PassThrough } = require("stream");
        const s = new PassThrough();
        let n = 0;
        s.on("data", (c) => { n += c.length; });
        s.on("end", () => cb(null, { secure_url: "https://res.example.test/x.jpg", bytes: n, public_id: "tdc/x" }));
        return s;
      },
      destroy(id, opts, cb) { calls.push({ destroy: id, opts }); (cb || (() => {}))(null, { result: "ok" }); return Promise.resolve({ result: "ok" }); },
    },
  };
  const storage = new CloudinaryStorage({ cloudinary: fakeCloud, params: async (req, file) => ({ folder: "tdc", resource_type: "auto", public_id: file.originalname }) });
  const { Readable } = require("stream");
  const info = await new Promise((resolve, reject) => storage._handleFile({}, { originalname: "a.jpg", stream: Readable.from([Buffer.from("hello")]) }, (e, i) => (e ? reject(e) : resolve(i))));
  check("upload → { path: secure_url, size, filename: public_id }", info.path === "https://res.example.test/x.jpg" && info.size === 5 && info.filename === "tdc/x", JSON.stringify(info));
  check("the params (folder, resource_type) reach Cloudinary", calls[0] && calls[0].opts.folder === "tdc" && calls[0].opts.resource_type === "auto");
  await new Promise((resolve) => storage._removeFile({}, { filename: "tdc/x" }, resolve));
  check("_removeFile destroys the upload", calls.some((c) => c.destroy === "tdc/x"));
  const failing = new CloudinaryStorage({ cloudinary: { uploader: { upload_stream: (o, cb) => { const { PassThrough } = require("stream"); const s = new PassThrough(); s.on("finish", () => cb(new Error("boom"))); s.resume(); return s; } } }, params: {} });
  const err = await new Promise((resolve) => failing._handleFile({}, { originalname: "b.jpg", stream: Readable.from([Buffer.from("x")]) }, (e) => resolve(e)));
  check("an upload error reaches multer", err && err.message === "boom");
  for (const f of ["config/cloudinary.js", "middleware/listingUpload.middleware.js", "routes/chatUpload.routes.js"]) {
    check(`${f} uses utils/cloudinaryStorage`, !/multer-storage-cloudinary/.test(fs.readFileSync(path.join(dir, f), "utf8")));
  }

  console.log("── 5. scripts/admin-rbac-shadow-report.js (read only)");
  const { report, flagSet } = require(path.join(dir, "scripts/admin-rbac-shadow-report.js"));
  check("flag not set → no", flagSet({}) === "no" && flagSet({ FLAG_ADMIN_RBAC_ENFORCE: "  " }) === "no");
  check("flag set → yes, whatever the value", flagSet({ FLAG_ADMIN_RBAC_ENFORCE: "on" }) === "yes" && flagSet({ FLAG_ADMIN_RBAC_ENFORCE: "off" }) === "yes");
  const now = new Date("2026-12-23T12:00:00Z");
  const day = (d) => new Date(now.getTime() - d * 864e5);
  const A1 = "a".repeat(24), A2 = "b".repeat(24);
  const shadow = model([
    { admin: A1, permission: "users.view", at: day(1) },
    { admin: A1, permission: "users.view", at: day(2) },
    { admin: A2, permission: "users.view", at: day(3) },
    { admin: A2, permission: "events.edit", at: day(6.9) },
    { admin: A1, permission: "brands.edit", at: day(8) }, // older than 7 days: not counted
  ]);
  const users = model([
    { _id: A1, role: "admin", adminAccess: { level: "member" } },
    { _id: A2, role: "admin", adminAccess: { level: "member", status: "suspended" } },
    { _id: "c".repeat(24), role: "admin" },
    { _id: "d".repeat(24), role: "student" },
  ]);
  const r = await report({ AdminAccessShadow: shadow, User: users }, now);
  check("7-day window: 4 rows, 2 admins", r.total === 4 && r.admins === 2, JSON.stringify(r));
  check("by permission, most first", JSON.stringify(r.byPermission) === JSON.stringify([{ permission: "users.view", rows: 3, admins: 2 }, { permission: "events.edit", rows: 1, admins: 1 }]));
  check("admin levels counted", r.levels.member === 1 && r.levels.suspended === 1 && r.levels.legacy === 1);
  const src = fs.readFileSync(path.join(dir, "scripts/admin-rbac-shadow-report.js"), "utf8");
  check("never prints the flag value", !/console\.log\([^)]*process\.env\.FLAG_ADMIN_RBAC_ENFORCE/.test(src) && !/\$\{\s*process\.env\.FLAG_ADMIN_RBAC_ENFORCE/.test(src));
  check("never writes (no create / update / delete / save calls)", !/\.(create|insertMany|updateOne|updateMany|deleteOne|deleteMany|findOneAndUpdate|save|bulkWrite)\(/.test(src));
  check("never prints ids or routes", !/\.where\b|r\.admin\b|_id\)\s*\}/.test(src.split("async function main")[1] || ""));

  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
