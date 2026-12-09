import test from "node:test";
import assert from "node:assert/strict";
import { connectPlatform, makeKeyStore, createAutoEngine, coolingDown, aioUsage, aioError } from "./providers.js";

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const collect = async it => { let s = ""; for await (const c of it) s += c.choices[0].delta.content; return s; };
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
let signedIn = true;
connectPlatform({ token: async () => signedIn ? "tok" : null, signedIn: () => signedIn });

test("sarvaikam AI: ready only when signed in, ranked right after the user's own Claude key", () => {
  const keys = makeKeyStore(mem());
  assert.deepEqual(keys.configured(), ["sarvaikam"]);
  keys.set("anthropic", { key: "sk-ant-x" });
  assert.deepEqual(keys.order("chat").slice(0, 2), ["anthropic", "sarvaikam"]);
  signedIn = false;
  assert.deepEqual(keys.configured(), ["anthropic"]);
  signedIn = true;
});

test("sarvaikam AI: posts Anthropic-format messages with the bearer token; the server's choice is reported", async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return json(200, { text: "Hello!<tool_response>junk", model: "claude-haiku-5-5", tier: "quick", why: "small talk",
    allowance: { used: 150, limit: 200000, remaining: 199850, resetsAt: "2026-12-09T00:00:00Z" } }); };
  let allowance; connectPlatform({ onAllowance: a => { allowance = a; } });
  const eng = createAutoEngine({ keys: makeKeyStore(mem()), ls: mem(), fetchFn });
  const text = await collect(await eng.chat.completions.create({ task: "chat", stop: ["<tool_response>"], max_tokens: 900, messages: [
    { role: "system", content: "Be kind" }, { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBOR" } }] }] }));
  assert.equal(text, "Hello!");                                       // cut at the stop sequence
  assert.equal(calls[0].url, "https://app.sarvaikam.com/api/ai/messages");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.system, "Be kind");
  assert.equal(body.maxTokens, 900);
  assert.equal(body.task, "chat");
  assert.deepEqual(body.messages[0].content[1], { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } });
  assert.deepEqual(eng.lastRoute, { provider: "sarvaikam", model: "claude-haiku-5-5", why: "Quick: small talk" });
  assert.equal(allowance.remaining, 199850);
});

test("sarvaikam AI: used-up allowance pauses it until midnight UTC and Auto moves on to the next provider", async () => {
  const ls = mem(), keys = makeKeyStore(mem());
  keys.set("openai", { key: "sk-proj-x" });
  const enc = s => new TextEncoder().encode(s);
  const fetchFn = async url => url.includes("sarvaikam")
    ? json(429, { message: "You've used today's Claude allowance (200000 tokens). It resets at midnight UTC." })
    : { ok: true, status: 200, body: new ReadableStream({ start(c) { c.enqueue(enc(`data: ${JSON.stringify({ choices: [{ delta: { content: "from openai" } }] })}\n\n`)); c.close(); } }) };
  const eng = createAutoEngine({ keys, ls, fetchFn });
  assert.equal(await collect(await eng.chat.completions.create({ messages: [{ role: "user", content: "hi" }] })), "from openai");
  const cool = coolingDown("sarvaikam", ls);
  assert.equal(cool.why, "credit");
  assert.equal(new Date(cool.until).getUTCHours(), 0);
});

test("sarvaikam AI: a used-up 5-hour window pauses it until the time the server gives", () => {
  const at = new Date(Date.now() + 2 * 3600e3).toISOString();
  const e = aioError("sarvaikam", 429, "You've used this 5-hour Sarvaikam AI allowance (50,000 tokens). It frees up at 15:00 UTC.", at);
  assert.equal(e.why, "credit");
  assert.ok(Math.abs(e.coolMs - 2 * 3600e3) < 5000);
  assert.match(e.message, /5-hour/);
});

test("sarvaikam AI: clear messages for sign-in, gateway off and tier problems", async () => {
  assert.match(aioError("sarvaikam", 401).message, /sign in again/i);
  assert.equal(aioError("sarvaikam", 401).coolMs, 60e3);
  assert.match(aioError("sarvaikam", 404).message, /isn't turned on/);
  assert.equal(aioError("sarvaikam", 404).why, "down");
  assert.equal(aioError("sarvaikam", 429, "Too many requests. Wait a minute and try again.").why, "rate");
  signedIn = false;
  await assert.rejects(aioUsage(async () => json(200, {})), /sign in/i);
  signedIn = true;
  const u = await aioUsage(async (url, init) => { assert.equal(url, "https://app.sarvaikam.com/api/ai/usage"); assert.equal(init.headers.Authorization, "Bearer tok"); return json(200, { enabled: true, remaining: 5 }); });
  assert.equal(u.remaining, 5);
});
