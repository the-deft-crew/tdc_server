// utils/escapeRegex.js — fix/api-hardening: user text as a plain-text pattern (never regex syntax), at most 200
// characters, so a search can't be a slow or broken regular expression.
const escapeRegex = (s, max = 200) => String(s ?? "").slice(0, max).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
module.exports = escapeRegex;
