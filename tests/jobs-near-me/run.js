// feat/jobs-near-me, on in-memory data (no database, no network, no .env):
//   1. tabs: counts { all, easyApply } for the same filters; easyApply=1 lists only jobs applied to on tdc
//   2. near me: 40 km around the student, nearest first; a real (area) point at 39 km is in, at 41 km out; city-centre
//      jobs and jobs without a point yet (their city) come back as "~in <city>" (distanceApprox), never a km figure
//      to trust; Islamabad also brings Rawalpindi (14 km apart); remote jobs out unless remote=1
//   3. remote chip: remote=1 adds remote jobs to the place; alone, remote jobs only
//   4. privacy: the position is rounded to ~1 km, never stored (no write anywhere), never logged (also on a failure),
//      the job's own point never leaves the server
//   5. old app: the same params as before → the same reply as before (no new keys, same jobs, same order); /public/tdc same
//   6. posting: a new job gets its city's centre; an area is geocoded only when the key is set (else the centre stays);
//      a remote job has no point; a manual point is never replaced; the employer can't write geo fields
//   7. suspension: a suspended employer's job is out of near me and the counts; university rules gate /public/all
//   8. the jobs site: apply=easy | company, counts, the easy-apply facet
//   9. the backfill script: dry run writes nothing; --apply writes city centres; counts and city names only
//   node tests/jobs-near-me/run.js [serverDir]
const h = require("../hiring-fixes/harness")(process.argv[2]);
const { call, check, rows, oid, user, token, coll, fake, reqS, start, finish, same } = h;

const jobGeo = reqS("./services/jobs/jobGeo");
const KM_PER_DEG = (jobGeo.EARTH_KM * Math.PI) / 180;
const DAY = 864e5;
const now = Date.now();
const ids = {};
for (const k of ["S", "E", "E2", "BAD", "A"]) ids[k] = oid();
fake.seed(coll("User"), [
  user(ids.S, "student", "sana", { city: "Lahore" }),
  user(ids.E, "employee", "hireco", { companyName: "HireCo" }),
  user(ids.E2, "employee", "otherco", { companyName: "OtherCo" }),
  user(ids.BAD, "employee", "badco", { companyName: "BadCo" }),
  user(ids.A, "admin", "admin"),
]);
// the student stands at (24.86, 67.00), already on the ~1 km grid; jobs due north at exact distances
const ME = { lat: 24.86, lng: 67.0 };
const north = (km) => ({ type: "Point", coordinates: [ME.lng, ME.lat + km / KM_PER_DEG] });
const J = {};
const job = (k, extra) => {
  J[k] = oid();
  return { _id: J[k], title: `Job ${k}`, department: "Eng", category: "Technology", location: "Karachi, Pakistan", citySlug: "karachi", locationType: "On-site", type: "Full-time", salary: "50k", email: "hr@hireco.test", description: "d", postedBy: ids.E, isExternal: false, active: true, skills: [], applicationDeadline: new Date(now + 20 * DAY), createdAt: new Date(now - 3600e3), ...extra };
};
fake.seed(coll("Job"), [
  job("at39", { geo: north(39), geoSource: "geocoded", geoPrecision: "area", geoCity: "karachi", area: "Gadap", createdAt: new Date(now - 5 * DAY) }),
  job("at41", { geo: north(41), geoSource: "geocoded", geoPrecision: "area", geoCity: "karachi", area: "Far", createdAt: new Date(now - 1 * DAY) }),
  job("at6", { geo: north(6), geoSource: "geocoded", geoPrecision: "exact", geoCity: "karachi", area: "Saddar", createdAt: new Date(now - 9 * DAY) }),
  job("khiCentre", { geo: { type: "Point", coordinates: [67.0011, 24.8607] }, geoSource: "city", geoPrecision: "city", geoCity: "karachi", createdAt: new Date(now - 2 * DAY) }),
  job("khiOld", { createdAt: new Date(now - 3 * DAY) }), // posted before this branch: no point yet
  job("khiExternal", { isExternal: true, externalUrl: "https://company.example/apply", createdAt: new Date(now - 4 * DAY) }),
  job("remote", { locationType: "Remote", citySlug: "", location: "Remote, Pakistan", createdAt: new Date(now - 6 * DAY) }),
  job("lahore", { citySlug: "lahore", location: "Lahore", geo: { type: "Point", coordinates: [74.3587, 31.5204] }, geoSource: "city", geoPrecision: "city", geoCity: "lahore", createdAt: new Date(now - 7 * DAY) }),
  job("isb", { citySlug: "islamabad", location: "Islamabad", geo: { type: "Point", coordinates: [73.0479, 33.6844] }, geoSource: "city", geoPrecision: "city", geoCity: "islamabad", postedBy: ids.E2 }),
  job("pindi", { citySlug: "rawalpindi", location: "Rawalpindi", postedBy: ids.E2 }), // no point yet: its city
  job("banned", { postedBy: ids.BAD, geo: north(3), geoSource: "geocoded", geoPrecision: "area", geoCity: "karachi", createdAt: new Date(now - 60e3) }),
  job("closed", { applicationDeadline: new Date(now - DAY), geo: north(2), geoSource: "geocoded", geoPrecision: "area" }),
]);
const T = { S: token(ids.S, "student"), E: token(ids.E, "employee"), A: token(ids.A, "admin") };
const titles = (r) => (r.json?.jobs || []).map((j) => j.title.replace(/^Job /, ""));
const byTitle = (r, k) => (r.json?.jobs || []).find((j) => j.title === `Job ${k}`);
const near = (lat, lng) => `near=${lat},${lng}`;

// every console line during the run, to prove the position never reaches a log
const logged = [];
for (const m of ["log", "info", "warn", "error", "debug"]) {
  const orig = console[m].bind(console);
  console[m] = (...a) => { logged.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")); orig(...a); };
}
const storeText = () => JSON.stringify([...fake.STORE.entries()]);

(async () => {
  const server = start();
  let r;

  console.log("── 1. tabs and counts (Karachi)");
  r = await call("GET", "/api/jobs/public/all?page=1&limit=30&city=karachi&counts=1", { tok: T.S });
  const allKhi = titles(r);
  check("all jobs in Karachi: tdc and company-site jobs, not Lahore / closed", r.status === 200 && allKhi.includes("khiExternal") && allKhi.includes("khiOld") && !allKhi.includes("lahore") && !allKhi.includes("closed"), allKhi.join(","));
  check("counts.all = the list's total", r.json?.counts?.all === r.json?.total, JSON.stringify(r.json?.counts));
  const easyCount = r.json?.counts?.easyApply;
  r = await call("GET", "/api/jobs/public/all?page=1&limit=30&city=karachi&easyApply=1&counts=1", { tok: T.S });
  check("easy apply tab: only jobs applied to on tdc", r.status === 200 && r.json.jobs.length > 0 && r.json.jobs.every((j) => j.isExternal === false) && !titles(r).includes("khiExternal"), titles(r).join(","));
  check("counts.easyApply = the easy apply list's total, same counts on both tabs", r.json?.counts?.easyApply === r.json?.total && easyCount === r.json.total && r.json.counts.all === allKhi.length, JSON.stringify(r.json?.counts));
  check("easy apply + all = easy apply ⊂ all", titles(r).every((t) => allKhi.includes(t)));

  console.log("── 2. near me (40 km)");
  const before = storeText();
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&${near(ME.lat, ME.lng)}&counts=1`, { tok: T.S });
  const n = titles(r);
  check("near me → 200, radius 40 km", r.status === 200 && r.json?.near?.radiusKm === 40, r.text.slice(0, 200));
  check("a real point at 39 km is in", n.includes("at39"), n.join(","));
  check("a real point at 41 km is out", !n.includes("at41"), n.join(","));
  check("39 km shown as 39 km, not approximate", byTitle(r, "at39")?.distanceKm === 39 && byTitle(r, "at39")?.distanceApprox === false, JSON.stringify(byTitle(r, "at39")));
  check("6 km shown as 6 km", byTitle(r, "at6")?.distanceKm === 6 && byTitle(r, "at6")?.distanceApprox === false);
  check("a city-centre job → approximate, \"~in karachi\"", byTitle(r, "khiCentre")?.distanceApprox === true && byTitle(r, "khiCentre")?.nearCity === "karachi");
  check("a job with no point yet → in through its city, approximate", byTitle(r, "khiOld")?.distanceApprox === true && byTitle(r, "khiOld")?.nearCity === "karachi");
  check("Lahore and Islamabad jobs out", !n.includes("lahore") && !n.includes("isb") && !n.includes("pindi"));
  check("remote jobs out of near me (chip off)", !n.includes("remote"));
  const dist = r.json.jobs.map((j) => j.distanceKm);
  check("nearest first", dist.every((d, i) => i === 0 || dist[i - 1] <= d), dist.join(","));
  check("near me + counts: all and easy apply for the same 40 km", r.json.counts?.all === r.json.total && r.json.counts.easyApply === r.json.jobs.filter((j) => j.isExternal === false).length, JSON.stringify(r.json.counts));
  check("the job's own map point never leaves the server", r.json.jobs.every((j) => !("geo" in j) && !("geoSource" in j) && !("geoPrecision" in j)));
  check("a student's distance only: no position echoed back", !r.text.includes("24.86") && !/"67(\.0+)?"|67\.00/.test(r.text));
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&${near(ME.lat, ME.lng)}&easyApply=1`, { tok: T.S });
  check("near me + easy apply tab: no company-site job", r.status === 200 && !titles(r).includes("khiExternal") && titles(r).includes("at39"), titles(r).join(","));
  r = await call("GET", `/api/jobs/public/all?page=2&limit=2&${near(ME.lat, ME.lng)}`, { tok: T.S });
  check("near me pages: page 2 continues by distance", r.status === 200 && r.json.page === 2 && r.json.jobs.length === 2 && r.json.jobs[0].distanceKm >= 0, titles(r).join(","));
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&${near(33.68, 73.05)}`, { tok: T.S });
  check("Islamabad: Islamabad and Rawalpindi jobs (14 km apart), approximate", titles(r).includes("isb") && titles(r).includes("pindi") && r.json.jobs.every((j) => j.distanceApprox), titles(r).join(","));
  check("Islamabad: no Karachi job", !titles(r).includes("at6") && !titles(r).includes("khiOld"));
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&near=999,1`, { tok: T.S });
  check("a bad position is ignored (the plain list, never an error)", r.status === 200 && !("near" in r.json) && r.json.jobs.length > 0);

  console.log("── 3. remote chip");
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&${near(ME.lat, ME.lng)}&remote=1`, { tok: T.S });
  check("near me + remote on: nearby and remote jobs", titles(r).includes("remote") && titles(r).includes("at39") && !titles(r).includes("at41"), titles(r).join(","));
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&city=lahore&remote=1`, { tok: T.S });
  check("Lahore + remote on: Lahore and remote jobs only", titles(r).sort().join(",") === "lahore,remote", titles(r).join(","));
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&remote=1`, { tok: T.S });
  check("all cities + remote on: remote jobs only", titles(r).join(",") === "remote", titles(r).join(","));

  console.log("── 4. privacy");
  const strip = (t) => t.replace(/,?"views":\d+/g, "");
  check("nothing written by near me (no position stored; only the jobs' view counts, as before)", strip(storeText()) === strip(before));
  check("the position is in no collection", !storeText().includes("24.86,") && !/"lat":24\.8/.test(storeText()));
  check("rounded to ~1 km on the server", jobGeo.parseNear("24.86071234,67.00113") .lat === 24.86 && jobGeo.parseNear("24.86071234,67.00113").lng === 67);
  const Job = reqS("./models/Job");
  const realFind = Job.find;
  Job.find = function () { throw Object.assign(new Error("boom with query near 24.8655 67.0044"), { name: "MongoServerError" }); };
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&near=24.8655,67.0044`, { tok: T.S });
  Job.find = realFind;
  check("a near me failure → 500 without the position", r.status === 500 && !r.text.includes("24.8") && !r.text.includes("67.00"), r.text.slice(0, 160));
  h.responses.pop(); // that 500 was on purpose
  check("no log line holds a student position", !logged.some((l) => /24\.86|24\.8655|67\.0044|33\.68,|73\.05/.test(l)), logged.filter((l) => /24\.86|67\.00/.test(l)).slice(0, 2).join(" | "));

  console.log("── 5. old app: same params, same reply");
  r = await call("GET", "/api/jobs/public/all?page=1&limit=30&scope=pakistan&city=karachi&search=", { tok: T.S });
  check("old params → the same keys as before", r.status === 200 && Object.keys(r.json).sort().join(",") === "jobs,page,scope,total,totalPages", Object.keys(r.json || {}).join(","));
  const order = titles(r);
  const expected = rows("Job", (j) => j.active && j.applicationDeadline > new Date() && (j.citySlug === "karachi") && j.locationType !== "Remote" || (j.citySlug === "karachi" && j.active && j.applicationDeadline > new Date()))
    .sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0) || b.createdAt - a.createdAt || String(a._id).localeCompare(String(b._id)))
    .map((j) => j.title.replace(/^Job /, ""));
  check("old params → same jobs, newest first as before (incl. the company-site job)", order.join(",") === expected.join(","), `${order.join(",")} vs ${expected.join(",")}`);
  check("old params → no distance fields", r.json.jobs.every((j) => !("distanceKm" in j)));
  r = await call("GET", "/api/jobs/public/all?page=1&limit=30&isExternal=false&city=karachi", { tok: T.S });
  check("old easy apply (isExternal=false) still works", r.status === 200 && r.json.jobs.every((j) => j.isExternal === false) && !("counts" in r.json));
  r = await call("GET", "/api/jobs/public/tdc?page=1&limit=30&city=karachi", { tok: T.S });
  check("/public/tdc unchanged: tdc jobs, no geo fields", r.status === 200 && r.json.jobs.length > 0 && r.json.jobs.every((j) => j.isExternal === false && !("geo" in j)) && Object.keys(r.json).sort().join(",") === "jobs,page,total,totalPages");
  r = await call("GET", `/api/jobs/public/job/${J.at6}`, { tok: T.S });
  check("one job: no map point, no contact email", r.status === 200 && !("geo" in r.json) && !("email" in r.json) && r.json.area === "Saddar");

  console.log("── 6. posting: the job's point");
  const base = { title: "New", department: "Eng", location: "Karachi", type: "Full-time", salary: "40k", email: "hr@hireco.test", description: "d", companyName: "HireCo" };
  const added = async (body) => { const x = await call("POST", "/api/jobs/add", { tok: T.A, body: { ...base, ...body } }); return x.json?.data?._id ? rows("Job", (j) => same(j._id, x.json.data._id))[0] : null; };
  let d = await added({ citySlug: "karachi", area: "  DHA   Phase 6 " });
  check("new job in Karachi → the city's centre (approximate)", d?.geoSource === "city" && d.geoPrecision === "city" && d.geo.coordinates[1] === 24.8607, JSON.stringify(d && d.geo));
  check("area stored tidy", d?.area === "DHA Phase 6");
  await new Promise((res) => setTimeout(res, 30));
  check("no geocoder key → no geocoding (no paid call), the centre stays", rows("Job", (j) => same(j._id, d._id))[0].geoSource === "city");
  d = await added({ citySlug: "lahore", locationType: "Remote" });
  check("a remote job → no point", d && !d.geo && !d.geoSource);
  d = await added({ citySlug: "" , location: "Somewhere" });
  check("no known city → no point", d && !d.geo);
  // with the key: the area is geocoded in the background (the geocoder's call stubbed here)
  process.env.GEOCODER_API_KEY = "test-only-not-a-key";
  const axios = reqS("axios");
  const prevGet = axios.get;
  let geocodeCalls = 0;
  axios.get = async (url, cfg) => {
    if (!/maps\.googleapis\.com/.test(url)) return prevGet(url, cfg);
    geocodeCalls++;
    return { data: { status: "OK", results: [{ types: ["sublocality"], geometry: { location: { lat: 24.8138, lng: 67.0636 }, location_type: "APPROXIMATE" }, address_components: [{ long_name: "Karachi", types: ["locality"] }, { long_name: "Pakistan", short_name: "PK", types: ["country"] }] }] } };
  };
  d = await added({ citySlug: "karachi", area: "DHA Phase 6" });
  await new Promise((res) => setTimeout(res, 50));
  let saved = rows("Job", (j) => same(j._id, d._id))[0];
  check("key set + area → geocoded in the background, area precision", geocodeCalls === 1 && saved.geoSource === "geocoded" && saved.geoPrecision === "area" && saved.geo.coordinates[0] === 67.0636, JSON.stringify({ geocodeCalls, g: saved.geo, s: saved.geoSource }));
  r = await call("PUT", `/api/jobs/update/${d._id}`, { tok: T.A, body: { title: "Renamed" } });
  await new Promise((res) => setTimeout(res, 30));
  check("an edit that doesn't move the job → no new geocoding, point kept", geocodeCalls === 1 && rows("Job", (j) => same(j._id, d._id))[0].geoSource === "geocoded");
  r = await call("PUT", `/api/jobs/update/${d._id}`, { tok: T.A, body: { citySlug: "lahore", location: "Lahore" } });
  await new Promise((res) => setTimeout(res, 50));
  saved = rows("Job", (j) => same(j._id, d._id))[0];
  check("moved to Lahore: the area's Karachi result is refused → Lahore's centre", r.status === 200 && geocodeCalls === 2 && saved.geoSource === "city" && saved.geoCity === "lahore", JSON.stringify({ s: saved.geoSource, c: saved.geoCity, geocodeCalls }));
  r = await call("PUT", `/api/jobs/update/${d._id}`, { tok: T.A, body: { locationType: "Remote" } });
  saved = rows("Job", (j) => same(j._id, d._id))[0];
  check("made remote → its point removed", r.status === 200 && !saved.geo && !saved.geoSource, JSON.stringify(saved.geo));
  r = await call("PUT", `/api/jobs/update/${d._id}`, { tok: T.A, body: { geo: { type: "Point", coordinates: [1, 1] }, geoSource: "manual", $unset: { area: 1 } } });
  saved = rows("Job", (j) => same(j._id, d._id))[0];
  check("geo fields can't be written through the form", !saved.geo && saved.geoSource !== "manual" && saved.area === "DHA Phase 6");
  fake.seed(coll("Job"), [job("manual", { geo: { type: "Point", coordinates: [67.1, 24.9] }, geoSource: "manual", geoPrecision: "exact" })]);
  r = await call("PUT", `/api/jobs/update/${J.manual}`, { tok: T.A, body: { area: "Clifton" } });
  saved = rows("Job", (j) => same(j._id, J.manual))[0];
  check("a manual point is never replaced", saved.geoSource === "manual" && saved.geo.coordinates[0] === 67.1);
  r = await call("POST", `/api/jobs/duplicate/${J.at6}`, { tok: T.A, body: {} });
  const copy = r.json?.data?._id && rows("Job", (j) => same(j._id, r.json.data._id))[0];
  check("a duplicate keeps the area's point (no new geocoding)", copy && copy.geoSource === "geocoded" && copy.area === "Saddar" && geocodeCalls === 2, JSON.stringify(copy && { s: copy.geoSource, a: copy.area }));
  axios.get = prevGet;
  delete process.env.GEOCODER_API_KEY;

  console.log("── 7. suspension and university rules");
  process.env.FLAG_ACCOUNT_STATUS_ENFORCE = "on";
  const suspension = reqS("./services/suspension");
  r = await call("GET", `/api/jobs/public/all?page=1&limit=50&${near(ME.lat, ME.lng)}&counts=1`, { tok: T.S });
  check("before: the employer's job is near (3 km)", titles(r).includes("banned"));
  const allBefore = r.json.counts.all;
  rows("User", (u) => same(u._id, ids.BAD))[0].accountStatus = "suspended";
  suspension.bustHidden();
  r = await call("GET", `/api/jobs/public/all?page=1&limit=50&${near(ME.lat, ME.lng)}&counts=1`, { tok: T.S });
  check("suspended employer → their job out of near me", r.status === 200 && !titles(r).includes("banned"), titles(r).join(","));
  check("…and out of the tab counts", r.json.counts.all === allBefore - 1, `${r.json.counts.all} vs ${allBefore}`);
  const gates = reqS("./services/featureGates");
  check("university rules: /public/all (all the new options) is in the jobs group", gates.classify("/api/jobs", "GET", "/public/all")?.group === "jobs");
  rows("User", (u) => same(u._id, ids.BAD))[0].accountStatus = "active";
  suspension.bustHidden();
  delete process.env.FLAG_ACCOUNT_STATUS_ENFORCE;

  console.log("── 8. the jobs site");
  const site = reqS("./services/jobsWeb/publicJobs");
  site._resetCache();
  const easy = await site.list({ apply: "easy", counts: "1", city: "karachi" });
  check("site: apply=easy → only tdc jobs", easy.jobs.length > 0 && easy.jobs.every((j) => j.external === false));
  check("site: counts for the two tabs", easy.counts && easy.counts.easyApply === easy.total && easy.counts.all > easy.total, JSON.stringify(easy.counts));
  const company = await site.list({ apply: "company", city: "karachi" });
  check("site: apply=company → only company-site jobs", company.jobs.length > 0 && company.jobs.every((j) => j.external === true));
  const plain = await site.list({ city: "karachi" });
  check("site: no apply → as before, no counts key", !("counts" in plain) && plain.total === easy.counts.all);
  const facets = await site.facets();
  check("site facets: easy apply count", typeof facets.easyApply === "number" && facets.easyApply > 0 && facets.easyApply < facets.total, JSON.stringify({ e: facets.easyApply, t: facets.total }));

  console.log("── 9. backfill");
  const { backfill, report } = reqS("./scripts/backfill-job-geo");
  const snapshot = JSON.stringify(rows("Job"));
  const dry = await backfill(Job, { apply: false, geocoder: reqS("./services/geo/geocoder"), delayMs: 0 });
  check("dry run: nothing written", JSON.stringify(rows("Job")) === snapshot);
  check("dry run counts: khiOld, khiExternal, pindi (+ closed / copies) need a centre; remote skipped; manual left", dry.cityCentre >= 3 && dry.remote >= 1 && dry.manual === 1 && dry.byCity.karachi >= 2 && dry.byCity.rawalpindi === 1, JSON.stringify(dry));
  const text = report(dry, { apply: false, keySet: false });
  check("report: counts and city names only (no titles, companies, emails, ids)", !/Job |HireCo|@|[0-9a-f]{24}/.test(text) && /Karachi: \d+/.test(text), text);
  const done = await backfill(Job, { apply: true, geocoder: reqS("./services/geo/geocoder"), delayMs: 0 });
  check("--apply: centres written", done.written === dry.cityCentre && rows("Job", (j) => same(j._id, J.khiOld))[0].geoSource === "city");
  check("--apply: remote and manual untouched", !rows("Job", (j) => same(j._id, J.remote))[0].geo && rows("Job", (j) => same(j._id, J.manual))[0].geoSource === "manual");
  const again = await backfill(Job, { apply: true, delayMs: 0 });
  check("run twice: nothing more to write", again.written === 0 && again.cityCentre === 0);
  r = await call("GET", `/api/jobs/public/all?page=1&limit=30&${near(ME.lat, ME.lng)}`, { tok: T.S });
  check("after the backfill: the old job is still near, approximate", byTitle(r, "khiOld")?.distanceApprox === true);

  console.log("── 10. easy apply: the cover letter is optional");
  r = await call("POST", `/api/jobs/apply/${J.at6}`, { tok: T.S, body: { fullName: "Sana Ali", email: "sana@test.local", phone: "03001234567" } });
  const app = rows("JobApplication", (a) => same(a.jobId, J.at6) && same(a.userId, ids.S))[0];
  check("apply with no cover letter → 201, saved with an empty one", r.status === 201 && app && app.coverLetter === "", r.text.slice(0, 160));
  r = await call("POST", `/api/jobs/apply/${J.khiOld}`, { tok: T.S, body: { fullName: "Sana Ali", email: "sana@test.local", phone: "03001234567", coverLetter: "I build React apps." } });
  check("…and one with a cover letter keeps it (older apps)", r.status === 201 && rows("JobApplication", (a) => same(a.jobId, J.khiOld))[0]?.coverLetter === "I build React apps.");
  r = await call("POST", `/api/jobs/apply/${J.at39}`, { tok: T.S, body: { fullName: "Sana Ali", email: "sana@test.local" } });
  check("…name, email and phone are still required", r.status === 500 || r.status === 400, String(r.status));
  if (r.status === 500) h.responses.pop(); // the model's own required check (as before this branch)

  finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
