// fix/security-hotfix (C1): no secret-shaped string in any tracked file, and no .env / scratch/ files tracked again.
// Reports file:line and the kind only, never the value.
//   node tests/no-tracked-secrets/run.js [serverDir]
const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");

const SERVER = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));
const files = execFileSync("git", ["ls-files", "-z"], { cwd: SERVER, maxBuffer: 64 * 1024 * 1024 }).toString().split("\0").filter(Boolean);

const KINDS = [
  ["shopify token", /\bshp(at|ss|ca|pa)_[0-9a-fA-F]{32}\b/],
  ["openai key", /\bsk-(proj-)?[A-Za-z0-9_-]{32,}\b/],
  ["resend key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/],
  ["google api key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["stripe / generic live key", /\b(sk|rk)_live_[0-9A-Za-z]{16,}\b/],
  ["private key", /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["aws key", /\bAKIA[0-9A-Z]{16}\b/],
];
// a database URI with a password; the tests' made-up ones (user:pass@host and the like) are fine
const URI = /mongodb(\+srv)?:\/\/([^:\s/@'"`]+):([^@\s'"`]+)@([^/\s'"`]+)/g;
const FAKE_HOST = /^(host|localhost|127\.0\.0\.1|example\.(com|net)|cluster|db|x|h|mongo|test)(:\d+)?$|\.(example|test|local|invalid)(:\d+)?$|\.(abcd|xxxx|example)\./i; // cluster0.abcd.mongodb.net: a redaction test's sample
const FAKE_PASS = /^(pass|password|secret|pw|p|x|xxx+|\*+|<[^>]+>|\$\{[^}]+\}|changeme|test)$/i;

const SKIP = /(^|\/)(node_modules|\.git)\/|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|otf|mp4|mp3|jks|keystore|lock)$|package-lock\.json$/i;
const hits = [];
for (const f of files) {
  if (SKIP.test(f)) continue;
  let text;
  try { const b = fs.readFileSync(path.join(SERVER, f)); if (b.length > 4 * 1024 * 1024 || b.includes(0)) continue; text = b.toString("utf8"); } catch { continue; }
  if (f === "tests/no-tracked-secrets/run.js") continue; // the patterns themselves
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [kind, re] of KINDS) if (re.test(line)) hits.push(`${f}:${i + 1} ${kind}`);
    for (const m of line.matchAll(URI)) if (!FAKE_HOST.test(m[4]) && !FAKE_PASS.test(m[3])) hits.push(`${f}:${i + 1} database uri with a password`);
  });
}
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? "  (" + detail + ")" : ""}`); };
check(`no secret-shaped strings in ${files.length} tracked files`, hits.length === 0, hits.join(" | "));
const envs = files.filter((f) => /(^|\/)\.env(\.|$)/.test(f) && !/\.env\.example$/.test(f));
check("no .env file tracked (only .env.example)", envs.length === 0, envs.join(" | "));
check("scratch/check_shopify_token.js is gone", !files.includes("scratch/check_shopify_token.js"));
check("nothing under scratch/ is tracked (local one-off scripts stay local)", !files.some((f) => f.startsWith("scratch/")), files.filter((f) => f.startsWith("scratch/")).join(" | "));
const ignore = fs.readFileSync(path.join(SERVER, ".gitignore"), "utf8");
check(".gitignore keeps scratch/ and .env out", /^scratch\/$/m.test(ignore) && /^\.env/m.test(ignore));
check("no logs tracked (.expo/dev/logs, *.log)", !files.some((f) => /(^|\/)\.expo\/dev\/logs\/|\.log$/i.test(f)), files.filter((f) => /(^|\/)\.expo\/dev\/logs\/|\.log$/i.test(f)).join(" | "));
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
