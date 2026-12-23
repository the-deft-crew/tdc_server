// chore/env-flags-deps: the "xlsx" (SheetJS) package is replaced by utils/sheet.js (exceljs + a CSV reader).
// fixtures/golden.json is what the old XLSX.read + sheet_to_json gave for each fixture (recorded before the swap,
// with TZ=UTC like the server): the new reader must give the same rows, in each mode the importers use.
//   node tests/xlsx-to-exceljs/run.js [serverDir]
process.env.TZ = "UTC";
const fs = require("fs");
const path = require("path");
const dir = path.resolve(process.argv[2] || path.join(__dirname, "../.."));
const { readRows, excelDateParts, XLS_MESSAGE, _internal } = require(path.join(dir, "utils/sheet.js"));
const { readSheet, formatDate } = require(path.join(dir, "utils/importRows.js"));
const F = path.join(__dirname, "fixtures");
const golden = require(path.join(F, "golden.json"));

let passed = 0, failed = 0;
const check = (name, ok, extra) => { if (ok) { passed++; console.log("PASS ", name); } else { failed++; console.log("FAIL ", name, extra || ""); } };
const enc = (v) => (v instanceof Date ? { $date: v.toISOString() } : v);
const plain = (rows) => rows.map((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)])));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  console.log("── 1. same rows as the old xlsx code, per fixture and mode");
  for (const f of Object.keys(golden)) {
    const buf = fs.readFileSync(path.join(F, f));
    const text = await readRows(buf, { mode: "text", defval: "" });
    const textPlain = await readRows(buf, { mode: "text" });
    const typed = await readRows(buf, { mode: "typed", defval: "" });
    check(`${f}: text + defval "" (importRows.readSheet)`, same(plain(text.rows), golden[f].text_defval), JSON.stringify(plain(text.rows)));
    check(`${f}: text, no defval (exchange import)`, same(plain(textPlain.rows), golden[f].text_plain), JSON.stringify(plain(textPlain.rows)));
    check(`${f}: typed + defval "" (events / jobs import)`, same(plain(typed.rows), golden[f].typed_defval), JSON.stringify(plain(typed.rows)));
    check(`${f}: date1904 flag`, text.date1904 === golden[f].date1904);
    const fromPath = await readRows(path.join(F, f), { mode: "typed", defval: "" });
    check(`${f}: a file path reads like the buffer`, same(plain(fromPath.rows), golden[f].typed_defval));
  }

  console.log("── 2. old .xls and HTML files: a clear 400");
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
  let err = null;
  try { await readRows(ole, { mode: "typed" }); } catch (e) { err = e; }
  check(".xls → status 400 SHEET_UNREADABLE with the save-as message", err && err.status === 400 && err.code === "SHEET_UNREADABLE" && err.message === XLS_MESSAGE);
  err = null;
  try { await readRows(Buffer.from("<html><table><tr><td>a</td></tr></table></html>"), { mode: "text" }); } catch (e) { err = e; }
  check("an HTML 'Excel' file → 400", err && err.status === 400);
  err = null;
  try { await readRows(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), { mode: "text" }); } catch (e) { err = e; }
  check("a broken .xlsx → 400, not a 500", err && err.status === 400);
  err = null;
  try { await readSheet(ole); } catch (e) { err = e; }
  check("importRows.readSheet passes the 400 on", err && err.status === 400);

  console.log("── 3. CSV details kept from SheetJS");
  const csv = async (s, mode = "text", defval) => (await readRows(Buffer.from(s), { mode, defval })).rows;
  check("separator ; guessed", same(await csv("a;b\n1;2\n"), [{ a: "1", b: "2" }]));
  check("separator tab guessed", same(await csv("a\tb\n1\t2\n"), [{ a: "1", b: "2" }]));
  check("sep=| line honoured", same(await csv("sep=|\na|b\n1|2\n"), [{ a: "1", b: "2" }]));
  check("duplicate and missing headers", same(await csv("A,A,,B\n1,2,3,4\n"), [{ A: "1", A_1: "2", __EMPTY: "3", B: "4" }]));
  check("quoted separator, newline and \"\"", same(await csv('a,b\n"x, y","say ""hi""\nnext"\n'), [{ a: "x, y", b: 'say "hi"\nnext' }]));
  check("blank rows skipped", same(await csv("a,b\n\n,\n1,2\n"), [{ a: "1", b: "2" }]));
  check("typed: =\"text\" is text, a formula has no value", same(await csv('A,B\n=1+2,="x"\n', "typed", ""), [{ A: "", B: "x" }]));
  check("typed: numbers with commas, %, ( )", same(await csv('a,b,c\n"1,500",50%,(7)\n', "typed"), [{ a: 1500, b: 0.5, c: -7 }]));
  check("typed: TRUE / FALSE", same(await csv("a,b\nTRUE,FALSE\n", "typed"), [{ a: true, b: false }]));
  check("fuzzydate refuses free text", isNaN(_internal.fuzzydate("TBA").getDate()) && isNaN(_internal.fuzzydate("15/03/2026").getDate()));

  console.log("── 4. text encoding");
  check("UTF-8 with a BOM", same(await csv("\ufeffName\nCafé\n"), [{ Name: "Café" }]));
  check("UTF-8 without a BOM (was garbled by SheetJS)", same(await csv("Name,City\nCafé,کراچی\n"), [{ Name: "Café", City: "کراچی" }]));
  check("Windows-1252 bytes still read", same((await readRows(Buffer.from([0x4e, 0x0a, 0x43, 0x61, 0x66, 0xe9, 0x0a]), { mode: "text" })).rows, [{ N: "Café" }]));
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("A,B\n1,2\n", "utf16le")]);
  check("UTF-16 LE with a BOM", same((await readRows(utf16, { mode: "text" })).rows, [{ A: "1", B: "2" }]));

  console.log("── 5. Excel serial dates (formatDate, was XLSX.SSF.parse_date_code)");
  check("46096 → 2026-03-15", formatDate("46096") === "2026-03-15");
  check("46327.57291666667 → 2026-11-01", formatDate("46327.57291666667") === "2026-11-01");
  check("1904 system: 44634 → 2026-03-15", formatDate("44634", true) === "2026-03-15");
  check("serial 60 is Excel's 29 Feb 1900", same(excelDateParts(60), { y: 1900, m: 2, d: 29 }));
  check("serial 61 → 1 Mar 1900", same(excelDateParts(61), { y: 1900, m: 3, d: 1 }));
  check("text dates still parsed", formatDate("2026-03-15") === "2026-03-15");
  check("unreadable text returned as is", formatDate("TBA") === "TBA");

  console.log("── 6. the xlsx package is gone");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  check("package.json has no xlsx and has exceljs", !(pkg.dependencies || {}).xlsx && !(pkg.devDependencies || {}).xlsx && !!(pkg.dependencies || {}).exceljs);
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (["node_modules", ".git", "fixtures", "dist"].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && /require\(\s*["']xlsx["']\s*\)|reqS\(\s*["']xlsx["']\s*\)/.test(fs.readFileSync(p, "utf8"))) offenders.push(path.relative(dir, p));
    }
  };
  walk(dir);
  check("no code requires xlsx", offenders.length === 0, offenders.join(", "));

  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
