import test from "node:test";
import assert from "node:assert/strict";
import { detectProvider, makeKeyStore, createAutoEngine, createProviderEngine, splitSystem, modelFor, listModels, coolingDown, sseChunks, toAnthropicContent, toBedrockContent, textOf } from "./providers.js";

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const enc = s => new TextEncoder().encode(s);
const sse = (...texts) => new ReadableStream({ start(c) { for (const t of texts) c.enqueue(enc(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`)); c.enqueue(enc("data: [DONE]\n\n")); c.close(); } });
const ok = (...t) => ({ ok: true, status: 200, body: sse(...t) });
const fail = status => ({ ok: false, status, text: async () => JSON.stringify({ error: { message: "nope" } }) });
const collect = async it => { let s = ""; for await (const c of it) s += c.choices[0].delta.content; return s; };

test("detects which provider a pasted key belongs to", () => {
  assert.equal(detectProvider("sk-ant-api03-abc"), "anthropic");
  assert.equal(detectProvider("hf_abcdefghijklmnopqrstuvwxyz12"), "huggingface");
  assert.equal(detectProvider("gsk_abc"), "groq");
  assert.equal(detectProvider("sk-or-v1-abc"), "openrouter");
  assert.equal(detectProvider("AIzaSyD" + "x".repeat(32)), "gemini");
  assert.equal(detectProvider("sk-proj-abc"), "openai");
  assert.equal(detectProvider("ABSKQmVkcm9jaw"), "bedrock");
  assert.equal(detectProvider("sk-" + "a1".repeat(16)), "deepseek");
  assert.equal(detectProvider("hello"), null);
});

test("SSE parser handles split chunks, keep-alives and [DONE]", async () => {
  const body = new ReadableStream({ start(c) { ['data: {"a":1}\n\n: ping\n\ndata: {"', 'b":2}\n\ndata: [DONE]\n\n', 'data: {"c":3}\n'].forEach(x => c.enqueue(enc(x))); c.close(); } });
  const out = []; for await (const c of sseChunks(body)) out.push(c); assert.deepEqual(out, [{ a: 1 }, { b: 2 }]);
});

test("key store: migrates the old HF token, readiness needs required fields", () => {
  const ls = mem(); ls.setItem("sv.hf-token", "hf_old");
  const k = makeKeyStore(ls);
  assert.equal(k.get("huggingface").key, "hf_old");
  k.set("bedrock", { key: "ABSK1" }); assert.equal(k.ready("bedrock"), false, "needs region");
  k.set("bedrock", { region: "us-east-1" }); assert.equal(k.ready("bedrock"), true);
  k.set("azure", { key: "x", endpoint: "https://a.openai.azure.com" }); assert.equal(k.ready("azure"), false, "needs deployment");
  assert.deepEqual(k.configured(), ["bedrock", "huggingface"]);
});

test("auto: uses task ranking, falls over on 401/402/429 and cools the failed provider down", async () => {
  const ls = mem(), k = makeKeyStore(ls);
  k.set("anthropic", { key: "sk-ant-x" }); k.set("groq", { key: "gsk_x" }); k.set("huggingface", { key: "hf_x" });
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push(url);
    if (url.includes("groq")) return fail(429);
    if (url.includes("huggingface")) return ok("Hi ", "there");
    throw new Error("unexpected " + url);
  };
  // fast task: anthropic is stubbed out and groq is rate-limited, so Hugging Face answers
  k.remove("anthropic");
  const routes = [];
  const eng = createAutoEngine({ keys: k, ls, fetchFn, onRoute: r => routes.push(r) });
  assert.equal(await collect(await eng.chat.completions.create({ messages: [{ role: "user", content: "hi" }], task: "fast" })), "Hi there");
  assert.equal(routes[0].provider, "huggingface");
  assert.equal(routes[0].model, "Qwen/Qwen3-Coder-30B-A3B-Instruct");
  assert.ok(coolingDown("groq", ls), "groq is skipped for a while");
  seen.length = 0;
  await collect(await eng.chat.completions.create({ messages: [{ role: "user", content: "again" }], task: "fast" }));
  assert.ok(!seen.some(u => u.includes("groq")), "cooled-down provider not retried");
});

test("auto: all providers failing gives every reason; no keys gives a setup hint", async () => {
  const ls = mem(), k = makeKeyStore(ls);
  await assert.rejects(createAutoEngine({ keys: k, ls, fetchFn: async () => ok("x") }).chat.completions.create({ messages: [] }), /No API key/);
  k.set("groq", { key: "g" }); k.set("huggingface", { key: "h" });
  const eng = createAutoEngine({ keys: k, ls, fetchFn: async url => fail(url.includes("groq") ? 401 : 402) });
  await assert.rejects(eng.chat.completions.create({ messages: [{ role: "user", content: "x" }] }), e => /rejected the key/.test(e.message) && /no credit/.test(e.message));
});

test("a provider that fails mid-stream is not silently swapped", async () => {
  const ls = mem(), k = makeKeyStore(ls); k.set("groq", { key: "g" });
  let n = 0;
  const body = new ReadableStream({ pull(c) { if (n++ === 0) c.enqueue(enc(`data: ${JSON.stringify({ choices: [{ delta: { content: "par" } }] })}\n\n`)); else c.error(new Error("socket closed")); } });
  const it = await createAutoEngine({ keys: k, ls, fetchFn: async () => ({ ok: true, body }) }).chat.completions.create({ messages: [{ role: "user", content: "x" }] });
  await assert.rejects(collect(it), /socket closed/);
});

test("openai: reasoning-model params; generic: retries without temperature/stop on 400", async () => {
  let body;
  await collect(await createProviderEngine("openai", { key: "sk-proj-x" }, { fetchFn: async (u, i) => { body = JSON.parse(i.body); return ok("k"); } })
    .chat.completions.create({ messages: [{ role: "user", content: "x" }], max_tokens: 100, stop: ["<a>"] }));
  assert.equal(body.max_completion_tokens, 100); assert.equal(body.stop, undefined); assert.equal(body.temperature, undefined);
  const bodies = [];
  const out = await collect(await createProviderEngine("deepseek", { key: "sk-x" }, { fetchFn: async (u, i) => {
    bodies.push(JSON.parse(i.body)); return bodies.length === 1 ? { ok: false, status: 400, text: async () => '{"error":{"message":"Unsupported parameter: stop"}}' } : ok("fine"); } })
    .chat.completions.create({ messages: [{ role: "user", content: "x" }], stop: ["<a>"] }));
  assert.equal(out, "fine"); assert.ok(bodies[0].stop && !bodies[1].stop);
});

test("azure and custom endpoints, bedrock converse", async () => {
  let req;
  const f = async (url, init) => { req = { url, init }; return url.includes("bedrock") ? { ok: true, json: async () => ({ output: { message: { content: [{ text: "from nova" }] } } }) } : ok("y"); };
  await collect(await createProviderEngine("azure", { key: "AZ", endpoint: "https://me.openai.azure.com/", models: { chat: "my-gpt" } }, { fetchFn: f }).chat.completions.create({ messages: [{ role: "user", content: "x" }] }));
  assert.equal(req.url, "https://me.openai.azure.com/openai/v1/chat/completions"); assert.equal(req.init.headers["api-key"], "AZ");
  await collect(await createProviderEngine("custom", { base: "http://localhost:11434/v1", models: { chat: "llama3" } }, { fetchFn: f }).chat.completions.create({ messages: [{ role: "user", content: "x" }] }));
  assert.equal(req.url, "http://localhost:11434/v1/chat/completions"); assert.equal(req.init.headers.Authorization, undefined);
  const out = await collect(await createProviderEngine("bedrock", { key: "ABSK", region: "eu-west-1" }, { fetchFn: f })
    .chat.completions.create({ messages: [{ role: "system", content: "sys" }, { role: "user", content: "a" }, { role: "user", content: "b" }] }));
  assert.equal(out, "from nova");
  assert.match(req.url, /^https:\/\/bedrock-runtime\.eu-west-1\.amazonaws\.com\/model\/us\.amazon\.nova-pro-v1%3A0\/converse$/);
  const b = JSON.parse(req.init.body); assert.equal(b.system[0].text, "sys"); assert.equal(b.messages.length, 1, "consecutive user turns merged");
});

test("splitSystem enforces alternation; modelFor prefers live list matches", async () => {
  const s = splitSystem([{ role: "system", content: "S" }, { role: "assistant", content: "hi" }, { role: "user", content: "a" }, { role: "user", content: "b" }]);
  assert.equal(s.system, "S"); assert.deepEqual(s.messages.map(m => m.role), ["user", "assistant", "user"]);
  assert.equal(modelFor("openai", { listed: ["gpt-5.2-codex", "gpt-5.2", "gpt-5.2-mini"] }, "chat"), "gpt-5.2");
  assert.equal(modelFor("openai", { listed: ["gpt-5.2", "gpt-5.2-mini"] }, "fast"), "gpt-5.2-mini");
  assert.equal(modelFor("openai", { listed: [], models: { chat: "mine" } }, "chat"), "mine");
  const ids = await listModels("gemini", { key: "k" }, async () => ({ ok: true, json: async () => ({ data: [{ id: "models/gemini-3-flash" }, { id: "models/imagen-4" }] }) }));
  assert.deepEqual(ids, ["gemini-3-flash"]);
});

test("anthropic: SDK request uses Opus 5.5, adaptive effort, fallbacks; streams text", async () => {
  let sent;
  const events = [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello " } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Claude" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  const fetchFn = async (url, init) => {
    sent = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
    const text = events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const out = await collect(await createProviderEngine("anthropic", { key: "sk-ant-x" }, { fetchFn })
    .chat.completions.create({ messages: [{ role: "system", content: "S" }, { role: "user", content: "Why does my build fail with a race condition?" }], stop: ["<tool_response>"] }));
  assert.equal(out, "Hello Claude");
  assert.match(sent.url, /api\.anthropic\.com\/v1\/messages/);
  assert.equal(sent.body.model, "claude-opus-5-5");
  assert.equal(sent.body.system, "S");
  assert.equal(sent.body.fallbacks, "default");
  assert.equal(sent.body.output_config.effort, "medium");
  assert.equal(sent.body.temperature, undefined, "sampling params are rejected on Opus 5.5");
  assert.ok(sent.body.max_tokens >= 16000);
});

test("anthropic: small talk goes to Haiku (low effort, no server fallback); a pinned model always wins", async () => {
  const bodies = [];
  const fetchFn = async (url, init) => { bodies.push(JSON.parse(init.body));
    const e = [{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" }];
    return new Response(e.map(x => `event: ${x.type}\ndata: ${JSON.stringify(x)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } }); };
  await collect(await createProviderEngine("anthropic", { key: "k" }, { fetchFn }).chat.completions.create({ messages: [{ role: "user", content: "hi" }] }));
  assert.equal(bodies[0].model, "claude-haiku-5-5"); assert.equal(bodies[0].output_config.effort, "low"); assert.equal(bodies[0].fallbacks, undefined);
  await collect(await createProviderEngine("anthropic", { key: "k", models: { chat: "claude-opus-5-5" } }, { fetchFn }).chat.completions.create({ messages: [{ role: "user", content: "hi" }] }));
  assert.equal(bodies[1].model, "claude-opus-5-5", "pinned in API keys");
  await collect(await createProviderEngine("anthropic", { key: "k", listed: ["claude-opus-5-5"] }, { fetchFn }).chat.completions.create({ messages: [{ role: "user", content: "hi" }] }));
  assert.equal(bodies[2].model, "claude-opus-5-5", "key without Haiku access falls back to the default");
});

test("images: parts survive merging and convert for Claude and Bedrock; vision routing", async () => {
  const img = { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } };
  const s = splitSystem([{ role: "system", content: "S" }, { role: "user", content: "first" }, { role: "user", content: [{ type: "text", text: "build this" }, img] }]);
  assert.equal(s.messages.length, 1);
  assert.deepEqual(s.messages[0].content, [{ type: "text", text: "first" }, { type: "text", text: "build this" }, img]);
  assert.deepEqual(toAnthropicContent(s.messages[0].content)[2], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } });
  assert.deepEqual(toBedrockContent(s.messages[0].content)[2], { image: { format: "jpeg", source: { bytes: "QUJD" } } });
  assert.equal(textOf(s.messages[0].content), "first\nbuild this");
  // bedrock request body carries the image
  let body;
  const f = async (url, init) => { body = JSON.parse(init.body); return { ok: true, json: async () => ({ output: { message: { content: [{ text: "ok" }] } } }) }; };
  await collect(await createProviderEngine("bedrock", { key: "ABSK", region: "us-east-1" }, { fetchFn: f }).chat.completions.create({ messages: [{ role: "user", content: [{ type: "text", text: "x" }, img] }] }));
  assert.equal(body.messages[0].content[1].image.format, "jpeg");
  // models per task
  assert.equal(modelFor("huggingface", {}, "vision"), "Qwen/Qwen3-VL-235B-A22B-Instruct");
  assert.equal(modelFor("huggingface", { listed: ["Qwen/Qwen3.5-VL-72B-Instruct", "Qwen/Qwen3-Coder-Next"] }, "vision"), "Qwen/Qwen3.5-VL-72B-Instruct");
  assert.equal(modelFor("openai", { listed: ["gpt-5.2", "gpt-5.2-mini"] }, "vision"), "gpt-5.2", "OpenAI's chat model sees images");
  assert.equal(modelFor("anthropic", {}, "vision"), "claude-opus-5-5");
  // a provider without image input is skipped for vision only
  const ls = mem(), keys = makeKeyStore(ls);
  keys.set("deepseek", { key: "sk-x" }); keys.set("groq", { key: "gsk_x" });
  const eng = createAutoEngine({ keys, ls });
  assert.deepEqual(eng.candidates("vision"), ["groq"]);
  assert.ok(eng.candidates("chat").includes("deepseek"));
});
