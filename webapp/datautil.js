// Spreadsheet data for the app builder: parse CSV / TSV (pasted from Excel or Google Sheets) / JSON,
// describe the columns for the AI, and embed the full data in the app. Only the description and
// a few sample rows go to the AI; the rows themselves are added to the file in the browser.

export const DATA_LIMIT = 1_000_000;          // characters of data embedded in one app (browser storage is ~5 MB in all)

/** Which delimiter a text table uses: tab, semicolon (European Excel) or comma. */
function sniff(text) {
  const head = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = ch => head.split(ch).length - 1;
  return count("\t") >= 1 && count("\t") >= count(",") ? "\t" : count(";") > count(",") ? ";" : ",";
}

/** RFC 4180-style CSV: quoted fields, "" escapes, newlines inside quotes, CRLF, BOM. */
export function parseDelimited(text, delim = sniff(String(text))) {
  const s = String(text).replace(/^﻿/, ""), rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"' && field === "") q = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = ""; rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim() !== ""));
}

/** Any supported text -> {columns, rows: [{col: value}]}. Throws a friendly Error. */
export function parseTable(text, name = "") {
  const t = String(text).trim();
  if (!t) throw new Error("The file is empty.");
  if (/\.json$/i.test(name) || /^[[{]/.test(t)) {
    let j; try { j = JSON.parse(t); } catch { throw new Error("That JSON couldn't be read."); }
    const arr = Array.isArray(j) ? j : Object.values(j).find(Array.isArray);
    if (!arr?.length || typeof arr[0] !== "object") throw new Error("The JSON needs a list of records, like [{\"name\": \"…\"}].");
    const columns = [...new Set(arr.slice(0, 200).flatMap(o => Object.keys(o || {})))];
    return { columns, rows: arr.map(o => Object.fromEntries(columns.map(c => [c, o?.[c] ?? ""]))) };
  }
  const grid = parseDelimited(t);
  if (grid.length < 2) throw new Error("The table needs a header row and at least one row of data.");
  const seen = new Map();
  const columns = grid[0].map((h, i) => {
    let c = h.trim() || `Column ${i + 1}`; const n = seen.get(c) || 0; seen.set(c, n + 1);
    return n ? `${c} ${n + 1}` : c;
  });
  const rows = grid.slice(1).map(r => Object.fromEntries(columns.map((c, i) => [c, typed(r[i] ?? "")])));
  return { columns, rows };
}

/** "₹1,20,000" -> 120000, "12.5%" -> 12.5, "(300)" -> -300; anything else stays text. */
function typed(v) {
  const s = String(v).trim();
  if (/^\(?[-+]?[₹$€£]?\s?\d{1,3}(,\d{2,3})*(\.\d+)?\)?%?$|^\(?[-+]?[₹$€£]?\s?\d+(\.\d+)?\)?%?$/.test(s)) {
    const n = Number(s.replace(/[₹$€£,%()\s]/g, "")); if (Number.isFinite(n)) return /^\(.*\)$/.test(s) ? -n : n;
  }
  return s;
}

const isDate = v => typeof v === "string" && /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2} [A-Za-z]{3,9} \d{4})/.test(v);

/** Short description of each column (type, range, categories) for the AI. */
export function profile({ columns, rows }) {
  return columns.map(c => {
    const vals = rows.map(r => r[c]).filter(v => v !== "" && v != null);
    const nums = vals.filter(v => typeof v === "number");
    const distinct = [...new Set(vals.map(String))];
    if (vals.length && nums.length / vals.length > 0.9) return { name: c, type: "number", min: Math.min(...nums), max: Math.max(...nums), empty: rows.length - vals.length };
    if (vals.length && vals.filter(isDate).length / vals.length > 0.9) return { name: c, type: "date", first: vals[0], last: vals.at(-1), empty: rows.length - vals.length };
    if (distinct.length <= Math.max(12, rows.length * 0.2) && distinct.length < rows.length) return { name: c, type: "category", values: distinct.slice(0, 15), empty: rows.length - vals.length };
    return { name: c, type: "text", empty: rows.length - vals.length };
  });
}

/** The part of the build request that tells the AI about the data. */
export function dataBrief(table, name = "data") {
  const cols = profile(table).map(p => `- "${p.name}": ${p.type}${p.type === "number" ? ` (${p.min} to ${p.max})` : p.type === "category" ? ` (${p.values.map(v => JSON.stringify(v)).join(", ")})` : p.type === "date" ? ` (e.g. ${JSON.stringify(p.first)})` : ""}${p.empty ? `, ${p.empty} empty` : ""}`).join("\n");
  const sample = table.rows.slice(0, 5).map(r => JSON.stringify(r)).join("\n");
  return `The app is built around the user's data from "${name}": ${table.rows.length} rows with these columns:
${cols}
First rows:
${sample}

The page will contain \`window.SARVAIKAM_DATA\` (an array of objects with exactly those keys; numbers already parsed), added in a <script> before yours. Read the rows from it: never copy rows into your code. If the app lets the user add or edit rows, save them in localStorage and start from SARVAIKAM_DATA when nothing is saved yet. Make it work for any number of rows.`;
}

/** <script> that carries the data into the app (escaped so the data can't end the script). */
export function dataScript(table) {
  const json = JSON.stringify(table.rows).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  if (json.length > DATA_LIMIT) throw new Error(`That's too much data for one app (${(json.length / 1e6).toFixed(1)} MB; the limit is ${DATA_LIMIT / 1e6} MB). Use fewer rows or columns.`);
  return `<script id="sarvaikam-data">window.SARVAIKAM_DATA = ${json};</script>`;
}

/** Does pasted text look like a table copied from a spreadsheet? (2+ lines, tabs in each.) */
export const looksLikeSheet = text => { const l = String(text).trim().split(/\r?\n/); return l.length >= 2 && l.slice(0, 5).every(x => x.includes("\t")); };

// The embedded data stays out of later AI edits: it is swapped for a short placeholder before the
// file is sent, and put back into the code that comes back.
const DATA_TAG = /<script id="sarvaikam-data">[\s\S]*?<\/script>/;   // the data has "<" escaped, so the first </script> ends it
const PLACEHOLDER = /<script id="sarvaikam-data">\/\* SARVAIKAM_DATA[^*]*\*\/<\/script>/;
export function hideData(html) {
  const tag = String(html).match(DATA_TAG)?.[0];
  if (!tag) return { text: String(html), tag: null };
  let rows = "?"; try { rows = JSON.parse(tag.slice(tag.indexOf("= ") + 2, tag.lastIndexOf(";</script>"))).length; } catch { /* keep "?" */ }
  return { text: String(html).replace(DATA_TAG, () => `<script id="sarvaikam-data">/* SARVAIKAM_DATA: the user's ${rows} rows are loaded here; keep this line */</script>`), tag };
}
export function restoreData(code, tag) {
  if (!tag || code == null) return code;
  if (PLACEHOLDER.test(code)) return code.replace(PLACEHOLDER, () => tag);
  if (DATA_TAG.test(code)) return code.replace(DATA_TAG, () => tag);
  return withData(code, tag);                                          // the model dropped it: put it back
}
/** Put the data script at the start of <head> (or replace the one already there). */
export function withData(html, tag) {
  if (DATA_TAG.test(html)) return html.replace(DATA_TAG, () => tag);
  const m = html.match(/<head\b[^>]*>/i) || html.match(/<html\b[^>]*>/i) || html.match(/<!doctype[^>]*>/i);
  return m ? html.slice(0, m.index + m[0].length) + "\n" + tag + html.slice(m.index + m[0].length) : tag + "\n" + html;
}
