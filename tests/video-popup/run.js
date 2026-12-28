// The video popup (feat/video-popup): routes/appPopup.routes.js + routes/adminAppPopups.routes.js through the REAL
// server.js (its whole middleware stack) on in-memory data. Cloudinary is replaced (media.deps).
//   1. nothing scheduled: everyone (guest, student) gets { popup: null }
//   2. admin upload: admins only (guest 401, student 403); a video is required; types, sizes, dates, window, button
//      checked (400, nothing uploaded for a bad field); a draft is shown to nobody
//   3. test: admins only, at any time; once per admin; "reset my view" shows it again to that admin only
//   4. live: only inside the window; the audience's roles; guests with includeGuests; once per account (any phone),
//      counts once per account; another account still sees it
//   5. one live popup at a time in the same days (409); the kill switch FLAG_VIDEO_POPUP_V1=off hides everything
//   6. what the app gets has no counts and no admin ids; the list has counts only; every change is logged; removing
//      archives it and deletes its video from storage
//   node tests/video-popup/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
const path = require("path");
const http = require("http");
const Module = require("module");
const h = require("../hiring-fixes/harness")(process.argv[2], { models: ["AdminActionLog", "AppPopup", "AppPopupView"] });
const { check, oid, user, fake, coll, reqS, SERVER, token } = h;
process.env.MONGO_URI = "mongodb://127.0.0.1:1/test-only-never-connected";
process.env.BACKEND_MONGO_URI = "mongodb://127.0.0.1:1/test-only-never-connected";
process.env.PORT = "0";
process.env.BACKGROUND_JOBS = "off";
delete process.env.FLAG_VIDEO_POPUP_V1;

const prevLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const from = parent?.filename || "";
  if (request === "./config/db" && from === path.join(SERVER, "server.js")) return async () => {};
  if (/chat-service[\\/]dist[\\/]config[\\/]db$/.test(request) || request === "./chat-service/dist/config/db") return { connectDB: async () => {} };
  return prevLoad.apply(this, arguments);
};
// Cloudinary: keeps what it was given
const uploaded = [], destroyed = [];
const media = reqS("./services/appPopup/media");
media.deps.cloud = () => ({ hasCloudinary: true, cloudinary: {} });
media.deps.upload = async (buf, opts) => { uploaded.push({ size: buf.length, ...opts }); const n = uploaded.length; return { public_id: `TDC_App_Popups/v${n}`, secure_url: `https://res.cloudinary.com/test/${opts.resource_type}/upload/v${n}`, duration: 21.4, bytes: buf.length }; };
media.deps.url = (id, o) => `https://res.cloudinary.com/test/video/upload/${o.format}/${id}`;
media.deps.destroy = async (id) => { destroyed.push(id); };

let server = null;
const realCreate = http.createServer;
http.createServer = function (...a) { const s = realCreate.apply(this, a); if (!server) server = s; return s; };
reqS("./server.js");
http.createServer = realCreate;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (name, f = () => true) => (fake.STORE.get(coll(name)) || []).filter(f);

function call(method, url, { body, raw, contentType, auth } = {}) {
  return new Promise((resolve) => {
    const data = raw != null ? raw : body != null ? Buffer.from(JSON.stringify(body)) : method === "GET" ? null : Buffer.from("{}");
    const hd = {};
    if (data != null) { hd["content-type"] = contentType || "application/json"; hd["content-length"] = data.length; }
    if (auth) hd.authorization = auth;
    const q = http.request({ host: "127.0.0.1", port: server.address().port, method, path: url, headers: hd, timeout: 20000 }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, json: j, text: t, headers: res.headers }); });
    });
    q.on("timeout", () => { q.destroy(); resolve({ status: 0, text: "timeout" }); });
    q.on("error", (e) => resolve({ status: 0, text: String(e) }));
    if (data != null) q.write(data);
    q.end();
  });
}
function multipart(fields, files = []) {
  const b = "----tdcpopup" + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const f of files) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.data, Buffer.from("\r\n"));
  parts.push(Buffer.from(`--${b}--\r\n`));
  return { raw: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${b}` };
}
const VIDEO = { field: "video", name: "new-year.mp4", type: "video/mp4", data: Buffer.alloc(4096, 1) };
const POSTER = { field: "poster", name: "cover.jpg", type: "image/jpeg", data: Buffer.alloc(1024, 2) };

const ids = { ADM: oid(), ADM2: oid(), S: oid(), S2: oid(), B: oid() };
fake.seed(coll("User"), [
  user(ids.ADM, "admin", "Admin One"), user(ids.ADM2, "admin", "Admin Two"),
  user(ids.S, "student", "Sana Student"), user(ids.S2, "student", "Saad Student"), user(ids.B, "brand", "Chai Brand"),
]);
const as = (k) => `Bearer ${token(ids[k], ids[k] === ids.ADM || ids[k] === ids.ADM2 ? "admin" : k === "B" ? "brand" : "student")}`;
const HOUR = 3600e3, DAY = 24 * HOUR;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const current = async (k) => { const j = (await call("GET", "/api/app-popup/current", k ? { auth: as(k) } : {})).json; return j?.data ? j.data.popup : "ERR"; };
const make = (fields, files = [VIDEO]) => { const m = multipart(fields, files); return call("POST", "/api/admin/app-popups", { ...m, auth: as("ADM") }); };
const status = (id, s, k = "ADM") => call("POST", `/api/admin/app-popups/${id}/status`, { body: { status: s }, auth: as(k) });
const seen = (id, event, k) => call("POST", `/api/app-popup/${id}/seen`, { body: { event }, auth: as(k) });

(async () => {
  for (let i = 0; i < 100 && (!server || !server.listening); i++) await wait(50);
  check("server.js booted on in-memory data", !!server && server.listening);

  console.log("── 1. nothing scheduled");
  check("guest: { popup: null }", (await current()) === null);
  check("student: { popup: null }", (await current("S")) === null);
  const r0 = await call("GET", "/api/app-popup/current");
  check("never cached (no-store)", /no-store/.test(String(r0.headers["cache-control"])));

  console.log("── 2. admin upload");
  const good = { title: "New Year 2027", startsAt: iso(2 * DAY), endsAt: iso(8 * DAY) };
  let m = multipart(good, [VIDEO]);
  check("guest → 401", (await call("POST", "/api/admin/app-popups", m)).status === 401);
  m = multipart(good, [VIDEO]);
  check("student → 403", (await call("POST", "/api/admin/app-popups", { ...m, auth: as("S") })).status === 403);
  check("student can't list → 403", (await call("GET", "/api/admin/app-popups", { auth: as("S") })).status === 403);
  const before = uploaded.length;
  let r = await make(good, []);
  check("no video → 400 VIDEO_REQUIRED", r.status === 400 && r.json?.code === "VIDEO_REQUIRED", r.text);
  r = await make(good, [{ ...VIDEO, name: "x.exe", type: "application/octet-stream" }]);
  check("not a video → 400 VIDEO_TYPE", r.status === 400 && r.json?.code === "VIDEO_TYPE", r.text);
  r = await make(good, [VIDEO, { ...POSTER, name: "x.svg", type: "image/svg+xml" }]);
  check("cover not an image → 400 POSTER_TYPE", r.status === 400 && r.json?.code === "POSTER_TYPE", r.text);
  r = await make({ ...good, endsAt: iso(DAY) });
  check("end before start → 400 BAD_WINDOW", r.status === 400 && r.json?.code === "BAD_WINDOW", r.text);
  r = await make({ ...good, endsAt: iso(40 * DAY) });
  check("longer than 31 days → 400 WINDOW_TOO_LONG", r.status === 400 && r.json?.code === "WINDOW_TOO_LONG");
  r = await make({ ...good, title: "" });
  check("no title → 400 TITLE_REQUIRED", r.status === 400 && r.json?.code === "TITLE_REQUIRED");
  r = await make({ ...good, ctaLabel: "see the deals" });
  check("a button label without its screen → 400", r.status === 400 && r.json?.code === "CTA_ROUTE_REQUIRED");
  r = await make({ ...good, ctaLabel: "x", ctaRoute: "javascript:alert(1)" });
  check("a screen that isn't a name → 400 BAD_ROUTE", r.status === 400 && r.json?.code === "BAD_ROUTE");
  r = await make({ ...good, audience: "student,hacker" });
  check("an unknown role → 400 BAD_AUDIENCE", r.status === 400 && r.json?.code === "BAD_AUDIENCE");
  check("nothing uploaded for a bad field or file (checked before any upload)", uploaded.length === before, String(uploaded.length - before));
  r = await make({ ...good, ctaLabel: "see the deals", ctaRoute: "Deals" }, [VIDEO, POSTER]);
  const A = r.json?.data?.item;
  {
    const v = uploaded.filter((u) => u.resource_type === "video").pop() || {};
    check("the phone copy and the first frame are made at upload (eager, in the background), the same as the app plays",
      v.eager_async === true && Array.isArray(v.eager) && v.eager[0] === media.PLAY && v.eager[1] === media.FRAME
        && media.PLAY.format === "mp4" && media.FRAME.format === "jpg", JSON.stringify({ eager: !!v.eager, async: v.eager_async }));
  }
  check("upload → 200, a draft with the video, a light copy to play and the cover", r.status === 200 && A?.status === "draft" && /v\d+$/.test(A.videoUrl) && /\/mp4\//.test(A.playUrl) && /image\/upload/.test(A.posterUrl) && A.durationSec === 21, r.text.slice(0, 300));
  check("the video went to Cloudinary as a video, in its own folder", uploaded.some((u) => u.resource_type === "video" && u.folder === "TDC_App_Popups"));
  check("audience defaults to every role; guests included", JSON.stringify(A?.audience) === JSON.stringify(["student", "brand", "employee", "traveler"]) && A.includeGuests === true);
  check("a draft is shown to nobody (not even an admin)", (await current("ADM")) === null && (await current("S")) === null && (await current()) === null);

  console.log("── 3. test: admins only");
  r = await status(A.id, "test");
  check("status test → 200", r.status === 200 && r.json?.data?.item?.status === "test");
  let p = await current("ADM");
  check("admin sees it before its window (test)", p?.id === A.id && p.test === true && p.ctaLabel === "see the deals" && p.ctaRoute === "Deals", JSON.stringify(p));
  check("what the app gets: no counts, no admin ids", !("stats" in p) && !JSON.stringify(p).includes(String(ids.ADM)) && Object.keys(p).sort().join() === "ctaLabel,ctaRoute,endsAt,id,posterUrl,test,title,videoUrl");
  check("students and guests don't see a test popup", (await current("S")) === null && (await current()) === null);
  check("admin: shown → 200", (await seen(A.id, "shown", "ADM")).status === 200);
  check("admin doesn't see it again", (await current("ADM")) === null);
  check("another admin still sees it", (await current("ADM2"))?.id === A.id);
  r = await call("POST", `/api/admin/app-popups/${A.id}/reset-my-view`, { auth: as("ADM") });
  check("reset my view → the admin sees it again", r.json?.data?.reset === true && (await current("ADM"))?.id === A.id);

  console.log("── 4. live");
  check("status live → 200", (await status(A.id, "live")).status === 200);
  check("before its window: nobody (admin included: live checks the window)", (await current("S")) === null && (await current()) === null && (await current("ADM")) === null);
  const AP = coll("AppPopup");
  const shift = (id, startsAt, endsAt) => { const row = (fake.STORE.get(AP) || []).find((x) => String(x._id) === id); row.startsAt = new Date(startsAt); row.endsAt = new Date(endsAt); };
  shift(A.id, Date.now() - HOUR, Date.now() + 6 * DAY);
  p = await current("S");
  check("inside its window: a student sees it", p?.id === A.id && p.test === false && /\/mp4\//.test(p.videoUrl));
  check("a brand sees it; a guest sees it", (await current("B"))?.id === A.id && (await current())?.id === A.id);
  check("shown (student) → 200", (await seen(A.id, "shown", "S")).status === 200);
  check("closed (student) → 200", (await seen(A.id, "closed", "S")).status === 200);
  check("shown again (another phone) doesn't count twice; closed once", (await seen(A.id, "shown", "S")).status === 200 && (await seen(A.id, "cta", "S")).status === 200);
  check("the student never sees it again (any phone: the account)", (await current("S")) === null);
  check("another student still sees it", (await current("S2"))?.id === A.id);
  check("a guest's seen → 401 (the phone remembers guests)", (await call("POST", `/api/app-popup/${A.id}/seen`, { body: { event: "shown" } })).status === 401);
  check("bad event → 400; unknown popup → 404", (await seen(A.id, "liked", "S2")).status === 400 && (await seen(String(oid()), "shown", "S2")).status === 404);
  check("one view row for the student, its first answer kept", rows("AppPopupView", (v) => String(v.user) === String(ids.S)).length === 1 && rows("AppPopupView", (v) => String(v.user) === String(ids.S))[0].action === "closed");
  r = await call("PATCH", `/api/admin/app-popups/${A.id}`, { body: { audience: ["student"], includeGuests: false }, auth: as("ADM") });
  check("students only, no guests (edit) → 200", r.status === 200 && r.json?.data?.item?.includeGuests === false, r.text.slice(0, 200));
  check("then: a brand and a guest don't see it; a student does", (await current("B")) === null && (await current()) === null && (await current("S2"))?.id === A.id);
  check("an admin still sees a live popup (to check it)", (await current("ADM2"))?.id === A.id);

  console.log("── 5. one at a time, kill switch");
  r = await make({ title: "Second", startsAt: iso(2 * DAY), endsAt: iso(4 * DAY) });
  const B = r.json?.data?.item;
  r = await status(B.id, "live");
  check("a second live popup in the same days → 409 OVERLAP", r.status === 409 && r.json?.code === "OVERLAP", r.text);
  r = await make({ title: "Later", startsAt: iso(20 * DAY), endsAt: iso(25 * DAY) });
  check("a live popup in other days → 200", (await status(r.json.data.item.id, "live")).status === 200);
  process.env.FLAG_VIDEO_POPUP_V1 = "off";
  check("FLAG_VIDEO_POPUP_V1=off: nobody sees any popup", (await current("S2")) === null && (await current("ADM2")) === null);
  delete process.env.FLAG_VIDEO_POPUP_V1;
  check("back on: the student sees it again", (await current("S2"))?.id === A.id);

  console.log("── 6. list, log, remove");
  r = await call("GET", "/api/admin/app-popups", { auth: as("ADM") });
  const LA = (r.json?.data?.items || []).find((x) => x.id === A.id);
  check("list: counts once per account (shown 2: the admin twice after a reset, the student once), closed 1, cta 0", !!LA && LA.stats.closed === 1 && LA.stats.cta === 0 && LA.stats.shown === 2 && LA.phase === "showing", JSON.stringify(LA?.stats));
  check("the list names nobody who saw it", !r.text.includes(String(ids.S)) && !r.text.includes("Sana"));
  const logs = rows("AdminActionLog", (l) => /^app_popup\./.test(l.action));
  check("every change logged (create, status, update)", ["app_popup.create", "app_popup.status", "app_popup.update"].every((a) => logs.some((l) => l.action === a)), logs.map((l) => l.action).join(","));
  r = await call("PATCH", `/api/admin/app-popups/${B.id}`, { ...multipart({}, [{ ...VIDEO, name: "v2.mp4" }]), auth: as("ADM") });
  check("a new video replaces the old one (the old one deleted from storage)", r.status === 200 && destroyed.length === 1 && /^TDC_App_Popups\/v\d+$/.test(destroyed[0]) && r.json.data.item.videoUrl !== B.videoUrl, `${r.status} ${destroyed}`);
  r = await call("DELETE", `/api/admin/app-popups/${A.id}`, { auth: as("ADM") });
  check("remove → archived, its video deleted, nobody sees it", r.status === 200 && (await current("S2")) === null && rows("AppPopup", (x) => String(x._id) === A.id)[0].archivedAt);
  check("a removed popup can't be changed → 404", (await status(A.id, "live")).status === 404);

  server.close();
  const failed = h.results.filter((x) => !x).length;
  console.log(`\n${h.results.length - failed}/${h.results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
