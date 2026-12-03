import test from "node:test";
import assert from "node:assert/strict";
import { createCloudEngine, cloudError, sseChunks, HF_URL } from "./cloud.js";

const sseBody = lines => new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); } });

test("SSE parser handles split chunks, keep-alives and [DONE]", async () => {
  const body = sseBody(['data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n: ping\n\ndata: {"choi', 'ces":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n', 'data: {"never":1}\n']);
  const out = []; for await (const c of sseChunks(body)) out.push(c.choices[0].delta.content);
  assert.deepEqual(out, ["Hel", "lo"]);
});

test("cloud engine sends model, token and messages; streams back", async () => {
  let seen;
  const fake = async (url, init) => { seen = { url, init }; return { ok: true, body: sseBody(['data: {"choices":[{"delta":{"content":"OK"}}]}\n\n', "data: [DONE]\n\n"]) }; };
  const eng = createCloudEngine({ token: "hf_test", model: "Qwen/Qwen3.8-27B", fetchFn: fake });
  const stream = await eng.chat.completions.create({ messages: [{ role: "user", content: "hi" }], stop: ["a", "b", "c", "d", "e"] });
  let text = ""; for await (const c of stream) text += c.choices[0].delta.content;
  assert.equal(text, "OK");
  assert.equal(seen.url, HF_URL);
  assert.equal(seen.init.headers.Authorization, "Bearer hf_test");
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, "Qwen/Qwen3.8-27B");
  assert.equal(body.stop.length, 4, "OpenAI-compatible APIs allow at most 4 stop sequences");
});

test("friendly errors for auth, credits, rate limits", async () => {
  assert.match(cloudError(401), /token/);
  assert.match(cloudError(402), /credits/);
  assert.match(cloudError(429), /rate-limiting/);
  const eng = createCloudEngine({ token: "x", model: "m", fetchFn: async () => ({ ok: false, status: 402, text: async () => "{}" }) });
  await assert.rejects(eng.chat.completions.create({ messages: [] }), /credits/);
});
