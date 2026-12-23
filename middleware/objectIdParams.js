// middleware/objectIdParams.js — fix/api-hardening: one check for every id in a route path. Wraps a router (every
// routes/*.js does: require("../middleware/objectIdParams")(express.Router())) so a :id, :wid or :<thing>Id that isn't
// a 24-character hex ObjectId gets 400 INVALID_ID before the handler runs, instead of a CastError → 500 (or a
// handler's own 404). A route whose param is not an ObjectId uses another name (e.g. /tooltips/:key/seen).
const ID_PARAMS = Object.freeze([
  "id", "wid",
  "jobId", "resumeId", "userId", "brandId", "offerId", "postId", "reportId", "branchId", "commentId",
  "applicationId", "targetUserId", "targetId", "regId", "eventId", "conversationId", "memberId", "listingId",
  "employerId", "documentId", "courseId", "studentId", "programId", "matchId", "logId", "inviteId",
  "connectionId", "codeId", "appId",
]);
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const isObjectId = (v) => typeof v === "string" && OBJECT_ID.test(v);

let refused = 0;
function check(req, res, next, value, name) {
  if (isObjectId(value)) return next();
  refused += 1;
  if (refused === 1 || refused % 100 === 0) console.warn(`[ids] refused a malformed :${name} count=${refused}`);
  const message = `${name} is not a valid id`;
  return res.status(400).json({ success: false, code: "INVALID_ID", message, error: message });
}

function objectIdParams(router) {
  for (const name of ID_PARAMS) router.param(name, check);
  return router;
}

module.exports = objectIdParams;
module.exports.ID_PARAMS = ID_PARAMS;
module.exports.isObjectId = isObjectId;
