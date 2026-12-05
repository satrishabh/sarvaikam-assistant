import test from "node:test";
import assert from "node:assert/strict";
import { makeAiBridge, AI_SHIM, AI_LIMITS } from "./aibridge.js";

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
  assert.match(on, /postMessage\(\{sv:1,ai:/);
  assert.ok(!off.includes("postMessage({sv:1,ai:")); assert.match(off, /exported file/);
  new Function(on.slice(8, -9)); new Function(off.slice(8, -9));   // valid JavaScript
});
