// scripts/lib/scriptDb.js — fix/push-audit-diagnosis: the database settings and a safe error report for the
// read-only scripts run with Railway's variables (railway run node -r ./scripts/preload-dns.js scripts/<script>.js).
//   loadEnv({ path })  reads a local .env WITHOUT overriding anything already set (Railway's injected variables win),
//                      then picks the database variable: the first of DB_ENV_NAMES that was set before the .env was read
//                      (Railway), else the first one the .env gave. → { name, source: "environment" | ".env file" | null }
//                      Only the NAME and where it came from are ever returned for printing; never the value.
//   diagnose(err, { stage, envName, envSource }) → lines safe to print: the error's name, code, a short reason, the
//                      stage (connect / audit), the env NAME used. Never the connection string, a host, a user, a
//                      password or an e-mail: those are cut out of anything taken from the error's message.
const DB_ENV_NAMES = ["MONGO_URI", "MONGODB_URI", "MONGO_URL"];

function loadEnv({ path, env = process.env, dotenv = require("dotenv") } = {}) {
  const before = new Set(DB_ENV_NAMES.filter((n) => typeof env[n] === "string" && env[n].trim()));
  // override: false → a variable Railway already set is never replaced by the local file's value
  dotenv.config({ ...(path ? { path } : {}), override: false, quiet: true, processEnv: env });
  const fromEnv = DB_ENV_NAMES.find((n) => before.has(n));
  if (fromEnv) return { name: fromEnv, source: "environment" };
  const fromFile = DB_ENV_NAMES.find((n) => typeof env[n] === "string" && env[n].trim());
  if (fromFile) return { name: fromFile, source: ".env file" };
  return { name: null, source: null };
}

// anything that could identify the database or a person, cut out of a message
function scrub(text) {
  return String(text || "")
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, "<connection string>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<address>")
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.mongodb\.net\b/gi, "<host>")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(:\d+)?\b/g, "<ip>")
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)+:\d{2,5}\b/gi, "<host>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

const has = (re, ...xs) => xs.some((x) => re.test(String(x || "")));

/** a short plain reason from the error's name / code / message (the message itself is never printed whole) */
function reasonOf(err) {
  const e = err || {};
  const name = String(e.name || "");
  const code = e.code ?? e.cause?.code ?? e.reason?.code;
  const msg = [e.message, e.cause?.message, e.reason?.message, e.reason?.type].filter(Boolean).join(" | ");
  if (e.missingEnv) return `missing env: none of ${DB_ENV_NAMES.join(", ")} is set`;
  if (name === "MongoParseError" || has(/Invalid scheme|Invalid connection string|URI malformed|must be in the format/i, msg)) return "the connection string is malformed (check the variable's value in Railway)";
  if (code === 18 || code === 8000 || e.codeName === "AuthenticationFailed" || has(/auth(entication)? failed|bad auth/i, msg)) return "auth failed: wrong database user or password in the connection string";
  if (has(/whitelist|not (in|on) (the|your) (IP )?access list|IP that isn't whitelisted|Network Access/i, msg)) return "IP not allowed: this machine's IP isn't on the Atlas Network Access list";
  if (has(/querySrv|ENOTFOUND|EAI_AGAIN|getaddrinfo/i, msg, code)) return "host not found: the DNS / SRV lookup failed (run with -r ./scripts/preload-dns.js, or check the network)";
  if (has(/ECONNREFUSED/i, msg, code)) return "connection refused: nothing answers at that address (a local database that isn't running?)";
  if (name === "MongoServerSelectionError" || name === "MongoNetworkTimeoutError" || has(/timed out|ETIMEDOUT|Server selection/i, msg, code)) return "timeout: couldn't reach any database server (IP not allowed on Atlas, VPN / firewall, or the cluster is paused)";
  if (name === "MongoNetworkError" || has(/ECONNRESET|socket|TLS|SSL|certificate/i, msg, code)) return "network error talking to the database (TLS / connection dropped)";
  if (/^Mongo/.test(name)) return `database error${e.codeName ? ` (${e.codeName})` : ""}`;
  return "not a database connection error";
}

/** the first stack line inside this repo (file:line only), to find a code error without printing data */
function whereOf(err) {
  const line = String(err?.stack || "").split("\n").slice(1).find((l) => /[\\/](services|scripts|utils|models|config)[\\/]/.test(l) && !/node_modules/.test(l));
  const m = line && line.match(/([\\/](?:services|scripts|utils|models|config)[\\/][^():]+):(\d+)/);
  return m ? `${m[1].replace(/\\/g, "/").replace(/^\//, "")}:${m[2]}` : null;
}

function diagnose(err, { stage = "", envName = null, envSource = null } = {}) {
  const e = err || {};
  const code = e.code ?? e.cause?.code ?? e.reason?.code;
  const reason = reasonOf(e);
  const lines = [
    `failed${stage ? ` at ${stage}` : ""}: ${e.name || "Error"}${code !== undefined && code !== null && code !== "" ? ` (code ${scrub(code)})` : ""}${e.codeName ? ` ${scrub(e.codeName)}` : ""}`,
    `  reason:   ${reason}`,
    `  database: ${envName ? `${envName} (from the ${envSource || "environment"})` : "no database variable set"}`,
  ];
  // a code error (not the database): its own words, scrubbed, and where it happened
  if (reason === "not a database connection error") {
    if (e.message) lines.push(`  message:  ${scrub(e.message)}`);
    const where = whereOf(e);
    if (where) lines.push(`  at:       ${where}`);
  }
  return lines;
}

module.exports = { DB_ENV_NAMES, loadEnv, diagnose, reasonOf, scrub, whereOf };
