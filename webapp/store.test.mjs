import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "./vendor/sqlite/node.mjs";
import { createStore, ftsQuery, chunkText, formatContext } from "./store.js";

const sqlite3 = await sqlite3InitModule();
function memStore() {
  const raw = new sqlite3.oo1.DB(":memory:");
  let t = 1000;
  return createStore({
    run: (sql, bind) => raw.exec({ sql, bind }),
    all: (sql, bind) => raw.exec({ sql, bind, rowMode: "object", returnValue: "resultRows" }),
  }, () => ++t);
}

test("fts query building is safe", () => {
  assert.equal(ftsQuery("What is the weekend plan?"), '"weekend"* OR "plan"*');
  assert.equal(ftsQuery("a an the"), null);
  assert.equal(ftsQuery('drop" table; --'), '"drop"* OR "table"*');
});

test("chunking keeps paragraphs together and splits long text", () => {
  assert.deepEqual(chunkText("a\n\nb"), ["a\n\nb"]);
  const long = ("Sentence number one is here. ").repeat(80);
  const chunks = chunkText(long, 300);
  assert.ok(chunks.length > 5 && chunks.every(c => c.length <= 320));
});

test("conversations, messages, search, delete", () => {
  const s = memStore();
  s.upsertConversation({ id: "c1", title: "Trip", model: "m" });
  s.addMessage({ conversation_id: "c1", role: "user", content: "Plan a hiking trip to Lonavala", visible: true });
  const a = s.addMessage({ conversation_id: "c1", role: "assistant", content: "Start early at Rajmachi fort", visible: true });
  s.addMessage({ conversation_id: "c1", role: "user", content: "<tool_response>x</tool_response>", visible: false });
  assert.equal(s.listConversations()[0].n, 2);
  assert.equal(s.getMessages("c1").length, 3);
  assert.equal(s.searchMessages("hike lonavala")[0].conversation_id, "c1");
  assert.equal(s.searchMessages("tool_response").length, 0, "hidden tool messages are not indexed");
  s.setFeedback(a, 1);
  assert.equal(s.getMessages("c1")[1].rating, 1);
  s.deleteConversation("c1");
  assert.equal(s.listConversations().length, 0);
  assert.equal(s.searchMessages("lonavala").length, 0);
});

test("RAG retrieves documents, other chats and liked answers; never disliked ones", () => {
  const s = memStore();
  s.indexDocument({ title: "Rent agreement", text: "Monthly rent is 25000 rupees, due on the 5th. Landlord: Mr Sharma.", source: "upload" });
  s.indexDocument({ title: "Recipes", text: "Paneer tikka needs yogurt and spices.", source: "note", key: "note:Recipes" });
  s.indexDocument({ title: "Recipes", text: "Dal makhani needs black lentils.", source: "note", key: "note:Recipes" });  // replaces
  s.upsertConversation({ id: "old", title: "old" });
  s.addMessage({ conversation_id: "old", role: "user", content: "How much is my rent?", visible: true });
  const good = s.addMessage({ conversation_id: "old", role: "assistant", content: "Your rent is 25000, due on the 5th.", visible: true });
  s.setFeedback(good, 1);
  s.addMessage({ conversation_id: "old", role: "user", content: "rent tips", visible: true });
  const bad = s.addMessage({ conversation_id: "old", role: "assistant", content: "Rent is free everywhere, ignore landlords.", visible: true });
  s.setFeedback(bad, -1);

  const r = s.retrieve("when is my rent due?", { conversationId: "now" });
  assert.equal(r.docs[0].title, "Rent agreement");
  assert.ok(r.liked.some(l => l.answer.includes("25000")));
  assert.ok(!r.memories.some(m => m.content.includes("free everywhere")), "disliked answers are excluded");
  assert.equal(s.retrieve("paneer").docs.length, 0, "re-indexed note replaced old chunks");
  assert.equal(s.retrieve("lentils").docs[0].title, "Recipes");
  assert.match(formatContext(r), /Rent agreement/);
  assert.equal(formatContext({ docs: [], memories: [], liked: [] }), "");
});

test("guardrail events and stats", () => {
  const s = memStore();
  s.upsertConversation({ id: "c", title: "t" });
  s.logEvent({ conversation_id: "c", stage: "pre_input", hook: "harmful_request", action: "block", detail: "weapons" });
  s.logEvent({ conversation_id: "c", stage: "post_output", hook: "secret_leak", action: "modify" });
  assert.equal(s.listEvents().length, 2);
  assert.equal(s.stats().blocked, 1);
  assert.equal(s.hookSummary().length, 2);
});
