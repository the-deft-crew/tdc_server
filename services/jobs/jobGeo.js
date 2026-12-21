// services/jobs/jobGeo.js — where a job is, for "near me" on the Jobs screen (feat/jobs-near-me).
//
// A job's map point (Job.geo, GeoJSON [lng, lat], 2dsphere index):
//   - Remote jobs: no point, ever.
//   - otherwise its city's centre (geoSource "city", geoPrecision "city"): approximate, shown as "~in Karachi", never
//     as a distance in km.
//   - when the employer gave an area / branch (Job.area) and GEOCODER_API_KEY is set, the existing geocoder
//     (services/geo/geocoder.js) replaces it in the background with the area's point (geoSource "geocoded",
//     geoPrecision "area" | "exact"). No key: city centres only, no paid calls.
//   - a point set by hand (geoSource "manual") is never replaced.
// Jobs without a point yet (before scripts/backfill-job-geo.js runs) still show in "near me" through their city.
//
// The student's position: rounded on the server to 2 decimals (about 1 km) before any use; never stored, never logged,
// never shown to employers. Only the distance to each job goes back to the student who asked.
const { CITIES, citySlugOf } = require("./jobCities");

const EARTH_KM = 6371.0088;
const NEAR_KM = 40;

// city centres (city hall / main square), the 20 cities of services/jobs/jobCities.js
const CITY_CENTRES = {
  karachi: [24.8607, 67.0011],
  lahore: [31.5204, 74.3587],
  islamabad: [33.6844, 73.0479],
  rawalpindi: [33.5651, 73.0169],
  faisalabad: [31.4504, 73.135],
  multan: [30.1575, 71.5249],
  peshawar: [34.0151, 71.5249],
  quetta: [30.1798, 66.975],
  sialkot: [32.4945, 74.5229],
  gujranwala: [32.1877, 74.1945],
  hyderabad: [25.396, 68.3578],
  abbottabad: [34.1688, 73.2215],
  sargodha: [32.074, 72.6861],
  bahawalpur: [29.3544, 71.6911],
  sukkur: [27.7052, 68.8574],
  larkana: [27.557, 68.2264],
  gujrat: [32.5731, 74.0789],
  sheikhupura: [31.7167, 73.985],
  jhelum: [32.9425, 73.7257],
  sahiwal: [30.6682, 73.1114],
};
const label = (slug) => (slug ? slug[0].toUpperCase() + slug.slice(1) : "");

const rad = (d) => (d * Math.PI) / 180;
/** great-circle distance in km between [lat, lng] pairs */
function distanceKm(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round2 = (n) => Math.round(n * 100) / 100;
/** "24.8607,67.0011" → { lat, lng } rounded to 2 decimals (~1 km), or null when not a valid point in range */
function parseNear(value) {
  if (typeof value !== "string" || value.length > 60) return null;
  const parts = value.split(",");
  if (parts.length !== 2) return null;
  const lat = Number(parts[0]);
  const lng = Number(parts[1]);
  if (!parts[0].trim() || !parts[1].trim() || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat: round2(lat), lng: round2(lng) };
}

/** the cities whose centre is within km of the point */
const citiesNear = (pos, km = NEAR_KM) => CITIES.filter((c) => CITY_CENTRES[c] && distanceKm([pos.lat, pos.lng], CITY_CENTRES[c]) <= km);

/** the nearest supported city to a point (for "your city" when the phone gives no name), within 60 km, else "" */
function nearestCity(pos, maxKm = 60) {
  let best = "";
  let bestKm = Infinity;
  for (const c of CITIES) {
    const km = distanceKm([pos.lat, pos.lng], CITY_CENTRES[c]);
    if (km < bestKm) { best = c; bestKm = km; }
  }
  return bestKm <= maxKm ? best : "";
}

/** the city-centre point fields for a job (sync), or null when it has no point (remote, or no known city) */
function centreFields({ citySlug, location, locationType }) {
  if (locationType === "Remote") return null;
  const slug = citySlug || citySlugOf(location);
  const c = CITY_CENTRES[slug];
  if (!c) return null;
  return { geo: { type: "Point", coordinates: [c[1], c[0]] }, geoSource: "city", geoPrecision: "city", geoCity: slug, geoUpdatedAt: new Date() };
}
const GEO_FIELDS = ["geo", "geoSource", "geoPrecision", "geoCity", "geoUpdatedAt"];

/** the area text sent to the geocoder ("" = nothing to geocode) */
const cleanArea = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120);

/** after a job is saved with a new area: replace the centre with the area's point, in the background (key set only) */
function geocodeArea(Job, job) {
  try {
    const geocoder = require("../geo/geocoder");
    const area = cleanArea(job.area);
    const slug = job.citySlug || citySlugOf(job.location);
    if (!area || job.locationType === "Remote" || !CITY_CENTRES[slug] || !geocoder.hasKey()) return false;
    geocoder.geocodeInBackground(Job, job._id, [area], { city: label(slug) });
    return true;
  } catch {
    return false;
  }
}

/** the Mongo clause for "within km of pos": a job's own point, or (no point yet) a city whose centre is in range */
function nearClause(pos, km = NEAR_KM) {
  return {
    $or: [
      { geo: { $geoWithin: { $centerSphere: [[pos.lng, pos.lat], km / EARTH_KM] } } },
      { geo: { $exists: false }, citySlug: { $in: citiesNear(pos, km) } },
    ],
  };
}

/** a listed job's distance from pos: { distanceKm, approx, nearCity } (approx = only its city is known) */
function distanceOf(job, pos) {
  const c = job.geo?.coordinates;
  const own = Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]);
  const approx = !own || job.geoPrecision === "city" || job.geoSource === "city";
  const point = own ? [c[1], c[0]] : CITY_CENTRES[job.citySlug];
  if (!point) return { distanceKm: null, approx: true, nearCity: job.citySlug || "" };
  return { distanceKm: Math.round(distanceKm([pos.lat, pos.lng], point) * 10) / 10, approx, nearCity: job.geoCity && CITY_CENTRES[job.geoCity] ? job.geoCity : job.citySlug || "" };
}

module.exports = { CITY_CENTRES, EARTH_KM, NEAR_KM, distanceKm, parseNear, citiesNear, nearestCity, centreFields, GEO_FIELDS, cleanArea, geocodeArea, nearClause, distanceOf, label };
