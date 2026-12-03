import test from "node:test";
import assert from "node:assert/strict";
import { makeTools, calc, parseToolCalls, stripToolCalls, confirmAction, ACTION_TOOLS } from "./tools.js";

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

test("deterministic confirmations for action tools", async () => {
  const T = makeTools(memStore());
  assert.equal(await T.run("list_memories", {}), "Nothing remembered yet.");
  await T.run("remember", { fact: "vegetarian" });
  assert.equal(await T.run("list_memories", {}), "1. vegetarian");
  assert.ok(ACTION_TOOLS.has("add_task") && !ACTION_TOOLS.has("calculate"));
  assert.equal(confirmAction("add_task", { text: "Pay rent", due: "5th" }, "Task #1 added."), "Added to your tasks: **Pay rent** (due 5th).");
  assert.equal(confirmAction("complete_task", { id: 9 }, "No task #9."), "No task #9.");
  assert.equal(confirmAction("forget", {}, "Skipped: the user did not ask to forget. Do not do this unless asked."), "I didn't forget because you didn't ask me to.");
});

test("bare JSON tool calls (tags forgotten)", () => {
  const t = '<think>\n\n</think>\n\n{"name": "list_memories", "arguments": {}}';
  assert.deepEqual(parseToolCalls(t), [{ name: "list_memories", arguments: {} }]);
  assert.equal(stripToolCalls(t), "");
  assert.deepEqual(parseToolCalls('Use {"name": "x"} like this'), []);
});

test("calculator understands percentages, Indian/Western commas and currency", () => {
  assert.equal(calc("18% of 4,500"), 810);
  assert.equal(calc("12,450 * 18%"), 2241);
  assert.equal(calc("₹1,00,000 + 2,500"), 102500);
  assert.equal(calc("25000 rupees"), 25000);
  assert.equal(calc("10 % 3"), 1);
  assert.equal(calc("3 x 4"), 12);
  assert.equal(calc("max(1, 200) + exp(0)"), 201);
});
