// Chat tools over the knowledge graph: precise questions ("how many customers in Pune?",
// "total spend above ₹5,000", "who works on the website?") and updates ("Asha now leads it").
// Plugs into makeTools(…, { extra }) so the chat's tool loop, guardrails and confirmations apply.

const S = { type: "string" }, I = { type: "integer" };
const fn = (name, description, properties = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const norm = s => String(s ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}.]+/gu, " ").trim();
const fmt = v => typeof v === "number" ? v.toLocaleString("en-IN") : String(v);

/** "Pune" (contains), ">5000", "<= 10", "=done", "2026-12" (prefix for dates), "!done". */
export function matches(value, cond) {
  const c = String(cond).trim(), v = value ?? "";
  const m = c.match(/^(>=|<=|>|<|=|!=|!)\s*(.+)$/);
  if (m) {
    const [, op, rhs] = m, a = typeof v === "number" ? v : Number(String(v).replace(/[₹,\s]/g, "")), b = Number(String(rhs).replace(/[₹,\s]/g, ""));
    const numeric = Number.isFinite(a) && Number.isFinite(b) && String(v) !== "";
    switch (op) {
      case ">": return numeric ? a > b : String(v) > rhs;
      case "<": return numeric ? a < b : String(v) < rhs;
      case ">=": return numeric ? a >= b : String(v) >= rhs;
      case "<=": return numeric ? a <= b : String(v) <= rhs;
      case "=": return numeric ? a === b : norm(v) === norm(rhs);
      default: return !norm(v).includes(norm(rhs));                     // != and !
    }
  }
  return norm(v).includes(norm(c));
}

export function knowledgeTools(onto) {
  const typeOf = name => name ? onto.type(String(name)) || onto.typeNamed(String(name)) : null;
  const findAny = name => { for (const t of onto.types()) { const o = onto.find(t.id, name); if (o) return o; } return onto.search(name, { limit: 1 })[0] || null; };
  const line = o => { const t = onto.type(o.type), p = Object.entries(o.props).slice(0, 8).map(([k, v]) => `${k}: ${fmt(v)}`).join("; ");
    return `- ${t?.icon ?? ""} ${o.name}${p ? ` (${p})` : ""}`; };
  const relLine = n => n.dir === "out" ? `  • ${n.rel.replace(/_/g, " ")} → ${n.obj.name}` : `  • ${n.obj.name} ${n.rel.replace(/_/g, " ")} → this`;

  const impl = {
    knowledge_query: ({ type = "", where = {}, search = "", linked_to = "", sum = "", limit = 20 }) => {
      const t = typeOf(type);
      if (type && !t) return `No "${type}" type. Types: ${onto.types().map(x => x.plural).join(", ")}.`;
      let list = search ? onto.search(search, { limit: 500, type: t?.id ?? null }) : onto.objects(t?.id);
      let conds = where;
      if (typeof conds === "string") { try { conds = JSON.parse(conds); } catch { conds = {}; } }
      for (const [field, cond] of Object.entries(conds || {})) {
        list = list.filter(o => {
          if (norm(field) === "name") return matches(o.name, cond);
          const key = Object.keys(o.props).find(k => norm(k) === norm(field));
          return matches(key ? o.props[key] : "", cond);
        });
      }
      if (linked_to) { const target = findAny(linked_to); list = target ? list.filter(o => onto.neighbours(o.id).some(n => n.obj.id === target.id)) : []; }
      const what = t ? t.plural.toLowerCase() : "things";
      if (!list.length) return `No ${what} match.`;
      let out = `${list.length} ${list.length === 1 && t ? t.name.toLowerCase() : what} match.`;
      if (sum) {
        const key = o => Object.keys(o.props).find(k => norm(k) === norm(sum));
        const nums = list.map(o => o.props[key(o)]).filter(v => typeof v === "number");
        if (nums.length) out += ` Total ${sum}: ${fmt(nums.reduce((a, b) => a + b, 0))} (average ${fmt(Math.round(nums.reduce((a, b) => a + b, 0) / nums.length * 100) / 100)}, over ${nums.length}).`;
        else out += ` No numbers in "${sum}".`;
      }
      const n = Math.max(1, Math.min(50, Number(limit) || 20));
      return `${out}\n${list.slice(0, n).map(line).join("\n")}${list.length > n ? `\n…and ${list.length - n} more.` : ""}`;
    },
    knowledge_get: ({ name }) => {
      const o = findAny(name); if (!o) return `Nothing called "${name}" in the knowledge graph.`;
      const t = onto.type(o.type), nb = onto.neighbours(o.id);
      return `${t.name}: ${o.name}\n${Object.entries(o.props).map(([k, v]) => `${k}: ${fmt(v)}`).join("\n") || "(no details)"}${nb.length ? `\nLinks:\n${nb.slice(0, 30).map(relLine).join("\n")}` : ""}`;
    },
    knowledge_save: ({ type, name, fields = {} }) => {
      let t = typeOf(type);
      if (!t) t = onto.defineType({ name: String(type).slice(0, 30) });
      let f = fields; if (typeof f === "string") { try { f = JSON.parse(f); } catch { f = {}; } }
      const existed = !!onto.find(t.id, name);
      const o = onto.upsert(t.id, { name, props: f || {} }, "chat:tool");
      return `${existed ? "Updated" : "Saved"} ${t.name.toLowerCase()} “${o.name}”${Object.keys(f || {}).length ? ` (${Object.entries(f).map(([k, v]) => `${k}: ${fmt(v)}`).join("; ")})` : ""}.`;
    },
    knowledge_link: ({ from, relation, to }) => {
      const a = findAny(from), b = findAny(to);
      if (!a || !b) return `Error: I don't know ${!a ? `"${from}"` : `"${to}"`} yet. Save it first with knowledge_save.`;
      onto.link(a.id, relation, b.id, "chat:tool");
      return `Linked: ${a.name} ${String(relation).replace(/_/g, " ")} → ${b.name}.`;
    },
  };
  const schemas = [
    fn("knowledge_query", "Query the user's knowledge graph (people, projects, tasks, customers… they told you about or imported). Use for counts, lists, filters and totals. `where` maps field to a condition: \"Pune\" (contains), \">5000\", \"<=10\", \"=done\", \"!done\". `sum` totals a number field. `linked_to` keeps things linked to that name.",
      { type: S, where: { type: "object" }, search: S, linked_to: S, sum: S, limit: I }),
    fn("knowledge_get", "Everything known about one person, project, customer… by name, including its links.", { name: S }, ["name"]),
    fn("knowledge_save", "Create or update a thing in the knowledge graph when the user tells you about it or asks to change it. `type` like Person, Project, Customer; `fields` like {\"role\":\"manager\"}.", { type: S, name: S, fields: { type: "object" } }, ["type", "name"]),
    fn("knowledge_link", "Record a relation the user stated, e.g. from \"Asha\", relation \"works_on\", to \"Website revamp\".", { from: S, relation: S, to: S }, ["from", "relation", "to"]),
  ];
  return { impl, schemas, actions: ["knowledge_save", "knowledge_link"] };
}

/** One line for the system prompt: which types exist, with counts and fields. */
export function knowledgeSummary(onto) {
  const counts = {}; for (const o of onto.objects()) counts[o.type] = (counts[o.type] || 0) + 1;
  const used = onto.types().filter(t => counts[t.id]).sort((a, b) => counts[b.id] - counts[a.id]);
  return used.length ? used.map(t => `${t.plural} (${counts[t.id]}${t.fields.length ? `; fields: ${t.fields.slice(0, 6).map(f => f.name).join(", ")}` : ""})`).join(" · ") : "";
}
