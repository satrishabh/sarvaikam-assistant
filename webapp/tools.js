// Sarvaikam browser tools. Pure ES module: storage is injected so it runs in Node tests too.

// `extra`: more tools ({impl, schemas}, e.g. the knowledge graph's). `onto`: to-dos also become Task objects there.
export function makeTools(store, fetchFn = globalThis.fetch?.bind(globalThis), { extra = null, onto = null } = {}) {
  const load = (k, d) => { try { return JSON.parse(store.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => store.setItem(k, JSON.stringify(v));

  const memories = () => load("sv.memory", []);
  const tasks = () => load("sv.tasks", []);
  const notes = () => load("sv.notes", {});

  const impl = {
    get_datetime: () => new Date().toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }),

    list_memories: () => { const m = memories(); return m.length ? m.map((x, i) => `${i + 1}. ${x}`).join("\n") : "Nothing remembered yet."; },
    remember: ({ fact }) => {
      const m = memories();
      if (!m.includes(fact)) { m.push(fact); save("sv.memory", m); }
      return `Saved to long-term memory (#${m.indexOf(fact) + 1}).`;
    },
    forget: ({ number }) => {
      const m = memories();
      if (!(number >= 1 && number <= m.length)) return "No memory with that number.";
      const [gone] = m.splice(number - 1, 1); save("sv.memory", m);
      return `Forgot: ${gone}`;
    },

    add_task: ({ text, due = "" }) => {
      const t = tasks(); const id = Math.max(0, ...t.map(x => x.id)) + 1;
      t.push({ id, text, due, done: false }); save("sv.tasks", t);
      try { onto?.upsert("task", { name: text, props: { status: "open", ...(due ? { due } : {}) } }, "chat:task"); } catch { /* the graph is optional */ }
      return `Task #${id} added.`;
    },
    list_tasks: ({ include_done = false } = {}) => {
      const t = tasks().filter(x => include_done || !x.done);
      return t.length ? t.map(x => `#${x.id} [${x.done ? "x" : " "}] ${x.text}${x.due ? ` (due ${x.due})` : ""}`).join("\n") : "No tasks.";
    },
    complete_task: ({ id }) => {
      const t = tasks(); const x = t.find(x => x.id === Number(id));
      if (!x) return `No task #${id}.`;
      x.done = true; save("sv.tasks", t);
      try { const o = onto?.find("task", x.text); if (o) onto.update(o.id, { props: { ...o.props, status: "done" } }); } catch { /* optional */ }
      return `Task #${id} marked done.`;
    },

    save_note: ({ title, content }) => { const n = notes(); n[title] = content; save("sv.notes", n); return `Note saved: ${title}`; },
    search_notes: ({ query = "" }) => {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = Object.entries(notes())
        .map(([t, c]) => [words.reduce((s, w) => s + (t + " " + c).toLowerCase().split(w).length - 1, 0), t, c])
        .filter(([s]) => s > 0 || !words.length).sort((a, b) => b[0] - a[0]).slice(0, 5);
      return hits.length ? hits.map(([, t, c]) => `# ${t}\n${c.slice(0, 300)}`).join("\n\n") : "No matching notes.";
    },
    read_note: ({ name }) => {
      const n = notes(); const key = Object.keys(n).find(k => k.toLowerCase() === String(name).toLowerCase());
      return key ? `# ${key}\n${n[key]}` : "Note not found. Use search_notes first.";
    },

    calculate: ({ expression }) => String(calc(expression)),

    web_search: async ({ query }) => {
      const url = "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=5&srsearch=" + encodeURIComponent(query);
      const d = await (await fetchFn(url)).json();
      const hits = d?.query?.search ?? [];
      return hits.length ? "(Wikipedia results)\n" + hits.map(h =>
        `- ${h.title}\n  https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, "_"))}\n  ${h.snippet.replace(/<[^>]+>/g, "")}`).join("\n") : "No results.";
    },
    read_wikipedia: async ({ title }) => {
      const url = "https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exintro=0&format=json&origin=*&redirects=1&titles=" + encodeURIComponent(title);
      const pages = (await (await fetchFn(url)).json())?.query?.pages ?? {};
      const p = Object.values(pages)[0];
      return p?.extract ? p.extract.slice(0, 6000) : "Page not found.";
    },
  };

  const S = { type: "string" }, I = { type: "integer" };
  const fn = (name, description, properties = {}, required = []) =>
    ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
  const schemas = [
    fn("get_datetime", "Current local date and time."),
    fn("list_memories", "List everything remembered about the user (use for 'what do you know/remember about me')."),
    fn("remember", "Save a lasting fact or preference about the user to long-term memory.", { fact: S }, ["fact"]),
    fn("forget", "Delete a long-term memory by its number.", { number: I }, ["number"]),
    fn("add_task", "Add a to-do / reminder. `due` is free text like 'Friday' or '2026-12-05'.", { text: S, due: S }, ["text"]),
    fn("list_tasks", "List to-dos.", { include_done: { type: "boolean" } }),
    fn("complete_task", "Mark a to-do done by id.", { id: I }, ["id"]),
    fn("save_note", "Create or overwrite a note.", { title: S, content: S }, ["title", "content"]),
    fn("search_notes", "Keyword search over saved notes.", { query: S }, ["query"]),
    fn("read_note", "Read a full note by title.", { name: S }, ["name"]),
    fn("calculate", "Evaluate arithmetic exactly, e.g. '1250*0.18' or 'sqrt(2)'.", { expression: S }, ["expression"]),
    fn("web_search", "Search Wikipedia for facts.", { query: S }, ["query"]),
    fn("read_wikipedia", "Read the text of a Wikipedia article by title.", { title: S }, ["title"]),
    ...(extra?.schemas || []),
  ];
  if (extra?.impl) Object.assign(impl, extra.impl);

  async function run(name, args) {
    if (!impl[name]) return `Error: unknown tool ${name}`;
    const schema = schemas.find(s => s.function.name === name).function.parameters;
    // Small models sometimes pass a bare value ("18*12450") instead of {"expression": "18*12450"}.
    if (args == null || typeof args !== "object") {
      if (typeof args === "string") { try { const j = JSON.parse(args); if (j && typeof j === "object") args = j; } catch {} }
      if (args == null || typeof args !== "object") {
        const key = schema.required[0] ?? Object.keys(schema.properties)[0];
        args = key ? { [key]: args } : {};
      }
    }
    const missing = schema.required.filter(k => args[k] === undefined || args[k] === "");
    if (missing.length) return `Error: missing argument(s) ${missing.join(", ")}. Expected: ${JSON.stringify(schema.properties)}`;
    try { return String(await impl[name](args)); }
    catch (e) { return `Error: ${e.message}`; }
  }

  return { schemas, run, memories, tasks, notes, listTasks: () => impl.list_tasks({}) };
}

// Tools that change state: a small model's confirmation can be written from the result itself.
export const ACTION_TOOLS = new Set(["remember", "forget", "add_task", "complete_task", "save_note", "knowledge_save", "knowledge_link"]);

export function confirmAction(name, args, result) {
  if (/^(Error|Skipped|No )/.test(result)) return result.replace(/^Skipped: the user did not ask to ([^.]+)\..*/, "I didn't $1 because you didn't ask me to.");
  switch (name) {
    case "remember": return `Got it, I'll remember: *${args.fact}*.`;
    case "add_task": return `Added to your tasks: **${args.text}**${args.due ? ` (due ${args.due})` : ""}.`;
    case "save_note": return `Saved your note **${args.title}**.`;
    case "knowledge_save": case "knowledge_link": return `🧠 ${result}`;
    default: return result;
  }
}

// ---- safe calculator: recursive-descent parser, no eval ----
export function calc(src) {
  src = String(src)
    .replace(/\b\d{1,3}(?:,\d{2})*,\d{3}\b/g, m => m.replace(/,/g, ""))  // 12,450 / 1,00,000 -> plain digits
    .replace(/[₹$€£]|\b(rs\.?|inr|rupees?|usd|dollars?)\b/gi, "")    // currency words
    .replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*/gi, "($1/100)*")         // 18% of 4500
    .replace(/(\d+(?:\.\d+)?)\s*%(?!\s*[\d(])/g, "($1/100)")        // 18%  (but 10 % 3 stays modulo)
    .replace(/(\d)\s*[x×]\s*(?=[\d(])/g, "$1*").trim();             // 3 x 4
  const toks = String(src).match(/\d+\.?\d*(?:e[+-]?\d+)?|\*\*|[A-Za-z_]+|[-+*/%^(),]/g) ?? [];
  if (toks.join("") !== String(src).replace(/\s+/g, "")) throw new Error("unsupported expression");
  let i = 0;
  const peek = () => toks[i], eat = t => { if (toks[i] !== t) throw new Error(`expected ${t}`); i++; };
  const F = { sqrt: Math.sqrt, log: Math.log, log10: Math.log10, exp: Math.exp, sin: Math.sin, cos: Math.cos,
    tan: Math.tan, floor: Math.floor, ceil: Math.ceil, abs: Math.abs, round: Math.round, min: Math.min, max: Math.max };
  const C = { pi: Math.PI, e: Math.E };
  function expr() { let v = term(); while (peek() === "+" || peek() === "-") v = toks[i++] === "+" ? v + term() : v - term(); return v; }
  function term() { let v = power(); while (["*", "/", "%"].includes(peek())) { const o = toks[i++], r = power(); v = o === "*" ? v * r : o === "/" ? v / r : v % r; } return v; }
  function power() { const b = unary(); if (peek() === "**" || peek() === "^") { i++; return b ** power(); } return b; }
  function unary() { if (peek() === "-") { i++; return -unary(); } if (peek() === "+") { i++; return unary(); } return atom(); }
  function atom() {
    const t = toks[i++];
    if (t === "(") { const v = expr(); eat(")"); return v; }
    if (/^\d/.test(t)) return parseFloat(t);
    if (Object.hasOwn(C, t)) return C[t];
    if (Object.hasOwn(F, t)) { eat("("); const a = [expr()]; while (peek() === ",") { i++; a.push(expr()); } eat(")"); return F[t](...a); }
    throw new Error("unsupported expression");
  }
  const v = expr();
  if (i !== toks.length) throw new Error("unsupported expression");
  return v;
}

// ---- Qwen-style tool-call parsing: <tool_call>{"name":..., "arguments":{...}}</tool_call> ----
export function parseToolCalls(text) {
  // Split on every opening tag: models sometimes omit a closing </tool_call>.
  const calls = [];
  const bare = stripThink(text);
  if (!text.includes("<tool_call>") && /^\{\s*"name"\s*:/.test(bare)) {  // tags forgotten: bare JSON call
    const obj = firstJsonObject(bare);
    if (obj?.name) return [{ name: obj.name, arguments: obj.arguments ?? obj.parameters ?? {} }];
  }
  for (const seg of text.split("<tool_call>").slice(1)) {
    const obj = firstJsonObject(seg.split("</tool_call>")[0]);
    if (obj?.name) calls.push({ name: obj.name, arguments: obj.arguments ?? obj.parameters ?? {} });
  }
  return calls;
}

const stripThink = t => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();

function firstJsonObject(s) {
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) { try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}

export function stripToolCalls(text) {
  if (/^\{\s*"name"\s*:/.test(stripThink(text))) return "";
  return text.replace(/<tool_call>[\s\S]*$/g, "").replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
}
