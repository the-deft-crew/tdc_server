// fix/push-audit-diagnosis: scripts/push-audience-audit.js prints a safe diagnosis instead of "failed: Error"
//   - a failure prints the error name, its code, a short reason (malformed string / auth failed / IP not allowed /
//     host not found / refused / timeout / network / missing env NAME / a code error with its file:line) and the
//     database variable's NAME with where it came from; never the value, the host, a user, a password or an e-mail
//   - Railway's injected variables win over a local .env (dotenv never overrides); the .env fills only what's unset
//   - MONGO_URI first, else MONGODB_URI, else MONGO_URL (Railway's MongoDB name); the one set by Railway beats a .env one
//   node tests/push-audit-diagnosis/run.js [serverDir]
// No database, no network; the .env files are temporary ones in the OS temp folder (never the server's own .env).
const path = require("path");
const fs = require("fs");
const os = require("os");
const Module = require("module");

const SERVER = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));
const reqS = Module.createRequire(path.join(SERVER, "server.js"));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  (" + detail + ")" : ""}`); };

const SECRET_URI = "mongodb+srv://tdc_user:S3cretPassw0rd@cluster0.abcde.mongodb.net/tdc?retryWrites=true";
const LOCAL_URI = "mongodb://localuser:localpass@127.0.0.1:27017/tdc";
const leaks = (text) => ["S3cretPassw0rd", "tdc_user", "cluster0.abcde", "mongodb+srv://", "mongodb://", "localpass", "127.0.0.1", "person@example.com"].filter((s) => String(text).includes(s));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tdc-audit-env-"));
const envFile = (lines) => { const p = path.join(tmp, `${Math.random().toString(36).slice(2)}.env`); fs.writeFileSync(p, lines.join("\n")); return p; };

(async () => {
  const db = reqS("./scripts/lib/scriptDb");
  const audit = reqS("./scripts/push-audience-audit");

  console.log("-- Railway's variables win over a local .env");
  let env = { MONGO_URI: SECRET_URI };
  let used = db.loadEnv({ env, path: envFile([`MONGO_URI=${LOCAL_URI}`, "EXTRA_FROM_FILE=1"]) });
  check("MONGO_URI set by Railway: kept, the .env's MONGO_URI ignored", env.MONGO_URI === SECRET_URI && used.name === "MONGO_URI" && used.source === "environment", JSON.stringify(used));
  check("…the .env still fills what Railway didn't set", env.EXTRA_FROM_FILE === "1");
  env = { MONGO_URL: SECRET_URI };
  used = db.loadEnv({ env, path: envFile([`MONGO_URI=${LOCAL_URI}`]) });
  check("Railway gives MONGO_URL, a stale .env has MONGO_URI: Railway's MONGO_URL is used", used.name === "MONGO_URL" && used.source === "environment", JSON.stringify(used));
  env = {};
  used = db.loadEnv({ env, path: envFile([`MONGODB_URI=${LOCAL_URI}`]) });
  check("nothing from Railway: the .env's variable, said to come from the .env file", used.name === "MONGODB_URI" && used.source === ".env file" && env.MONGODB_URI === LOCAL_URI, JSON.stringify(used));
  env = { MONGO_URI: " " };
  used = db.loadEnv({ env, path: envFile(["OTHER=1"]) });
  check("none set (or only blanks): no name", used.name === null && used.source === null);
  env = { MONGO_URI: SECRET_URI, MONGO_URL: LOCAL_URI };
  check("the order: MONGO_URI, then MONGODB_URI, then MONGO_URL", db.loadEnv({ env, path: envFile([]) }).name === "MONGO_URI" && db.DB_ENV_NAMES.join() === "MONGO_URI,MONGODB_URI,MONGO_URL");
  const src = fs.readFileSync(path.join(SERVER, "scripts", "lib", "scriptDb.js"), "utf8");
  check("dotenv is told never to override (override: false), and to stay quiet", /override:\s*false/.test(src) && /quiet:\s*true/.test(src));
  check("the script reads the env only through loadEnv (no bare dotenv.config())", !/require\("dotenv"\)\.config\(\)/.test(fs.readFileSync(path.join(SERVER, "scripts", "push-audience-audit.js"), "utf8")));

  console.log("-- the reasons");
  const err = (name, message, extra = {}) => Object.assign(new Error(message), { name }, extra);
  const cases = [
    ["a malformed string", err("MongoParseError", `Invalid scheme, expected connection string to start with "mongodb://" or "mongodb+srv://": ${SECRET_URI}`), /malformed/],
    ["auth failed (code 8000 bad auth)", err("MongoServerError", "bad auth : Authentication failed.", { code: 8000, codeName: "AtlasError" }), /auth failed/],
    ["auth failed (code 18)", err("MongoServerError", "Authentication failed.", { code: 18, codeName: "AuthenticationFailed" }), /auth failed/],
    ["IP not allowed (Atlas whitelist)", err("MongooseServerSelectionError", "Could not connect to any servers in your MongoDB Atlas cluster. One common reason is that you're trying to access the database from an IP that isn't whitelisted."), /IP not allowed/],
    ["host not found (SRV)", err("Error", "querySrv ENOTFOUND _mongodb._tcp.cluster0.abcde.mongodb.net", { code: "ENOTFOUND" }), /host not found/],
    ["refused (local database down)", err("MongooseServerSelectionError", "connect ECONNREFUSED 127.0.0.1:27017"), /connection refused/],
    ["timeout", err("MongoServerSelectionError", "Server selection timed out after 30000 ms"), /timeout/],
    ["network / TLS", err("MongoNetworkError", "SSL routines: tlsv1 alert internal error"), /network error/],
    ["missing env", { name: "ConfigError", missingEnv: true }, /missing env: none of MONGO_URI, MONGODB_URI, MONGO_URL/],
  ];
  for (const [what, e, re] of cases) {
    const out = db.diagnose(e, { stage: "connect", envName: "MONGO_URI", envSource: "environment" }).join("\n");
    check(`${what}: ${re}`, re.test(out) && leaks(out).length === 0, `${out} | leaks: ${leaks(out)}`);
  }
  let out = db.diagnose(err("MongoServerError", "bad auth", { code: 8000, codeName: "AtlasError" }), { stage: "connect", envName: "MONGO_URL", envSource: "environment" }).join("\n");
  check("the first line: stage, name, code, codeName", /^failed at connect: MongoServerError \(code 8000\) AtlasError/.test(out), out);
  check("…and the variable NAME with where it came from", /database: MONGO_URL \(from the environment\)/.test(out));

  console.log("-- a code error (not the database)");
  const codeErr = new TypeError(`Cannot read properties of undefined (reading 'level') for person@example.com at ${SECRET_URI}`);
  codeErr.stack = `TypeError: x\n    at noTokenDetail (${path.join(SERVER, "services", "push", "audienceData.js")}:104:12)\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)`;
  out = db.diagnose(codeErr, { stage: "audit", envName: "MONGO_URI", envSource: ".env file" }).join("\n");
  check("says it isn't a connection problem, with the scrubbed message and file:line", /not a database connection error/.test(out) && /reading 'level'/.test(out) && /at:\s+services\/push\/audienceData\.js:104/.test(out), out);
  check("…the e-mail and the connection string cut out of the message", leaks(out).length === 0 && /<address>/.test(out) && /<connection string>/.test(out), leaks(out).join());
  check("…the .env source named", /from the \.env file/.test(out));
  check("scrub: hosts, IPs and long messages", db.scrub("x cluster0.abcde.mongodb.net y 10.0.0.1:27017 z db.example.org:27017") === "x <host> y <ip> z <host>" && db.scrub("a".repeat(500)).length === 160);

  console.log("-- the script end to end (no database)");
  const quietEnv = (vars) => ({ ...vars });
  let logs = [], errs = [];
  let code = await audit.main({ env: quietEnv({}), envPath: envFile([]), log: (s) => logs.push(s), logError: (s) => errs.push(s) });
  check("no database variable: exit 1, the missing NAMES said", code === 1 && /missing env: none of MONGO_URI/.test(errs.join()) && /no database variable set/.test(errs.join()), errs.join(" | "));
  logs = []; errs = [];
  let gotUri = null;
  code = await audit.main({
    env: quietEnv({ MONGO_URI: SECRET_URI }), envPath: envFile([`MONGO_URI=${LOCAL_URI}`]),
    connect: async (uri) => { gotUri = uri; throw err("MongooseServerSelectionError", `Could not connect to any servers in your MongoDB Atlas cluster. One common reason is that you're trying to access the database from an IP that isn't whitelisted. ${SECRET_URI}`); },
    log: (s) => logs.push(s), logError: (s) => errs.push(s),
  });
  check("connect fails: exit 1, 'failed at connect', IP not allowed, the NAME used", code === 1 && /failed at connect: MongooseServerSelectionError/.test(errs.join()) && /IP not allowed/.test(errs.join()) && /MONGO_URI \(from the environment\)/.test(errs.join()), errs.join(" | "));
  check("…it connected with Railway's value, not the .env's", gotUri === SECRET_URI);
  check("…nothing secret printed (no user, password, host, connection string)", leaks(errs.join("\n") + logs.join("\n")).length === 0, leaks(errs.join("\n")).join());
  logs = []; errs = [];
  code = await audit.main({ env: quietEnv({ MONGO_URL: SECRET_URI }), envPath: envFile([]), connect: async () => {}, run: async () => { throw new RangeError("bad page size"); }, log: (s) => logs.push(s), logError: (s) => errs.push(s) });
  check("the audit itself fails: 'failed at audit', its message, exit 1", code === 1 && /failed at audit: RangeError/.test(errs.join()) && /bad page size/.test(errs.join()) && /MONGO_URL/.test(errs.join()), errs.join(" | "));
  const sample = { at: "2027-01-01", students: 0, university: {}, city: {}, reach: {}, storedNotApprovedBy: {}, noToken: {}, oldProject: { byProject: {}, appVersion: {}, sendConfig: {} }, unmatchedNames: [], unmatchedSingletons: 0, unmatchedPersonalLooking: 0 };
  logs = []; errs = [];
  code = await audit.main({ env: quietEnv({ MONGO_URI: SECRET_URI }), envPath: envFile([]), connect: async () => {}, run: async () => sample, log: (s) => logs.push(s), logError: (s) => errs.push(s) });
  check("works: the report printed, exit 0, no error lines", code === 0 && /push audience audit/.test(logs.join()) && errs.length === 0, errs.join(" | "));

  fs.rmSync(tmp, { recursive: true, force: true });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
