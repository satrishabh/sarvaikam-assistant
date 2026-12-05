// Lets apps built in Sarvaikam use AI: `await sarvaikam.ai("…")` inside the app.
// The app runs in a sandboxed frame and never sees an API key. It posts the prompt to the page
// that hosts it, which asks the user's own AI provider and posts back only the answer text.
// The host enforces consent, size limits, a rate limit and the guardrail hooks.

const OFF_MSG = "AI and saved-data features work when the app is opened in Sarvaikam (the editor or a share link), not in an exported file or a pop-out tab.";

/**
 * Injected into the app's <head>: `sarvaikam.ai(prompt, {system, json})` and `sarvaikam.data.{types, list, save, remove}`.
 * `on: false` (exported files, pop-out tabs) makes every call fail with a clear message.
 */
export const AI_SHIM = (on = true) => `<script>(()=>{let n=0;const w=new Map();
addEventListener("message",e=>{if(e.source!==parent)return;const r=e.data&&(e.data.svAi||e.data.svData);if(!r||!w.has(r.id))return;const[ok,no]=w.get(r.id);w.delete(r.id);r.error?no(new Error(r.error)):ok(e.data.svAi?String(r.text):r.result)});
const call=(kind,payload,ms)=>${on
    ? `new Promise((ok,no)=>{const id=++n;w.set(id,[ok,no]);parent.postMessage({sv:1,[kind]:{id,...payload}},"*");setTimeout(()=>{if(w.has(id)){w.delete(id);no(new Error(kind==="ai"?"The AI took too long to answer. Try again.":"Your data didn't answer in time. Try again."))}},ms)})`
    : `Promise.reject(new Error(${JSON.stringify(OFF_MSG)}))`};
const json=t=>{const m=String(t).match(/[\\[{][\\s\\S]*[\\]}]/);if(!m)throw new Error("The AI didn't return JSON. Try again.");return JSON.parse(m[0])};
const ai=async(p,o={})=>{o=o||{};const t=await call("ai",{prompt:String(p),system:o.system?String(o.system):"",json:!!o.json},180000);return o.json?json(t):t};
const data=Object.freeze({types:()=>call("data",{op:"types"},120000),list:t=>call("data",{op:"list",type:String(t)},120000),save:(t,row)=>call("data",{op:"save",type:String(t),row:JSON.parse(JSON.stringify(row||{}))},120000),remove:(t,id)=>call("data",{op:"remove",type:String(t),rid:String(id)},120000)});
Object.defineProperty(window,"sarvaikam",{value:Object.freeze({ai,data}),configurable:false});})()<\/script>`;

export const AI_LIMITS = { prompt: 20000, system: 4000, perMinute: 12, concurrent: 2, maxTokens: 2000 };

const APP_SYSTEM = "You are the AI feature inside a small web app. Do what the app's request says. Reply with plain text (no Markdown code fences, no preamble) unless the request asks for a format.";

/**
 * The host side. `engine()` returns the current AI engine (or null), `allow()` resolves true
 * when the user lets this app use AI (asked once), `check(text)` runs the guardrails and returns
 * a block message or null. `handle(req)` resolves {text} or {error}.
 */
export function makeAiBridge({ engine, allow = async () => true, check = async () => null, onUse = () => {}, now = () => Date.now(), limits = AI_LIMITS } = {}) {
  const times = []; let running = 0, consent = null;
  async function handle(req) {
    const prompt = typeof req?.prompt === "string" ? req.prompt.trim() : "", system = typeof req?.system === "string" ? req.system : "";
    if (!prompt) return { error: "The app sent an empty AI request." };
    if (prompt.length > limits.prompt) return { error: `The AI request is too long (over ${limits.prompt.toLocaleString("en-IN")} characters).` };
    if (system.length > limits.system) return { error: "The app's AI instructions are too long." };
    const t = now(); while (times.length && t - times[0] > 60000) times.shift();
    if (times.length >= limits.perMinute) return { error: "Too many AI requests in a minute. Wait a little and try again." };
    if (running >= limits.concurrent) return { error: "The AI is still answering an earlier request. Try again in a moment." };
    const eng = engine();
    if (!eng || !eng.candidates?.("chat")?.length) return { error: "This app uses AI, which needs an API key. Open Sarvaikam and add one with 🔑 API keys (Hugging Face has free credits)." };
    if (consent === null) consent = !!(await allow());
    if (!consent) return { error: "You chose not to let this app use AI." };
    const blocked = await check(prompt);
    if (blocked) return { error: blocked };
    times.push(t); running++;
    try {
      onUse({ prompt });
      const stream = await eng.chat.completions.create({ task: "chat", max_tokens: limits.maxTokens, temperature: 0.7, messages: [
        { role: "system", content: APP_SYSTEM + (system ? `\n\nThe app's instructions:\n${system}` : "") + (req.json ? "\n\nReply with ONLY valid JSON: no prose, no code fences." : "") },
        { role: "user", content: prompt },
      ] });
      let text = ""; for await (const c of stream) text += c.choices[0]?.delta?.content ?? "";
      text = text.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
      if (!req.json) text = text.replace(/^```[^\n]*\n([\s\S]*?)\n?```$/, "$1");
      return { text };
    } catch (e) {
      return { error: e?.noKeys ? "This app uses AI, which needs an API key. Add one with 🔑 API keys." : `The AI couldn't answer: ${String(e?.message || e).split("\n")[0].slice(0, 200)}` };
    } finally { running--; }
  }
  return { handle, reset() { consent = null; } };
}

/** Wire bridges to a frame: answers only messages from that frame's window. `bridges`: {ai, data}, or one AI bridge. */
export function connectFrame(getFrameWindow, bridges) {
  const b = bridges.handle ? { ai: bridges } : bridges;
  const on = async e => {
    if (!e.data?.sv || !e.source || e.source !== getFrameWindow()) return;
    const kind = e.data.ai ? "ai" : e.data.data ? "data" : null; if (!kind) return;
    const req = e.data[kind];
    const res = b[kind] ? await b[kind].handle(req) : { error: kind === "data" ? "Shared apps can't use anyone's saved knowledge. Remix it in the editor to use your own." : "AI isn't available here." };
    e.source.postMessage({ [kind === "ai" ? "svAi" : "svData"]: { id: req.id, ...res } }, "*");   // sandboxed frames have an opaque origin
  };
  addEventListener("message", on);
  return () => removeEventListener("message", on);
}

/**
 * `sarvaikam.data`: apps read and write the user's knowledge graph (one shared data model).
 * `allow(type, appName)` resolves true once the user lets this app use that type (asked once per app and type).
 */
export function makeDataBridge({ onto, app = () => "app", allow = async () => true, onUse = () => {} }) {
  const granted = new Map();
  const typeFor = name => onto.type(String(name)) || onto.typeNamed(String(name));
  const asRow = o => { const t = onto.type(o.type); return { id: o.id, name: o.name, ...Object.fromEntries(t.fields.map(f => [f.name, o.props[f.name] ?? ""])), ...o.props }; };
  async function handle(req) {
    try {
      if (req?.op === "types") return { result: onto.types().map(t => ({ id: t.id, name: t.name, plural: t.plural, fields: t.fields.map(f => ({ ...f })) })) };
      const t = typeFor(req?.type);
      if (!t) return { error: `There's no "${String(req?.type).slice(0, 40)}" type in your knowledge graph yet.` };
      const key = `${app()}|${t.id}`;
      if (!granted.has(key)) granted.set(key, !!(await allow(t, app())));
      if (!granted.get(key)) return { error: `You chose not to let this app use your ${t.plural}.` };
      onUse({ op: req.op, type: t });
      if (req.op === "list") return { result: onto.objects(t.id).slice(0, 5000).map(asRow) };
      if (req.op === "save") {
        const row = req.row && typeof req.row === "object" ? req.row : null;
        if (!row) return { error: "save() needs an object." };
        if (JSON.stringify(row).length > 20000) return { error: "That record is too big (over 20,000 characters)." };
        const { id, name, ...props } = row;
        const existing = id && onto.get(String(id));
        if (existing && existing.type !== t.id) return { error: "That id belongs to a different type." };
        const nm = String(name ?? existing?.name ?? "").trim();
        if (!nm) return { error: "Every record needs a name." };
        const o = existing ? (onto.update(existing.id, { name: nm, props: { ...existing.props, ...props } }), onto.get(existing.id)) : onto.upsert(t.id, { name: nm, props }, `app:${app()}`);
        return { result: asRow(o) };
      }
      if (req.op === "remove") {
        const o = onto.get(String(req.rid)); if (!o || o.type !== t.id) return { error: "No such record." };
        onto.remove(o.id); return { result: true };
      }
      return { error: "Unknown data operation." };
    } catch (e) { return { error: String(e?.message || e).slice(0, 200) }; }
  }
  return { handle };
}