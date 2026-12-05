// The user's ontology: one shared, typed model of their world.
//   types   — kinds of things (Person, Project, Task… or Customer, Order from a spreadsheet), with fields
//   objects — the things themselves (name + properties), each remembering where it came from
//   links   — typed relations between objects ("Asha works_on Website")
// The chat assistant fills it from conversations; the app builder uses it as a data model, and apps
// read and write it through `sarvaikam.data`. It lives in this browser like everything else.
import { profile } from "./datautil.js";

export const BASE_TYPES = [
  { id: "person", name: "Person", plural: "People", icon: "👤", fields: [{ name: "role", type: "text" }, { name: "email", type: "text" }, { name: "phone", type: "text" }, { name: "notes", type: "text" }] },
  { id: "organization", name: "Organization", plural: "Organizations", icon: "🏢", fields: [{ name: "kind", type: "text" }, { name: "city", type: "text" }, { name: "website", type: "text" }] },
  { id: "project", name: "Project", plural: "Projects", icon: "📁", fields: [{ name: "status", type: "category" }, { name: "due", type: "date" }, { name: "description", type: "text" }] },
  { id: "task", name: "Task", plural: "Tasks", icon: "✅", fields: [{ name: "status", type: "category" }, { name: "due", type: "date" }, { name: "priority", type: "category" }] },
  { id: "place", name: "Place", plural: "Places", icon: "📍", fields: [{ name: "city", type: "text" }, { name: "address", type: "text" }] },
  { id: "event", name: "Event", plural: "Events", icon: "📅", fields: [{ name: "date", type: "date" }, { name: "description", type: "text" }] },
  { id: "topic", name: "Topic", plural: "Topics", icon: "💡", fields: [{ name: "description", type: "text" }] },
];
export const LIMITS = { types: 40, objects: 5000, links: 20000, fields: 40, value: 2000, name: 120 };
const FIELD_TYPES = ["text", "number", "date", "category", "boolean"];

const ICONS = [[/customer|client|buyer/i, "🛒"], [/product|item|stock|inventory/i, "📦"], [/order|invoice|bill|receipt/i, "🧾"], [/student|course|class/i, "🎓"],
  [/book|article|paper/i, "📚"], [/vehicle|car|bike|scooter/i, "🚗"], [/employee|staff|member|team/i, "🧑‍💼"], [/supplier|vendor/i, "🚚"], [/expense|payment|transaction/i, "💸"],
  [/recipe|dish|meal/i, "🍲"], [/lead|deal|opportunit/i, "🎯"], [/property|flat|house/i, "🏠"], [/patient|doctor/i, "🩺"], [/movie|film|show/i, "🎬"], [/song|music/i, "🎵"]];
const guessIcon = name => ICONS.find(([re]) => re.test(name))?.[1] || "🔷";
export const slugId = s => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const norm = s => String(s ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const relId = s => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "related_to";
const clean = v => typeof v === "number" || typeof v === "boolean" ? v : String(v ?? "").slice(0, LIMITS.value).trim();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const words = s => norm(s).split(" ").filter(w => w.length > 1);

/** At most one insertion, deletion or substitution apart. */
function near(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

export function makeOntology(ls = globalThis.localStorage, { now = () => Date.now(), id = uid } = {}) {
  const KEY = "sv.onto";
  const read = () => {
    let v; try { v = JSON.parse(ls.getItem(KEY) || "null"); } catch { v = null; }
    v ||= { v: 1, types: {}, objects: {}, links: [] };
    for (const t of BASE_TYPES) v.types[t.id] ||= { ...t, builtin: true };
    return v;
  };
  const write = v => ls.setItem(KEY, JSON.stringify(v));
  const typeOf = (v, nameOrId) => {
    const n = norm(nameOrId); if (!n) return null;
    return v.types[slugId(nameOrId)] || Object.values(v.types).find(t => norm(t.name) === n || norm(t.plural) === n || norm(t.name) + "s" === n) || null;
  };
  const findIn = (v, typeId, name) => { const n = norm(name); return n ? Object.values(v.objects).find(o => o.type === typeId && (norm(o.name) === n || (o.aliases || []).some(a => norm(a) === n))) ?? null : null; };

  function defineTypeIn(v, { name, plural, icon, fields = [] }) {
    const nm = String(name || "").trim().slice(0, 40); if (!nm) throw new Error("A type needs a name.");
    let t = typeOf(v, nm);
    if (!t) {
      if (Object.keys(v.types).length >= LIMITS.types) throw new Error(`You can have up to ${LIMITS.types} object types.`);
      let tid = slugId(nm) || "type", n = 2; while (v.types[tid]) tid = `${slugId(nm)}-${n++}`;
      t = v.types[tid] = { id: tid, name: nm[0].toUpperCase() + nm.slice(1), plural: plural || (nm.endsWith("s") ? nm : nm.endsWith("y") && !/[aeiou]y$/i.test(nm) ? nm.slice(0, -1) + "ies" : nm + "s"), icon: icon || guessIcon(nm), fields: [] };
    }
    for (const f of fields) {
      const fname = String(f.name ?? f).trim().slice(0, 60);
      if (!fname || norm(fname) === "name" || t.fields.some(x => norm(x.name) === norm(fname)) || t.fields.length >= LIMITS.fields) continue;
      t.fields.push({ name: fname, type: FIELD_TYPES.includes(f.type) ? f.type : "text" });
    }
    return t;
  }

  function upsertIn(v, typeId, { name, props = {}, aliases = [] }, source) {
    const t = v.types[typeId]; if (!t) throw new Error(`Unknown type "${typeId}".`);
    const nm = String(name ?? "").trim().slice(0, LIMITS.name); if (!nm) throw new Error("Every object needs a name.");
    let o = findIn(v, typeId, nm);
    if (!o) {
      if (Object.keys(v.objects).length >= LIMITS.objects) throw new Error(`Your knowledge is full (${LIMITS.objects} objects). Delete some first.`);
      o = v.objects[id()] = null; const oid = Object.keys(v.objects).find(k => v.objects[k] === null);
      o = v.objects[oid] = { id: oid, type: typeId, name: nm, props: {}, sources: [], created: now(), updated: now() };
    }
    for (const [k, val] of Object.entries(props || {})) {
      const key = String(k).trim().slice(0, 60); const c = clean(val);
      if (!key || norm(key) === "name" || norm(key) === "id" || c === "" || c == null) continue;
      if (!t.fields.some(f => norm(f.name) === norm(key)) && t.fields.length < LIMITS.fields) t.fields.push({ name: key, type: typeof c === "number" ? "number" : "text" });
      o.props[t.fields.find(f => norm(f.name) === norm(key))?.name ?? key] = c;
    }
    for (const a of aliases) if (norm(a) && norm(a) !== norm(o.name) && !(o.aliases ||= []).some(x => norm(x) === norm(a))) o.aliases.push(String(a).slice(0, LIMITS.name));
    if (source && !o.sources.includes(source)) o.sources = [...o.sources, source].slice(-20);
    o.updated = now();
    return o;
  }

  function linkIn(v, from, rel, to, source) {
    if (!v.objects[from] || !v.objects[to] || from === to) return null;
    const r = relId(rel);
    let l = v.links.find(x => x.from === from && x.to === to && x.rel === r);
    if (!l) { if (v.links.length >= LIMITS.links) return null; l = { id: id(), from, rel: r, to, sources: [] }; v.links.push(l); }
    if (source && !l.sources.includes(source)) l.sources = [...l.sources, source].slice(-10);
    return l;
  }

  const api = {
    types: () => Object.values(read().types),
    type: tid => read().types[tid] || null,
    typeNamed: n => typeOf(read(), n),
    defineType(spec) { const v = read(); const t = defineTypeIn(v, spec); write(v); return t; },
    removeType(tid) {
      const v = read(); if (v.types[tid]?.builtin) throw new Error("Built-in types can't be removed.");
      const gone = new Set(Object.values(v.objects).filter(o => o.type === tid).map(o => o.id));
      for (const g of gone) delete v.objects[g];
      v.links = v.links.filter(l => !gone.has(l.from) && !gone.has(l.to)); delete v.types[tid]; write(v);
    },
    objects: tid => Object.values(read().objects).filter(o => !tid || o.type === tid).sort((a, b) => b.updated - a.updated),
    get: oid => read().objects[oid] || null,
    find: (tid, name) => findIn(read(), tid, name),
    upsert(tid, obj, source) { const v = read(); const o = upsertIn(v, tid, obj, source); write(v); return o; },
    update(oid, { name, props }) {
      const v = read(), o = v.objects[oid]; if (!o) return null;
      if (name && String(name).trim()) o.name = String(name).trim().slice(0, LIMITS.name);
      if (props) { o.props = {}; upsertIn(v, o.type, { name: o.name, props }); }
      o.updated = now(); write(v); return o;
    },
    remove(oid) { const v = read(); delete v.objects[oid]; v.links = v.links.filter(l => l.from !== oid && l.to !== oid); write(v); },
    link(from, rel, to, source) { const v = read(); const l = linkIn(v, from, rel, to, source); write(v); return l; },
    unlink(lid) { const v = read(); v.links = v.links.filter(l => l.id !== lid); write(v); },
    links: () => read().links,
    /** Everything linked to an object: [{link, rel, dir: "out"|"in", obj}]. */
    neighbours(oid) {
      const v = read();
      return v.links.filter(l => l.from === oid || l.to === oid).map(l => ({ link: l, rel: l.rel, dir: l.from === oid ? "out" : "in", obj: v.objects[l.from === oid ? l.to : l.from] })).filter(n => n.obj);
    },
    /** Objects matching words in `text`, best first. */
    search(text, { limit = 8, type = null } = {}) {
      const q = new Set(words(text)); if (!q.size) return [];
      const scored = [];
      for (const o of Object.values(read().objects)) {
        if (type && o.type !== type) continue;
        const nameW = words([o.name, ...(o.aliases || [])].join(" ")), propW = words(Object.values(o.props).join(" "));
        let s = 0;
        for (const w of nameW) if (q.has(w)) s += 3;
        for (const w of propW) if (q.has(w)) s += 1;
        if (norm(text).includes(norm(o.name)) && norm(o.name).length > 2) s += 4;
        if (s) scored.push({ o, s });
      }
      return scored.sort((a, b) => b.s - a.s || b.o.updated - a.o.updated).slice(0, limit).map(x => x.o);
    },
    /** Short context block for the chat: matching objects plus their direct links. */
    contextFor(text, { limit = 6, maxChars = 1500 } = {}) {
      const v = read(), hits = api.search(text, { limit });
      if (!hits.length) return "";
      const label = o => `${v.types[o.type]?.name ?? o.type} “${o.name}”`;
      const lines = hits.map(o => {
        const props = Object.entries(o.props).slice(0, 6).map(([k, val]) => `${k}: ${val}`).join("; ");
        const rel = v.links.filter(l => l.from === o.id || l.to === o.id).slice(0, 5)
          .map(l => l.from === o.id ? `${l.rel.replace(/_/g, " ")} → ${label(v.objects[l.to])}` : `${label(v.objects[l.from])} ${l.rel.replace(/_/g, " ")} → this`).join("; ");
        return `- ${label(o)}${props ? ` (${props})` : ""}${rel ? ` — ${rel}` : ""}`;
      });
      let out = "From the user's knowledge graph (facts they shared before):\n";
      for (const l of lines) { if (out.length + l.length > maxChars) break; out += l + "\n"; }
      return out.trim();
    },
    /**
     * Merge what the AI extracted from a conversation: {entities:[{type,name,props,aliases}], relations:[{from,rel,to}]}.
     * Unknown types become new types (within limits). Returns {objects, links} counts.
     */
    applyExtraction(x, source) {
      const v = read(); let objects = 0, links = 0; const byName = new Map();
      for (const e of (Array.isArray(x?.entities) ? x.entities : []).slice(0, 40)) {
        try {
          if (!e || !String(e.name ?? "").trim() || !String(e.type ?? "").trim()) continue;
          const t = typeOf(v, e.type) || defineTypeIn(v, { name: String(e.type).replace(/[^\p{L}\p{N} ]/gu, "").slice(0, 30) || "Thing" });
          const before = Object.keys(v.objects).length;
          const o = upsertIn(v, t.id, { name: e.name, props: e.props && typeof e.props === "object" ? e.props : {}, aliases: Array.isArray(e.aliases) ? e.aliases : [] }, source);
          if (Object.keys(v.objects).length > before) objects++;
          byName.set(norm(e.name), o);
        } catch { /* skip one bad entity, keep the rest */ }
      }
      const resolve = n => byName.get(norm(n)) || Object.values(v.objects).find(o => norm(o.name) === norm(n));
      for (const r of (Array.isArray(x?.relations) ? x.relations : []).slice(0, 60)) {
        const a = r && resolve(r.from), b = r && resolve(r.to);
        if (a && b && r.rel) { const n = v.links.length; linkIn(v, a.id, r.rel, b.id, source); if (v.links.length > n) links++; }
      }
      write(v); return { objects, links };
    },
    /** A type's objects as a table (for the app builder). */
    table(tid) {
      const t = api.type(tid); if (!t) return null;
      const columns = ["name", ...t.fields.map(f => f.name)];
      return { columns, rows: api.objects(tid).map(o => ({ id: o.id, name: o.name, ...Object.fromEntries(t.fields.map(f => [f.name, o.props[f.name] ?? ""])) })) };
    },
    /** Import spreadsheet rows as objects of a (new or existing) type. */
    importTable(table, typeName, source = "import") {
      const v = read(), prof = profile(table);
      const uniqueText = c => { const vals = table.rows.map(r => r[c]).filter(x => x !== "" && x != null); return vals.length > 0 && vals.every(x => typeof x === "string") && new Set(vals.map(norm)).size === vals.length; };
      const nameCol = table.columns.find(c => /^(name|title|full name|item|product)$/i.test(c)) || table.columns.find(uniqueText) || table.columns[0];
      const t = defineTypeIn(v, { name: typeName, fields: prof.filter(p => p.name !== nameCol).map(p => ({ name: p.name, type: p.type })) });
      let n = 0;
      for (const r of table.rows) {
        if (String(r[nameCol] ?? "").trim() === "") continue;
        const { [nameCol]: nm, ...props } = r;
        try { upsertIn(v, t.id, { name: String(nm), props }, source); n++; } catch (e) { if (/full/.test(e.message)) break; }
      }
      write(v); return { type: t, count: n };
    },
    /**
     * Fold `dropId` into `keepId` (same type): keep's values win, drop's fill the gaps; drop's name and
     * aliases become aliases (so later chats land on the kept one); links move over, without duplicates.
     */
    merge(keepId, dropId) {
      const v = read(), k = v.objects[keepId], d = v.objects[dropId];
      if (!k || !d || k === d) throw new Error("Pick two different things to merge.");
      if (k.type !== d.type) throw new Error("Only things of the same type can be merged.");
      for (const [key, val] of Object.entries(d.props)) if (!Object.keys(k.props).some(x => norm(x) === norm(key))) k.props[key] = val;
      for (const a of [d.name, ...(d.aliases || [])]) if (norm(a) !== norm(k.name) && !(k.aliases ||= []).some(x => norm(x) === norm(a))) k.aliases.push(a);
      k.sources = [...new Set([...k.sources, ...d.sources])].slice(-20);
      k.created = Math.min(k.created, d.created); k.updated = now();
      const moved = v.links.filter(l => l.from === dropId || l.to === dropId);
      v.links = v.links.filter(l => l.from !== dropId && l.to !== dropId);
      delete v.objects[dropId];
      for (const l of moved) { const nl = linkIn(v, l.from === dropId ? keepId : l.from, l.rel, l.to === dropId ? keepId : l.to); if (nl) nl.sources = [...new Set([...nl.sources, ...l.sources])].slice(-10); }
      write(v); return k;
    },
    /**
     * Likely duplicates within a type: same name apart from spacing/punctuation, one name being the
     * start of the other ("Asha" / "Asha Rao"), or a one-letter typo in a name of 7+ letters (so Kiran and Karan stay apart).
     * Returns [{a, b, why}] (a = the one with more detail), at most `limit`.
     */
    duplicates({ type = null, of = null, limit = 50 } = {}) {
      const v = read(), all = Object.values(v.objects).filter(o => (!type || o.type === type) && (!of || o.type === v.objects[of]?.type));
      const names = o => [o.name, ...(o.aliases || [])].map(norm).filter(Boolean);
      const weight = o => Object.keys(o.props).length + v.links.filter(l => l.from === o.id || l.to === o.id).length;
      const out = [];
      for (let i = 0; i < all.length && out.length < limit; i++) for (let j = i + 1; j < all.length && out.length < limit; j++) {
        const x = all[i], y = all[j]; if (x.type !== y.type || (of && x.id !== of && y.id !== of)) continue;
        let why = null;
        for (const p of names(x)) for (const q of names(y)) {
          if (why) break;
          const [s, l] = p.length <= q.length ? [p, q] : [q, p];
          if (p.replace(/ /g, "") === q.replace(/ /g, "")) why = "same name";
          else if (s.length >= 3 && l.startsWith(s + " ")) why = "one name starts the other";
          else if (s.length >= 7 && l.length - s.length <= 1 && near(s, l)) why = "one letter apart";
        }
        if (why) out.push(weight(x) >= weight(y) ? { a: x, b: y, why } : { a: y, b: x, why });
      }
      return out;
    },
    stats() { const v = read(); return { types: Object.keys(v.types).length, objects: Object.keys(v.objects).length, links: v.links.length }; },
    export: () => JSON.stringify(read(), null, 1),
    import(json) {
      const x = typeof json === "string" ? JSON.parse(json) : json;
      if (!x || typeof x !== "object" || !x.types || !x.objects || !Array.isArray(x.links)) throw new Error("That isn't a Sarvaikam knowledge file.");
      const v = read(); let objects = 0, links = 0; const map = new Map();
      for (const t of Object.values(x.types)) { try { const nt = defineTypeIn(v, t); map.set(t.id, nt.id); } catch { /* limit reached */ } }
      const omap = new Map();
      for (const o of Object.values(x.objects)) {
        const tid = map.get(o.type); if (!tid) continue;
        try { const n = Object.keys(v.objects).length; const no = upsertIn(v, tid, { name: o.name, props: o.props, aliases: o.aliases || [] }, "import"); omap.set(o.id, no.id); if (Object.keys(v.objects).length > n) objects++; } catch { /* skip */ }
      }
      for (const l of x.links) { const n = v.links.length; if (omap.has(l.from) && omap.has(l.to)) linkIn(v, omap.get(l.from), l.rel, omap.get(l.to), "import"); if (v.links.length > n) links++; }
      write(v); return { objects, links };
    },
    clear() { ls.removeItem(KEY); },
  };
  return api;
}

// ---------------- extraction from conversations ----------------
export const EXTRACT_SYSTEM = `You maintain the user's personal knowledge graph. From the conversation excerpt, extract durable facts about the user's world: people, organizations, projects, tasks, places, events and topics, and how they relate.
Rules:
- Only facts the USER stated or confirmed about their own life or work. Skip general knowledge, hypotheticals, the assistant's suggestions, and small talk.
- Never extract passwords, API keys, card or bank numbers, ID numbers (Aadhaar, PAN, passport), health conditions or anything the user marked as private.
- Use these types when they fit: Person, Organization, Project, Task, Place, Event, Topic. Use another short type name only if none fits.
- Names as the user wrote them. props: short values only (role, status, due date as YYYY-MM-DD, city…).
- Relations: short snake_case verbs, e.g. works_at, works_on, manages, assigned_to, part_of, located_in, attends, knows.
Reply with ONLY JSON: {"entities":[{"type":"Person","name":"…","props":{…}}],"relations":[{"from":"…","rel":"…","to":"…"}]}
If there is nothing worth keeping, reply {"entities":[],"relations":[]}.`;

/** Parse the model's JSON reply; tolerant of fences and <think> blocks. Returns null when unusable. */
export function parseExtraction(text) {
  const t = String(text).replace(/<think>[\s\S]*?(<\/think>|$)/g, "");
  const m = t.match(/\{[\s\S]*\}/); if (!m) return null;
  try { const j = JSON.parse(m[0]); return Array.isArray(j.entities) || Array.isArray(j.relations) ? { entities: j.entities || [], relations: j.relations || [] } : null; } catch { return null; }
}

/** Worth extracting from? Skips greetings, very short turns and pure maths/lookups. */
export const worthExtracting = text => { const w = words(text); return w.length >= 6 && /\b(i|my|me|we|our|mera|meri|hamara)\b|[A-Z][a-z]+ [A-Z]/i.test(String(text)); };

/** Build-request text for an app that works on a type from the knowledge graph (live, via sarvaikam.data). */
export function ontologyBrief(type, table) {
  const id = JSON.stringify(type.id);
  const fields = ["- name: text (required, unique per record)", ...type.fields.map(f => `- ${f.name}: ${f.type}`)].join("\n");
  const sample = table.rows.slice(0, 5).map(r => JSON.stringify(r)).join("\n");
  return `The app works on the user's ${type.plural} from their knowledge graph: ${table.rows.length} records, shared with their other apps and the assistant.
Fields:
${fields}
${sample ? `Sample records:\n${sample}\n` : ""}
Read and write them ONLY with this async API (not localStorage, not hard-coded rows):
- const rows = await sarvaikam.data.list(${id})   // [{id, name, ...fields}]
- const saved = await sarvaikam.data.save(${id}, { id, name, ...fields })   // creates, or updates when id is given; returns the record
- await sarvaikam.data.remove(${id}, row.id)
Load on start and refresh after every change. Show a loading state, and show e.message in the page if a call fails (for example if the user declines access). New fields you add are kept too.`;
}
