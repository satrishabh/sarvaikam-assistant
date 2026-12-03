import test from "node:test";
import assert from "node:assert/strict";
import { makeTools, calc, parseToolCalls, stripToolCalls } from "./tools.js";

const memStore = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

test("calculator", () => {
  assert.equal(calc("12450*0.18"), 2241);
  assert.equal(calc("sqrt(16) + 2**3"), 12);
  assert.equal(calc("-(2+3)*2"), -10);
  assert.throws(() => calc("alert(1)"));
  assert.throws(() => calc("constructor"));
});

test("memory, tasks, notes", async () => {
  const T = makeTools(memStore());
  await T.run("remember", { fact: "likes chai" });
  await T.run("remember", { fact: "likes chai" });
  assert.deepEqual(T.memories(), ["likes chai"]);
  assert.match(await T.run("add_task", { text: "renew insurance", due: "Monday" }), /#1/);
  assert.match(T.listTasks(), /renew insurance \(due Monday\)/);
  await T.run("complete_task", { id: 1 });
  assert.equal(T.listTasks(), "No tasks.");
  await T.run("save_note", { title: "Weekend ideas", content: "hike, cafe" });
  assert.match(await T.run("search_notes", { query: "weekend" }), /hike/);
  assert.match(await T.run("read_note", { name: "weekend ideas" }), /cafe/);
  assert.match(await T.run("nope", {}), /unknown tool/);
});

test("web search uses Wikipedia with CORS origin", async () => {
  let seen;
  const fake = async url => { seen = url; return { json: async () => ({ query: { search: [{ title: "MLX", snippet: "<b>array</b> framework" }] } }) }; };
  const T = makeTools(memStore(), fake);
  const r = await T.run("web_search", { query: "mlx" });
  assert.match(seen, /origin=\*/);
  assert.match(r, /wiki\/MLX/);
  assert.doesNotMatch(r, /<b>/);
});

test("tool-call parsing", () => {
  const t = 'Sure.<tool_call>\n{"name": "add_task", "arguments": {"text": "x"}}\n</tool_call>';
  assert.deepEqual(parseToolCalls(t), [{ name: "add_task", arguments: { text: "x" } }]);
  assert.equal(stripToolCalls(t), "Sure.");
  assert.deepEqual(parseToolCalls("<tool_call>{bad json"), []);
  assert.equal(stripToolCalls("<think>hmm</think>Hi"), "Hi");
});

test("tolerates bare-string arguments from small models", async () => {
  const T = makeTools(memStore());
  assert.equal(await T.run("calculate", "18 * 12450"), "224100");
  assert.equal(await T.run("calculate", '{"expression": "2+2"}'), "4");
  assert.match(await T.run("add_task", {}), /missing argument\(s\) text/);
});

test("parses several calls even when a closing tag is missing", () => {
  const t = '<tool_call>\n{"name": "remember", "arguments": {"fact": "likes {braces} and \\"quotes\\""}}\n<tool_call>\n{"name": "add_task", "arguments": {"text": "Renew"}}\n</tool_call>';
  assert.deepEqual(parseToolCalls(t).map(c => c.name), ["remember", "add_task"]);
  assert.equal(parseToolCalls(t)[0].arguments.fact, 'likes {braces} and "quotes"');
  assert.equal(stripToolCalls("Okay.<tool_call>{...}"), "Okay.");
});
