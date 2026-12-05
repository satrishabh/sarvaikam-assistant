import test from "node:test";
import assert from "node:assert/strict";
import { parseDelimited, parseTable, profile, dataBrief, dataScript, looksLikeSheet } from "./datautil.js";

test("CSV: quotes, escaped quotes, newlines in fields, CRLF, BOM, blank lines", () => {
  const g = parseDelimited('﻿name,note\r\n"Rao, Asha","said ""hi""\nthen left"\r\n\r\nRavi,ok\r\n');
  assert.deepEqual(g, [["name", "note"], ["Rao, Asha", 'said "hi"\nthen left'], ["Ravi", "ok"]]);
});

test("delimiter sniffing: tabs from Excel/Sheets, semicolons from European Excel", () => {
  assert.deepEqual(parseTable("Item\tPrice\nChai\t20\nSamosa\t15").rows, [{ Item: "Chai", Price: 20 }, { Item: "Samosa", Price: 15 }]);
  assert.deepEqual(parseTable("a;b\n1;2").rows, [{ a: 1, b: 2 }]);
  assert.ok(looksLikeSheet("Item\tPrice\nChai\t20")); assert.ok(!looksLikeSheet("just a sentence, with a comma"));
});

test("numbers: Indian grouping, currency, percent, negatives in brackets; codes stay text", () => {
  const { rows } = parseTable('v\n"₹1,20,000"\n12.5%\n(300)\n-4\n0042A\n2024-01-05');
  assert.deepEqual(rows.map(r => r.v), [120000, 12.5, -300, -4, "0042A", "2024-01-05"]);
});

test("headers: blanks named, duplicates numbered; short rows padded", () => {
  const t = parseTable("Name,,Name\nA,1\n");
  assert.deepEqual(t.columns, ["Name", "Column 2", "Name 2"]);
  assert.deepEqual(t.rows[0], { Name: "A", "Column 2": 1, "Name 2": "" });
});

test("JSON: a list, or a list inside an object; bad input gives friendly errors", () => {
  assert.deepEqual(parseTable('[{"a":1},{"b":2}]').columns, ["a", "b"]);
  assert.equal(parseTable('{"items":[{"x":1}]}', "d.json").rows[0].x, 1);
  assert.throws(() => parseTable(""), /empty/);
  assert.throws(() => parseTable("only,a,header"), /header row and at least one row/);
  assert.throws(() => parseTable("[1,2]"), /list of records/);
  assert.throws(() => parseTable("{oops", "x.json"), /couldn't be read/);
});

test("profile and brief describe columns without sending every row", () => {
  const csv = "Date,Category,Amount,Note\n" + Array.from({ length: 40 }, (_, i) => `2024-03-${String(i % 28 + 1).padStart(2, "0")},${["Food", "Rent", "Travel"][i % 3]},${100 + i},note ${i}`).join("\n");
  const t = parseTable(csv);
  const p = Object.fromEntries(profile(t).map(c => [c.name, c]));
  assert.equal(p.Date.type, "date"); assert.equal(p.Amount.type, "number"); assert.equal(p.Amount.max, 139);
  assert.deepEqual(p.Category.values, ["Food", "Rent", "Travel"]); assert.equal(p.Note.type, "text");
  const brief = dataBrief(t, "expenses.csv");
  assert.match(brief, /40 rows/); assert.match(brief, /SARVAIKAM_DATA/);
  assert.ok(!brief.includes("note 39"), "later rows aren't sent to the AI");
});

test("data script escapes anything that could end the script", () => {
  const s = dataScript({ rows: [{ x: "</script><script>alert(1)</script>", y: "\u2028" }] });
  assert.equal(s.match(/<\/script>/g).length, 1, "only the real closing tag");
  const json = s.slice(s.indexOf("= ") + 2, s.lastIndexOf(";</script>"));
  assert.equal(JSON.parse(json)[0].x, "</script><script>alert(1)</script>");
  assert.throws(() => dataScript({ rows: [{ x: "a".repeat(1_000_001) }] }), /too much data/);
});

test("data stays out of AI edits and comes back afterwards", async () => {
  const { hideData, restoreData, withData } = await import("./datautil.js");
  const tag = dataScript({ rows: [{ a: 1 }, { a: "x</script>$&" }] });
  const page = withData("<!doctype html><html><head><title>T</title></head><body><script>use(SARVAIKAM_DATA)</script></body></html>", tag);
  assert.ok(page.startsWith('<!doctype html><html><head>\n<script id="sarvaikam-data">'));
  const h = hideData(page);
  assert.ok(!h.text.includes('"a":1') && h.text.includes("2 rows are loaded here"));
  assert.equal(restoreData(h.text.replace("<title>T</title>", "<title>New</title>"), h.tag), page.replace("<title>T</title>", "<title>New</title>"));
  const dropped = restoreData("<html><head></head><body>x</body></html>", h.tag);
  assert.ok(dropped.includes(tag), "re-inserted when the model drops it");
  assert.equal(withData(page, tag), page, "no duplicate when rebuilt");
  assert.deepEqual(hideData("<p>no data</p>"), { text: "<p>no data</p>", tag: null });
});
