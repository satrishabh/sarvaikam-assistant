import test from "node:test";
import assert from "node:assert/strict";
import { makeOntology, parseExtraction, worthExtracting, BASE_TYPES, LIMITS } from "./ontology.js";
import { parseTable } from "./datautil.js";

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const fresh = () => { let n = 0, t = 1000; return makeOntology(mem(), { id: () => `o${++n}`, now: () => ++t }); };

test("base types exist; types match by name, plural or id; new types get fields", () => {
  const o = fresh();
  assert.equal(o.types().length, BASE_TYPES.length);
  assert.equal(o.typeNamed("people").id, "person"); assert.equal(o.typeNamed("Tasks").id, "task");
  const c = o.defineType({ name: "customer", fields: [{ name: "city", type: "text" }, { name: "spend", type: "number" }, { name: "Name" }] });
  assert.equal(c.name, "Customer"); assert.deepEqual(c.fields.map(f => f.name), ["city", "spend"], "'name' is built in");
  assert.equal(o.defineType({ name: "Customers" }).id, "customer", "same type, not a duplicate");
});

test("upsert merges by name (case/spacing), keeps sources, links dedupe, neighbours both ways", () => {
  const o = fresh();
  const a = o.upsert("person", { name: "Asha Rao", props: { role: "Designer" } }, "chat:1");
  const b = o.upsert("person", { name: "  asha  rao ", props: { email: "asha@example.com", role: "" } }, "chat:2");
  assert.equal(a.id, b.id); assert.deepEqual(o.get(a.id).props, { role: "Designer", email: "asha@example.com" });
  assert.deepEqual(o.get(a.id).sources, ["chat:1", "chat:2"]);
  const p = o.upsert("project", { name: "Website revamp" });
  o.link(a.id, "works on", p.id, "chat:1"); o.link(a.id, "works_on", p.id, "chat:2");
  assert.equal(o.links().length, 1); assert.equal(o.links()[0].rel, "works_on");
  assert.equal(o.neighbours(p.id)[0].dir, "in"); assert.equal(o.neighbours(a.id)[0].obj.name, "Website revamp");
  o.remove(p.id); assert.equal(o.links().length, 0, "links go with the object");
  assert.throws(() => o.upsert("person", { name: " " }), /needs a name/);
  assert.throws(() => o.upsert("nope", { name: "x" }), /Unknown type/);
});

test("applyExtraction: creates objects, new types and relations; ignores junk", () => {
  const o = fresh();
  const r = o.applyExtraction({ entities: [
    { type: "Person", name: "Ravi", props: { role: "manager" } },
    { type: "Organization", name: "ScaleSafe" },
    { type: "Vehicle", name: "Activa", props: { year: 2021 } },
    { type: "", name: "x" }, null, { type: "Task", name: "" },
  ], relations: [{ from: "Ravi", rel: "works at", to: "ScaleSafe" }, { from: "Ravi", rel: "owns", to: "Ghost" }] }, "chat:9");
  assert.deepEqual(r, { objects: 3, links: 1 });
  assert.equal(o.typeNamed("vehicle").name, "Vehicle"); assert.equal(o.find("vehicle", "activa").props.year, 2021);
  assert.equal(o.applyExtraction({ entities: [{ type: "person", name: "RAVI" }] }, "chat:10").objects, 0, "merged, not duplicated");
  assert.deepEqual(o.applyExtraction("garbage"), { objects: 0, links: 0 });
});

test("search and chat context: name hits beat property hits; links shown; size capped", () => {
  const o = fresh();
  const a = o.upsert("person", { name: "Asha Rao", props: { role: "designer" } });
  const w = o.upsert("project", { name: "Website revamp", props: { status: "in progress", description: "with Asha" } });
  o.link(a.id, "works_on", w.id);
  assert.equal(o.search("what is Asha doing")[0].name, "Asha Rao");
  const ctx = o.contextFor("How is the website revamp going?");
  assert.match(ctx, /Project “Website revamp” \(status: in progress/); assert.match(ctx, /Person “Asha Rao” works on → this/);
  assert.equal(o.contextFor("hello"), "");
  assert.ok(o.contextFor("Asha website", { maxChars: 120 }).length <= 120 + 80);
});

test("spreadsheet import makes a typed object set; table() gives rows back for apps", () => {
  const o = fresh();
  const t = parseTable("Customer,City,Spend\nKiran Stores,Pune,\"₹12,000\"\nMehta & Sons,Surat,4500\n,Nowhere,1");
  const r = o.importTable(t, "Customer");
  assert.equal(r.count, 2); assert.equal(r.type.name, "Customer");
  assert.deepEqual(r.type.fields.map(f => [f.name, f.type]), [["City", "text"], ["Spend", "number"]]);
  const tbl = o.table("customer");
  assert.deepEqual(tbl.columns, ["name", "City", "Spend"]);
  assert.deepEqual(tbl.rows.map(x => [x.name, x.Spend]).sort(), [["Kiran Stores", 12000], ["Mehta & Sons", 4500]]);
  assert.ok(tbl.rows.every(x => x.id));
});

test("export/import round trip; bad files rejected; built-ins protected; limits", () => {
  const a = fresh();
  const p = a.upsert("person", { name: "Asha" }), q = a.upsert("project", { name: "Site" }); a.link(p.id, "works_on", q.id);
  const b = fresh(); assert.deepEqual(b.import(a.export()), { objects: 2, links: 1 });
  assert.equal(b.neighbours(b.find("person", "asha").id)[0].obj.name, "Site");
  assert.throws(() => b.import("{}"), /knowledge file/);
  assert.throws(() => b.removeType("person"), /Built-in/);
  b.defineType({ name: "Gadget" }); b.upsert("gadget", { name: "Phone" }); b.removeType("gadget");
  assert.equal(b.typeNamed("gadget"), null); assert.equal(b.stats().objects, 2);
  assert.equal(b.upsert("topic", { name: "x".repeat(500) }).name.length, LIMITS.name);
});

test("extraction reply parsing and the 'worth it' filter", () => {
  assert.deepEqual(parseExtraction('<think>hmm</think>```json\n{"entities":[{"type":"Person","name":"A"}],"relations":[]}\n```'), { entities: [{ type: "Person", name: "A" }], relations: [] });
  assert.equal(parseExtraction("no json here"), null);
  assert.equal(parseExtraction('{"foo":1}'), null);
  assert.ok(worthExtracting("My manager Ravi wants the Website revamp done by Friday"));
  assert.ok(!worthExtracting("hi there")); assert.ok(!worthExtracting("what is 18% of 2340?"));
});

test("ontology brief tells the builder to use the live data API", async () => {
  const { ontologyBrief } = await import("./ontology.js");
  const o = fresh(); o.upsert("person", { name: "Asha", props: { role: "designer" } });
  const b = ontologyBrief(o.type("person"), o.table("person"));
  assert.match(b, /sarvaikam\.data\.list\("person"\)/); assert.match(b, /- role: text/); assert.match(b, /"name":"Asha"/);
});

test("new types get a fitting icon and plural", () => {
  const o = fresh();
  assert.equal(o.defineType({ name: "Customer" }).icon, "🛒");
  const c = o.defineType({ name: "Company" }); assert.equal(c.plural, "Companies"); assert.equal(c.icon, "🔷");
  assert.equal(o.defineType({ name: "Survey" }).plural, "Surveys");
});

test("merge folds a duplicate in: props fill gaps, aliases, links move without duplicates", () => {
  const o = makeOntology(mem());
  const a = o.upsert("person", { name: "Asha Rao", props: { role: "designer" } }, "chat:1");
  const b = o.upsert("person", { name: "Asha", props: { role: "intern", phone: "98200" } }, "chat:2");
  const w = o.upsert("project", { name: "Website" }), x = o.upsert("project", { name: "App" });
  o.link(a.id, "works_on", w.id); o.link(b.id, "works_on", w.id); o.link(b.id, "leads", x.id); o.link(x.id, "owned_by", b.id);
  const k = o.merge(a.id, b.id);
  assert.deepEqual(k.props, { role: "designer", phone: "98200" });
  assert.deepEqual(k.aliases, ["Asha"]); assert.deepEqual(k.sources, ["chat:1", "chat:2"]);
  assert.equal(o.get(b.id), null); assert.equal(o.find("person", "asha").id, a.id, "later mentions land on the kept one");
  assert.deepEqual(o.neighbours(a.id).map(n => `${n.dir}:${n.rel}:${n.obj.name}`).sort(), ["in:owned_by:App", "out:leads:App", "out:works_on:Website"]);
  assert.throws(() => o.merge(a.id, w.id), /same type/); assert.throws(() => o.merge(a.id, a.id), /different/);
});

test("duplicates: same name, name prefix, one-letter typo; not different people", () => {
  const o = makeOntology(mem());
  const ar = o.upsert("person", { name: "Asha Rao", props: { role: "designer" } });
  o.upsert("person", { name: "Asha" }); o.upsert("person", { name: "Ravi Kumar" }); o.upsert("person", { name: "Ravi Kumarr" });
  o.upsert("person", { name: "Kiran" }); o.upsert("person", { name: "Karan" }); o.upsert("person", { name: "MehtaSons" });
  o.upsert("person", { name: "Mehta Sons" }); o.upsert("project", { name: "Asha" });
  const d = o.duplicates().map(p => `${p.a.name}|${p.b.name}|${p.why}`).sort();
  assert.deepEqual(d, ["Asha Rao|Asha|one name starts the other", "MehtaSons|Mehta Sons|same name", "Ravi Kumar|Ravi Kumarr|one letter apart"].sort());
  assert.equal(o.duplicates({ of: ar.id }).length, 1);
  assert.equal(o.duplicates({ type: "project" }).length, 0);
});
