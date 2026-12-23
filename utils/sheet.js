// utils/sheet.js — reads the first sheet of an uploaded .xlsx or .csv into row objects (header row = keys).
// Replaces the "xlsx" (SheetJS) package, which has unfixed security advisories. The rows match what
// XLSX.read + XLSX.utils.sheet_to_json gave before (tests/xlsx-to-exceljs pins that), so the importers don't change.
//
//   await readRows(bufferOrPath, { mode, defval }) → { rows, date1904, hasSheet }
//     mode "text"  (was read {raw:true}):   CSV values stay text; Excel dates come back as Excel serial numbers
//     mode "typed" (was read {cellDates:true}): CSV numbers / TRUE / FALSE / dates are converted; Excel dates are Date
//     defval: the value for an empty cell in a non-empty row (leave undefined to leave the key out)
//   An old .xls (or an HTML "Excel" file) is refused with a 400: save it as .xlsx or .csv.
//
// Behaviour kept from SheetJS: a duplicate header becomes "Title_1", a missing header cell "__EMPTY", fully empty rows
// are skipped, the separator is guessed (, tab ; |) unless a "sep=" line names it, "" in quotes is a quote.
// One deliberate change: a CSV without a BOM is read as UTF-8 (SheetJS read it as Latin-1, so "Café" or Urdu text came
// out garbled); a file that isn't valid UTF-8 is still read as Latin-1 / Windows-1252, as before.
const fs = require("fs");

const XLS_MESSAGE = "Old .xls files can't be read. Please save the file as .xlsx or .csv and upload it again.";
const badFile = (message) => Object.assign(new Error(message), { status: 400, code: "SHEET_UNREADABLE" });

// ---- CSV (a port of SheetJS dsv_to_sheet_str and its helpers) ----
const SEPS = { 0x2c: ",", 0x09: "\t", 0x3b: ";", 0x7c: "|" };
const SEP_WEIGHTS = { 0x2c: 3, 0x09: 2, 0x3b: 1, 0x7c: 0 };

function guessSep(str) {
  const cnt = {};
  let instr = false;
  for (let i = 0; i < str.length; i++) {
    const cc = str.charCodeAt(i);
    if (cc === 0x22) instr = !instr;
    else if (!instr && cc in SEPS) cnt[cc] = (cnt[cc] || 0) + 1;
  }
  let list = Object.keys(cnt).map((k) => [cnt[k], k]);
  if (!list.length) list = Object.keys(SEP_WEIGHTS).map((k) => [SEP_WEIGHTS[k], k]);
  list.sort((a, b) => a[0] - b[0] || SEP_WEIGHTS[a[1]] - SEP_WEIGHTS[b[1]]);
  return SEPS[list.pop()[1]] || ",";
}

function fuzzynum(s) {
  let v = Number(s);
  if (!isNaN(v)) return isFinite(v) ? v : NaN;
  if (!/\d/.test(s)) return v;
  let wt = 1;
  let ss = s.replace(/([\d]),([\d])/g, "$1$2").replace(/[$]/g, "").replace(/[%]/g, () => { wt *= 100; return ""; });
  if (!isNaN((v = Number(ss)))) return v / wt;
  ss = ss.replace(/[(](.*)[)]/, (_m, inner) => { wt = -wt; return inner; });
  if (!isNaN((v = Number(ss)))) return v / wt;
  return v;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
function fuzzydate(s) {
  const o = new Date(s), n = new Date(NaN);
  const y = o.getYear(), m = o.getMonth(), d = o.getDate();
  if (isNaN(d)) return n;
  let lower = s.toLowerCase();
  if (/jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/.test(lower)) {
    lower = lower.replace(/[^a-z]/g, "").replace(/([^a-z]|^)[ap]m?([^a-z]|$)/, "");
    if (lower.length > 3 && MONTHS.indexOf(lower) === -1) return n;
  } else if (/[a-z]/.test(lower)) return n;
  if (y < 0 || y > 8099) return n;
  if ((m > 0 || d > 1) && y !== 101) return o;
  if (/[^-0-9:,/\\]/.test(s)) return n;
  return o;
}

// one CSV cell → { v } (a value), or null (an empty cell)
function csvCell(s, typed) {
  if (s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') s = s.slice(1, -1).replace(/""/g, '"');
  if (s.length === 0) return null;
  if (!typed) return { v: s };
  if (s.trim().length === 0) return { v: s };
  if (s.charCodeAt(0) === 0x3d) {
    if (s.charCodeAt(1) === 0x22 && s.charCodeAt(s.length - 1) === 0x22) return { v: s.slice(2, -1).replace(/""/g, '"') };
    if (s.length > 1) return { v: undefined }; // a formula: no value in a CSV
    return { v: s };
  }
  if (s === "TRUE") return { v: true };
  if (s === "FALSE") return { v: false };
  const num = fuzzynum(s);
  if (!isNaN(num)) return { v: num };
  if (!isNaN(fuzzydate(s).getDate())) return { v: new Date(s) };
  return { v: s };
}

function csvGrid(str, typed) {
  let sep;
  if (str.slice(0, 4) === "sep=") {
    if (str.charCodeAt(5) === 13 && str.charCodeAt(6) === 10) { sep = str.charAt(4); str = str.slice(7); }
    else if (str.charCodeAt(5) === 13 || str.charCodeAt(5) === 10) { sep = str.charAt(4); str = str.slice(6); }
    else sep = guessSep(str.slice(0, 1024));
  } else sep = guessSep(str.slice(0, 1024));
  const sepcc = sep.charCodeAt(0);
  // SheetJS reads startcc before turning \r\n into \n: kept as is
  let startcc = str.charCodeAt(0);
  str = str.replace(/\r\n/gm, "\n");
  const grid = [];
  let R = 0, C = 0, start = 0, end = 0, instr = false, cc = 0;
  const finish = () => {
    const cell = csvCell(str.slice(start, end), typed);
    if (cell) (grid[R] || (grid[R] = []))[C] = cell;
    start = end + 1;
    startcc = str.charCodeAt(start);
    if (cc === sepcc) ++C; else { C = 0; ++R; }
  };
  for (; end < str.length; ++end) {
    cc = str.charCodeAt(end);
    if (cc === 0x22) { if (startcc === 0x22) instr = !instr; }
    else if ((cc === sepcc || cc === 0x0a || cc === 0x0d) && !instr) finish();
  }
  if (end - start > 0) finish();
  return grid;
}

function decodeText(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString("utf8");
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString("utf16le");
  if (buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.slice(2)); b.swap16(); return b.toString("utf16le"); }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { return new TextDecoder("windows-1252").decode(buf); }
}

// ---- .xlsx (exceljs) ----
const DAY_MS = 864e5;
const serialOf = (d, date1904) => d.getTime() / DAY_MS + (date1904 ? 24107 : 25569);

// an exceljs cell value → { v } or null (empty)
function xlsxCell(value, typed, date1904) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return { v: typed ? value : Number(serialOf(value, date1904).toPrecision(16)) };
  if (typeof value !== "object") return { v: value };
  if (value.richText) return { v: value.richText.map((r) => r.text).join("") };
  if (value.formula !== undefined || value.sharedFormula !== undefined) return value.result === undefined ? { v: undefined } : xlsxCell(value.result, typed, date1904);
  if (value.hyperlink !== undefined || value.text !== undefined) return xlsxCell(value.text, typed, date1904);
  if (value.error !== undefined) return { v: value.error === "#NULL!" ? null : undefined };
  return { v: String(value) };
}

async function xlsxGrid(buf, typed) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { throw badFile("The file couldn't be read as .xlsx. Please save it as .xlsx or .csv and upload it again."); }
  const ws = wb.worksheets[0];
  if (!ws) return { grid: null, date1904: false };
  const date1904 = !!(wb.properties && wb.properties.date1904);
  const grid = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      if (cell.isMerged && cell.master !== cell) return; // a merged cell's value lives in its first cell only
      const v = xlsxCell(cell.value, typed, date1904);
      if (v) (grid[rowNumber - 1] || (grid[rowNumber - 1] = []))[colNumber - 1] = v;
    });
  });
  return { grid, date1904 };
}

// ---- grid → row objects (a port of SheetJS sheet_to_json with the default header row) ----
function headerText(cell) {
  if (!cell || cell.v === undefined || cell.v === null) return cell ? "" : "__EMPTY";
  return cell.v instanceof Date ? cell.v.toISOString() : String(cell.v);
}

function gridToRows(grid, defval) {
  let r0 = -1, r1 = -1, c0 = Infinity, c1 = -1;
  grid.forEach((row, R) => {
    if (!row) return;
    row.forEach((cell, C) => {
      if (!cell) return;
      if (r0 < 0) r0 = R;
      r1 = R;
      if (C < c0) c0 = C;
      if (C > c1) c1 = C;
    });
  });
  if (r0 < 0) return [];
  const hdr = [], seen = {};
  for (let C = c0; C <= c1; C++) {
    const v = headerText((grid[r0] || [])[C]);
    let vv = v, counter = seen[v] || 0;
    if (!counter) seen[v] = 1;
    else { do { vv = v + "_" + counter++; } while (seen[vv]); seen[v] = counter; seen[vv] = 1; }
    hdr[C] = vv;
  }
  const out = [];
  for (let R = r0 + 1; R <= r1; R++) {
    const cells = grid[R];
    if (!cells) continue;
    const row = {};
    let empty = true;
    for (let C = c0; C <= c1; C++) {
      const cell = cells[C];
      if (!cell || cell.v === undefined) { if (defval !== undefined) row[hdr[C]] = defval; continue; }
      if (cell.v === null) row[hdr[C]] = null;
      else { row[hdr[C]] = cell.v; empty = false; }
    }
    if (!empty) out.push(row);
  }
  return out;
}

async function readRows(input, { mode = "text", defval } = {}) {
  const buf = Buffer.isBuffer(input) ? input : typeof input === "string" ? await fs.promises.readFile(input) : null;
  if (!buf) throw new Error("Invalid input: Expected file path string or Buffer.");
  const typed = mode === "typed";
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) throw badFile(XLS_MESSAGE);
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const { grid, date1904 } = await xlsxGrid(buf, typed);
    if (!grid) return { rows: [], date1904, hasSheet: false };
    return { rows: gridToRows(grid, defval), date1904, hasSheet: true };
  }
  const text = decodeText(buf);
  if (/^\s*</.test(text)) throw badFile(XLS_MESSAGE);
  return { rows: gridToRows(csvGrid(text, typed), defval), date1904: false, hasSheet: true };
}

// an Excel serial date number → { y, m, d } (what XLSX.SSF.parse_date_code gave for the date part)
function excelDateParts(serial, date1904) {
  const n = Number(serial);
  if (!isFinite(n) || n < 0 || n > 2958465) return null;
  let days = Math.floor(n);
  if (date1904) days += 1462;
  if (days === 60) return { y: 1900, m: 2, d: 29 }; // Excel's 29 Feb 1900
  if (days === 0) return { y: 1900, m: 1, d: 0 };
  if (days > 60) days -= 1; // Excel counts the 29 Feb 1900 that never was
  const d = new Date(Date.UTC(1899, 11, 31) + days * DAY_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

module.exports = { readRows, excelDateParts, XLS_MESSAGE, _internal: { csvGrid, guessSep, fuzzynum, fuzzydate, gridToRows, decodeText } };
