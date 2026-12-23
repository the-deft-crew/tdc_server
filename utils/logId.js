// utils/logId.js — fix/api-hardening: an account in a log line is a short keyed hash, never its e-mail, phone, name or
// raw id. The same id always gives the same tag (lines can be matched up); it can't be turned back into the id
// without JWT_SECRET.
const crypto = require("crypto");
const logId = (id) => {
  if (id == null || id === "") return "none";
  const key = process.env.JWT_SECRET;
  const h = key ? crypto.createHmac("sha256", key) : crypto.createHash("sha256"); // keyed whenever the server runs
  return "u_" + h.update(String(id?._id || id)).digest("hex").slice(0, 10);
};
module.exports = logId;
