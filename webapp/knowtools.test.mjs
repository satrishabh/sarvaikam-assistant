import test from "node:test";
import assert from "node:assert/strict";
import { knowledgeTools, knowledgeSummary, matches } from "./knowtools.js";
import { makeOntology } from "./ontology.js";
import { makeTools, ACTION_TOOLS } from "./tools.js";
import { parseTable } from "./datautil.js";

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
function world() {
  const onto = makeOntology(mem());
  onto.importTable(parseTable("Customer,City,Spend\nKiran Stores,Pune,\"₹12,000\"\nMehta & Sons,Surat,4500\nPatil Foods,Pune,7000"), "Customer");
  const a = onto.upsert("person", { name: "Asha Rao", props: { role: "designer" } }), w = onto.upsert("project", { name: "Website revamp", props: { status: "open" } });
  onto.link(a.id, "works_on", w.id);
  return onto;
}

test("conditions: contains, numbers with ₹ and commas, equals, not", () => {
  assert.ok(matches("Pune", "pun")); assert.ok(matches(12000, ">5,000")); assert.ok(!matches(4500, ">=₹5000"));
  assert.ok(matches("Done", "=done")); assert.ok(matches("open", "!done")); assert.ok(matches("2026-12-20", ">2026-12-01"));
});

test("query: filter, count, sum, linked_to, unknown type", () => {
  const k = knowledgeTools(world()).impl;
  const r = k.knowledge_query({ type: "customers", where: { City: "Pune" }, sum: "Spend" });
  assert.match(r, /^2 customers match\. Total Spend: 19,000 \(average 9,500, over 2\)/);
  assert.match(r, /Kiran Stores/); assert.ok(!r.includes("Mehta"));
  assert.match(k.knowledge_query({ type: "customer", where: '{"Spend": ">5000"}' }), /^2 customers match/);
  assert.match(k.knowledge_query({ type: "Person", linked_to: "website revamp" }), /1 person match\.\n- 👤 Asha Rao \(role: designer\)/);
  assert.match(k.knowledge_query({ type: "spaceship" }), /No "spaceship" type/);
  assert.equal(k.knowledge_query({ type: "customer", where: { City: "Delhi" } }), "No customers match.");
});

test("get, save, link through the chat's tool runner, with action gating names", async () => {
  const onto = world(), kt = knowledgeTools(onto);
  const T = makeTools(mem(), undefined, { extra: kt, onto });
  assert.ok(T.schemas.some(s => s.function.name === "knowledge_query"));
  assert.match(await T.run("knowledge_get", { name: "asha rao" }), /Person: Asha Rao\nrole: designer\nLinks:\n  • works on → Website revamp/);
  assert.equal(await T.run("knowledge_save", { type: "Person", name: "Ravi", fields: { role: "manager" } }), "Saved person “Ravi” (role: manager).");
  assert.match(await T.run("knowledge_save", { type: "Person", name: "ravi", fields: { role: "director" } }), /^Updated/);
  assert.equal(await T.run("knowledge_link", { from: "Ravi", relation: "manages", to: "Website revamp" }), "Linked: Ravi manages → Website revamp.");
  assert.match(await T.run("knowledge_link", { from: "Ghost", relation: "x", to: "Ravi" }), /^Error: I don't know "Ghost"/);
  assert.match(await T.run("knowledge_save", { type: "Vehicle", name: "Activa" }), /Saved vehicle/);
  assert.ok(ACTION_TOOLS.has("knowledge_save") && ACTION_TOOLS.has("knowledge_link"));
});

test("to-dos mirror into the graph's Tasks", async () => {
  const onto = makeOntology(mem());
  const T = makeTools(mem(), undefined, { onto });
  await T.run("add_task", { text: "Send invoice to Kiran Stores", due: "Friday" });
  assert.deepEqual(onto.find("task", "send invoice to kiran stores").props, { status: "open", due: "Friday" });
  await T.run("complete_task", { id: 1 });
  assert.equal(onto.find("task", "Send invoice to Kiran Stores").props.status, "done");
});

test("system prompt summary lists only types in use", () => {
  assert.equal(knowledgeSummary(makeOntology(mem())), "");
  assert.match(knowledgeSummary(world()), /Customers \(3; fields: City, Spend\) · People \(1; fields: role, email/);
});
