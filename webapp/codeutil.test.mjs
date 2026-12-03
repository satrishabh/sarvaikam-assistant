import test from "node:test";
import assert from "node:assert/strict";
import { intentOf, extractCode, cleanCompletion, diffLines, hunks, diffStats, streamingView, langFor } from "./codeutil.js";

test("intent: questions answer, instructions edit", () => {
  assert.equal(intentOf("why does this loop never end?"), "ask");
  assert.equal(intentOf("Explain the sort function"), "ask");
  assert.equal(intentOf("add input validation"), "edit");
  assert.equal(intentOf("Fix the bug in total()"), "edit");
});

test("extractCode picks the full-file block, tolerates a missing closing fence", () => {
  assert.equal(extractCode("Done.\n```js\nconst a = 1;\nconst b = 2;\n```\nUse:\n```js\nb\n```"), "const a = 1;\nconst b = 2;");
  assert.equal(extractCode("Here:\n```python\nprint(1)\n"), "print(1)");
  assert.equal(extractCode("no code"), null);
});

test("completion cleanup removes fences, echoed line and rejoined suffix", () => {
  const prefix = "function add(a, b) {\n  return", suffix = "\n}\n";
  assert.equal(cleanCompletion("```js\n a + b;\n```", prefix, suffix), " a + b;");
  assert.equal(cleanCompletion("  return a + b;", prefix, suffix), " a + b;");
  assert.equal(cleanCompletion(" a + b;\n}", "x", "\n}\nmore"), " a + b;");
  assert.equal(cleanCompletion("<think>hmm</think>", prefix, suffix), "");
  assert.equal(cleanCompletion("\n  return a * b;", "function m(a, b) {", "}"), "\n  return a * b;\n", "auto-closed brace goes to the next line");
});

test("diff finds minimal changes and hunks collapse context", () => {
  const a = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].join("\n");
  const b = a.replace("5", "five").replace("10", "10\n11");
  const d = diffLines(a, b);
  assert.deepEqual(diffStats(d), { added: 2, removed: 1 });
  assert.deepEqual(d.filter(x => x.op !== " ").map(x => x.op + x.line), ["-5", "+five", "+11"]);
  const h = hunks(diffLines(Array.from({ length: 30 }, (_, i) => i).join("\n"), Array.from({ length: 30 }, (_, i) => i === 15 ? "X" : i).join("\n")), 2);
  assert.equal(h[0].op, "…"); assert.equal(h.filter(x => x.op !== "…").length, 6);
});

test("streaming view hides code while it is being written", () => {
  assert.equal(streamingView("Adding a check.\n```js\nline1\nline2"), "Adding a check.\n\n⌨️ _writing code… 2 lines_");
  assert.equal(langFor("a/b/main.PY"), "python");
});
