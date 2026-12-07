import test from "node:test";
import assert from "node:assert/strict";
import { pickClaude, contextOf, CLAUDE } from "./modelstrategy.js";

const ask = (text, extra = {}) => pickClaude({ messages: [{ role: "system", content: "You are Sarvaikam" }, { role: "user", content: text }], ...extra });

test("picks by context: quick, everyday, deep, hard", () => {
  const t = (q, x) => { const p = ask(q, x); return `${p.tier}:${p.model}:${p.effort}`; };
  assert.equal(t("hi"), "quick:claude-haiku-5-5:low");
  assert.equal(t("Thanks!"), "quick:claude-haiku-5-5:low");
  assert.equal(t("hello", { task: "fast" }), "quick:claude-haiku-5-5:low");
  assert.equal(t("Suggest a name for my bakery in Pune"), "everyday:claude-sonnet-5-5:low");
  assert.equal(t("What's a good dal recipe for tonight?"), "everyday:claude-sonnet-5-5:low");
  assert.equal(t("Why does my login fail after deploy?"), "deep:claude-opus-5-5:medium");
  assert.equal(t("Compare Postgres and DynamoDB for my app"), "deep:claude-opus-5-5:medium");
  assert.equal(t("fix this:\n```js\nconst a = b(;\n```"), "deep:claude-opus-5-5:medium");
  assert.equal(t("add a dark mode", { task: "code" }), "deep:claude-opus-5-5:medium");
  assert.equal(t("Think carefully: plan my company's cloud migration"), "hard:claude-opus-5-5:high");
  assert.equal(t("summarise", { messages: [{ role: "user", content: "x".repeat(160_000) }] }), "hard:claude-opus-5-5:high");
});

test("images, long context and tool loops go deep; reasons are given", () => {
  const img = { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: "data:," } }] };
  assert.deepEqual([pickClaude({ messages: [img] }).tier, pickClaude({ messages: [img] }).why], ["deep", "reading an image"]);
  const loop = { messages: [{ role: "user", content: "book it" }, { role: "assistant", content: "<tool_call>" }, { role: "user", content: "<tool_response>a</tool_response>" },
    { role: "assistant", content: "<tool_call>" }, { role: "user", content: "<tool_response>b</tool_response>" }] };
  assert.equal(contextOf(loop).toolRounds, 2);
  assert.equal(pickClaude(loop).why, "multi-step tool use");
  assert.equal(contextOf(loop).last, "book it", "judges what the user said, not the tool output");
  const nextTurn = { messages: [...loop.messages, { role: "assistant", content: "Booked." }, { role: "user", content: "thanks" }] };
  assert.deepEqual([contextOf(nextTurn).toolRounds, pickClaude(nextTurn).tier], [0, "quick"], "earlier turns' tools don't count");
  assert.equal(pickClaude({ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "y".repeat(50_000) }, { role: "user", content: "and then?" }] }).why, "long context");
  assert.equal(CLAUDE.deep.model, "claude-opus-5-5");
});
