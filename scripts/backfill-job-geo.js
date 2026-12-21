// scripts/backfill-job-geo.js — map points for jobs posted before "near me" (feat/jobs-near-me).
//
//   node scripts/backfill-job-geo.js            # dry run (default): reads and counts, NEVER writes
//   node scripts/backfill-job-geo.js --apply    # writes the points, then prints the same counts
//
// What it does (services/jobs/jobGeo.js):
//   - a job with no point and a known city (citySlug, else read from its location text) gets its city's centre
//     (geoSource "city": approximate, shown to students as "~in <city>")
//   - remote jobs get none; jobs with a manual point, or a point already, are left alone
//   - --apply with GEOCODER_API_KEY set: jobs with an area / branch are also geocoded (one request each, ~5 a second);
//     without the key: city centres only, nothing paid. The dry run never calls the geocoder.
// Prints counts and city names only: never a job, a company, a person or an address. Needs MONGO_URI.
const jobGeo = require("../services/jobs/jobGeo");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** the backfill itself (tests call this with their own Job model) → counts */
async function backfill(Job, { apply = false, geocoder = null, delayMs = 200 } = {}) {
  const count = { scanned: 0, alreadyHasPoint: 0, manual: 0, remote: 0, noCity: 0, cityCentre: 0, written: 0, areaToGeocode: 0, geocoded: 0, geocodeFailed: 0, byCity: {} };
  const jobs = await Job.find({ archivedAt: null }).select("_id citySlug location locationType area geo geoSource").lean();
  const areaJobs = [];
  for (const job of jobs) {
    count.scanned++;
    if (job.geoSource === "manual") { count.manual++; continue; }
    if (job.locationType === "Remote") { count.remote++; continue; }
    const hasPoint = Array.isArray(job.geo?.coordinates) && job.geo.coordinates.length === 2;
    const centre = jobGeo.centreFields(job);
    if (!centre && !hasPoint) { count.noCity++; continue; }
    if (centre && jobGeo.cleanArea(job.area) && job.geoSource !== "geocoded") areaJobs.push({ job, city: centre.geoCity });
    if (hasPoint) { count.alreadyHasPoint++; continue; }
    count.cityCentre++;
    count.byCity[centre.geoCity] = (count.byCity[centre.geoCity] || 0) + 1;
    if (apply) {
      const r = await Job.updateOne({ _id: job._id, geoSource: { $ne: "manual" }, geo: { $exists: false } }, { $set: centre });
      count.written += r.modifiedCount || r.nModified || 0;
    }
  }
  count.areaToGeocode = areaJobs.length;
  if (apply && geocoder && geocoder.hasKey()) {
    for (const { job, city } of areaJobs) {
      const v = await geocoder.geocodeDetailed(geocoder.buildAddress([jobGeo.cleanArea(job.area), jobGeo.label(city)]), { expectedCity: jobGeo.label(city) });
      if (v.status === "ok" && (await geocoder.saveGeo(Job, job._id, { ...v.point, precision: v.precision, matchedCity: city }))) count.geocoded++;
      else count.geocodeFailed++;
      if (delayMs) await sleep(delayMs);
    }
  }
  return count;
}

function report(count, { apply, keySet }) {
  const lines = [
    `${apply ? "[apply]" : "[dry run: nothing written]"} jobs scanned: ${count.scanned}`,
    `  city centre ${apply ? "written" : "to write"}: ${apply ? count.written : count.cityCentre}`,
    `  already have a point: ${count.alreadyHasPoint}`,
    `  manual points left alone: ${count.manual}`,
    `  remote (no point): ${count.remote}`,
    `  no known city (no point): ${count.noCity}`,
    `  with an area / branch: ${count.areaToGeocode}${apply ? (keySet ? ` (geocoded ${count.geocoded}, kept the centre ${count.geocodeFailed})` : " (geocoder key not set: kept the city centre)") : " (geocoded only with --apply and the geocoder key)"}`,
    "  by city:",
    ...Object.entries(count.byCity).sort((a, b) => b[1] - a[1]).map(([c, n]) => `    ${jobGeo.label(c)}: ${n}`),
  ];
  return lines.join("\n");
}

async function main() {
  require("dotenv").config();
  const apply = process.argv.includes("--apply");
  if (!process.env.MONGO_URI) {
    console.error("Refusing to run: MONGO_URI is not set.");
    process.exit(1);
  }
  const mongoose = require("mongoose");
  require("../config/dns").useServerDns();
  await require("../config/db")();
  const Job = require("../models/Job");
  if (apply) await Job.createIndexes(); // the 2dsphere index (no-op when it exists)
  const geocoder = require("../services/geo/geocoder");
  const count = await backfill(Job, { apply, geocoder });
  console.log(report(count, { apply, keySet: geocoder.hasKey() }));
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch(async (e) => {
    console.error("backfill-job-geo failed:", e.name || "Error");
    try { await require("mongoose").disconnect(); } catch {}
    process.exit(1);
  });
}

module.exports = { backfill, report };
