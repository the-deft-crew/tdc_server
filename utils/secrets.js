// utils/secrets.js — fix/api-hardening: a secret is read from the environment or the call fails with the variable's
// name. No literal fallback ("tdc", "dev-proof-secret", ""): server.js already refuses to start without JWT_SECRET,
// and a script or job run without it now fails loudly instead of signing with a known string.
function required(name) {
  const v = process.env[name];
  if (typeof v !== "string" || !v) throw new Error(`${name} is not set: add it to the environment (Railway variables) and restart`);
  return v;
}
/** the first of names that is set (e.g. a dedicated secret, then JWT_SECRET), or an error naming them all */
function firstOf(...names) {
  for (const n of names) if (typeof process.env[n] === "string" && process.env[n]) return process.env[n];
  throw new Error(`${names.join(" or ")} is not set: add it to the environment (Railway variables) and restart`);
}
module.exports = { required, firstOf, jwtSecret: () => required("JWT_SECRET") };
