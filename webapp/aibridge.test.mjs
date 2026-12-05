import test from "node:test";
import assert from "node:assert/strict";
import { makeAiBridge, makeDataBridge, AI_SHIM, AI_LIMITS } from "./aibridge.js";
import { makeOntology } from "./ontology.js";

const fakeEngine = (reply = "Hello", seen = []) => ({
  candidates: () => ["huggingface"],
  chat: { completions: { create: async req => { seen.push(req); return (async function* () { for (const p of [reply.slice(0, 3), reply.slice(3)]) yield { choices: [{ delta: { content: p } }] }; })(); } } },
});

test("answers with text, adds the app's instructions and JSON mode", async () => {
  const seen = [];
  const b = makeAiBridge({ engine: () => fakeEngine("<think>hmm</think>```\n3 recipes\n```", seen) });
  assert.deepEqual(await b.handle({ prompt: "Ideas for dal", system: "You are a chef" }), { text: "3 recipes" });
  assert.match(seen[0].messages[0].content, /You are a chef/);
  assert.equal(seen[0].messages[1].content, "Ideas for dal");
  assert.equal(seen[0].max_tokens, AI_LIMITS.maxTokens);
  await b.handle({ prompt: "list", json: true });
  assert.match(seen[1].messages[0].content, /ONLY valid JSON/);
});

test("validates, asks consent once, and rate-limits", async () => {
  let asked = 0, t = 0;
  const b = makeAiBridge({ engine: () => fakeEngine(), allow: async () => (asked++, true), now: () => t, limits: { ...AI_LIMITS, perMinute: 2 } });
  assert.match((await b.handle({ prompt: "  " })).error, /empty/);
  assert.match((await b.handle({ prompt: "x".repeat(20001) })).error, /too long/);
  assert.match((await b.handle({ prompt: 42 })).error, /empty/);
  assert.equal((await b.handle({ prompt: "a" })).text, "Hello");
  assert.equal((await b.handle({ prompt: "b" })).text, "Hello");
  assert.match((await b.handle({ prompt: "c" })).error, /Too many/);
  t = 61000;
  assert.equal((await b.handle({ prompt: "d" })).text, "Hello", "allowed again after a minute");
  assert.equal(asked, 1, "consent asked once");
});

test("declined consent, no keys, guardrail block and provider errors become messages", async () => {
  assert.match((await makeAiBridge({ engine: () => fakeEngine(), allow: async () => false }).handle({ prompt: "a" })).error, /chose not/);
  assert.match((await makeAiBridge({ engine: () => ({ candidates: () => [] }) }).handle({ prompt: "a" })).error, /API key/);
  assert.match((await makeAiBridge({ engine: () => null }).handle({ prompt: "a" })).error, /API key/);
  assert.equal((await makeAiBridge({ engine: () => fakeEngine(), check: async () => "Blocked by a guardrail." }).handle({ prompt: "a" })).error, "Blocked by a guardrail.");
  const bad = { candidates: () => ["x"], chat: { completions: { create: async () => { throw new Error("Groq error 429: slow down\nmore"); } } } };
  assert.equal((await makeAiBridge({ engine: () => bad }).handle({ prompt: "a" })).error, "The AI couldn't answer: Groq error 429: slow down");
});

test("only one request at a time per app", async () => {
  let release; const gate = new Promise(r => (release = r));
  const slow = { candidates: () => ["x"], chat: { completions: { create: async () => { await gate; return (async function* () { yield { choices: [{ delta: { content: "ok" } }] }; })(); } } } };
  const b = makeAiBridge({ engine: () => slow, limits: { ...AI_LIMITS, concurrent: 1 } });
  const first = b.handle({ prompt: "a" });
  await new Promise(r => setTimeout(r, 5));
  assert.match((await b.handle({ prompt: "b" })).error, /still answering/);
  release(); assert.equal((await first).text, "ok");
});

test("the shim is a closed script; off mode never posts", () => {
  const on = AI_SHIM(true), off = AI_SHIM(false);
  assert.match(on, /^<script>[\s\S]*<\/script>$/); assert.ok(!on.slice(8, -9).includes("</script"));
  assert.match(on, /postMessage\(\{sv:1,\[kind\]/); assert.match(on, /data=Object\.freeze/);
  assert.ok(!off.includes("postMessage({sv:1")); assert.match(off, /exported file/);
  new Function(on.slice(8, -9)); new Function(off.slice(8, -9));   // valid JavaScript
});

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };

test("data bridge: types, list, save (create/update), remove, consent per type", async () => {
  const onto = makeOntology(mem());
  onto.upsert("person", { name: "Asha", props: { role: "designer" } });
  let asked = [];
  const b = makeDataBridge({ onto, app: () => "team.html", allow: async t => (asked.push(t.id), t.id !== "task") });
  assert.ok((await b.handle({ op: "types" })).result.some(t => t.id === "person" && t.fields.some(f => f.name === "role")));
  const list = (await b.handle({ op: "list", type: "People" })).result;
  assert.equal(list[0].name, "Asha"); assert.equal(list[0].role, "designer"); assert.ok(list[0].id);
  const made = (await b.handle({ op: "save", type: "person", row: { name: "Ravi", role: "manager" } })).result;
  assert.equal(onto.find("person", "ravi").sources[0], "app:team.html");
  const upd = (await b.handle({ op: "save", type: "person", row: { id: made.id, role: "director" } })).result;
  assert.equal(upd.name, "Ravi"); assert.equal(upd.role, "director");
  assert.match((await b.handle({ op: "save", type: "person", row: { role: "x" } })).error, /needs a name/);
  assert.match((await b.handle({ op: "save", type: "project", row: { id: made.id, name: "X" } })).error, /different type/);
  assert.equal((await b.handle({ op: "remove", type: "person", rid: made.id })).result, true);
  assert.equal(onto.find("person", "ravi"), null);
  assert.match((await b.handle({ op: "list", type: "task" })).error, /chose not/);
  assert.match((await b.handle({ op: "list", type: "spaceship" })).error, /no "spaceship" type/);
  assert.deepEqual(asked, ["person", "project", "task"], "asked once per type");
  assert.match((await b.handle({ op: "save", type: "person", row: { name: "Big", note: "x".repeat(20001) } })).error, /too big/);
});
