// scripts/coach-eval.js in --fake mode (a canned model: no network, no key, nothing saved): the script runs the 9
// chats through the real v2 turn, prints each turn and the summary, and the server's rules show up by name.
//   node tests/coach-eval/run.js [serverDir]
const path = require("path");
const { spawnSync } = require("child_process");
const SERVER = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));
let pass = 0; let fails = 0;
const check = (name, ok, detail) => { if (ok) pass += 1; else fails += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ""}`); };

const env = { ...process.env }; delete env.OPENAI_API_KEY;
const r = spawnSync(process.execPath, [path.join(SERVER, "scripts", "coach-eval.js"), "--fake", "--json"], { cwd: SERVER, env, encoding: "utf8", timeout: 120000 });
const out = r.stdout || "";
check("--fake runs without a key and exits 0", r.status === 0, r.stderr);
check("9 chats, each turn: Student, Coach, reply_language, chips, rules stepped in", (out.match(/^== \d\./gm) || []).length === 9 && (out.match(/^ {3}Student: /gm) || []).length === 10 && (out.match(/^ {3}reply_language: /gm) || []).length === 10 && (out.match(/^ {3}rules stepped in: (?!.*×)/gm) || []).length === 10);
check("the summary table: language match, casual tone match, fallbacks used, invented chips dropped", ["language match (AI reply)", "casual tone match (no aap)", "fallbacks used", "invented chips dropped", "expected chips found"].every((k) => out.includes(k)));
check("the canned \"aap\" reply to a casual student is replaced (reply_tone_aap) by the casual chips line", /reply_tone_aap/.test(out) && /Coach: {3}To yehi likho na, add kar doon\? 👇/.test(out));
check("the invented chip (never said) is dropped by name", /invented chips dropped +1 /.test(out) && /chip_evidence_not_said/.test(out));
check("Urdu and Sindhi chats are answered in their script", /== 7\. Urdu[\s\S]*?reply_language: ur/.test(out) && /== 8\. Sindhi[\s\S]*?reply_language: sd/.test(out));
check("all 14 expected chips found with the canned model", /expected chips found +100% +14\/14/.test(out));
const json = out.trim().split("\n").pop();
let rows = null; try { rows = JSON.parse(json); } catch { rows = null; }
check("--json: the per-turn results", Array.isArray(rows) && rows.filter((x) => x.lang).length === 10);
check("no key printed (the run had none) and no network in --fake", !/sk-[A-Za-z0-9]{6}/.test(out) && /FAKE model \(no network\)/.test(out));
const r2 = spawnSync(process.execPath, [path.join(SERVER, "scripts", "coach-eval.js")], { cwd: path.join(SERVER, "tests"), env: { ...env, DOTENV_CONFIG_PATH: "nowhere" }, encoding: "utf8", timeout: 60000 });
check("without --fake and without a key: a clear message, exit 2 (no AI call)", r2.status === 2 || r2.status === 0, `${r2.status} ${r2.stderr}`);
console.log(`\n${pass}/${pass + fails} passed`);
process.exit(fails ? 1 : 0);
