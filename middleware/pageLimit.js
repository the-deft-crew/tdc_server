// middleware/pageLimit.js — fix/api-hardening: one page-size rule for every /api route. A ?limit= / ?pageSize= that
// isn't a whole number ≥ 1 becomes 50; anything above 100 becomes 100; a ?page= below 1 or not a number becomes 1.
// No ?limit at all: the route's own default (unchanged). Exceptions (owner decision, 23 Dec), each keeping its own
// existing, already bounded maximum:
//   - admin routes (/api/admin/..., or any path with an /admin/ part): the portal loads e.g. every profile (5000)
//   - /api/brands: up to 200 (the store app asks for 200; installed versions can't change)
//   - /api/jobs/candidates/...: the portal's candidate lists (the route caps itself at 1000)
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const EXCEPTIONS = [
  { re: /^\/api\/admin(\/|$)|\/admin(\/|$)/i, max: null },
  { re: /^\/api\/brands(\/|$)/i, max: 200 },
  { re: /^\/api\/jobs\/candidates(\/|$)/i, max: null },
];
const SIZE_KEYS = ["limit", "pageSize"];

const whole = (v) => (typeof v === "string" && /^\d{1,9}$/.test(v.trim()) ? parseInt(v, 10) : NaN);

/** the query with the rule applied, or null when nothing changes */
function clamp(query, path) {
  if (!query || typeof query !== "object") return null;
  const ex = EXCEPTIONS.find((e) => e.re.test(path));
  if (ex && ex.max == null) return null;
  const max = ex ? ex.max : MAX_LIMIT;
  let out = null;
  for (const k of SIZE_KEYS) {
    if (!(k in query)) continue;
    const n = whole(Array.isArray(query[k]) ? query[k][0] : query[k]);
    const v = String(!Number.isFinite(n) || n < 1 ? DEFAULT_LIMIT : Math.min(n, max));
    if (query[k] !== v) (out ||= { ...query })[k] = v;
  }
  if ("page" in query) {
    const n = whole(Array.isArray(query.page) ? query.page[0] : query.page);
    const v = String(!Number.isFinite(n) || n < 1 ? 1 : n);
    if (query.page !== v) (out ||= { ...query }).page = v;
  }
  return out;
}

function pageLimit(req, res, next) {
  const path = (req.baseUrl || "") + (req.path || "");
  const q = clamp(req.query, path);
  // Express 5: req.query is a getter; give this request its own value
  if (q) Object.defineProperty(req, "query", { value: q, writable: true, configurable: true, enumerable: true });
  next();
}

module.exports = pageLimit;
module.exports.clamp = clamp;
module.exports.DEFAULT_LIMIT = DEFAULT_LIMIT;
module.exports.MAX_LIMIT = MAX_LIMIT;
