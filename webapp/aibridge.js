// Lets apps built in Sarvaikam use AI: `await sarvaikam.ai("…")` inside the app.
// The app runs in a sandboxed frame and never sees an API key. It posts the prompt to the page
// that hosts it, which asks the user's own AI provider and posts back only the answer text.
// The host enforces consent, size limits, a rate limit and the guardrail hooks.

const OFF_MSG = "AI features work when the app is opened in Sarvaikam (the editor or a share link), not in an exported file.";

/** Injected into the app's <head>. `on: false` (exported files, pop-out tabs) makes calls fail with a clear message. */
export const AI_SHIM = (on = true) => `<script>(()=>{let n=0;const w=new Map();
addEventListener("message",e=>{if(e.source!==parent)return;const r=e.data&&e.data.svAi;if(!r||!w.has(r.id))return;const[ok,no]=w.get(r.id);w.delete(r.id);r.error?no(new Error(r.error)):ok(String(r.text))});
const ask=(prompt,o)=>${on
    ? `new Promise((ok,no)=>{const id=++n;w.set(id,[ok,no]);parent.postMessage({sv:1,ai:{id,prompt:String(prompt),system:o.system?String(o.system):"",json:!!o.json}},"*");setTimeout(()=>{if(w.has(id)){w.delete(id);no(new Error("The AI took too long to answer. Try again."))}},180000)})`
    : `Promise.reject(new Error(${JSON.stringify(OFF_MSG)}))`};
const json=t=>{const m=String(t).match(/[\\[{][\\s\\S]*[\\]}]/);if(!m)throw new Error("The AI didn't return JSON. Try again.");return JSON.parse(m[0])};
Object.defineProperty(window,"sarvaikam",{value:Object.freeze({ai:async(p,o={})=>{const t=await ask(p,o||{});return o&&o.json?json(t):t}}),configurable:false});})()<\/script>`;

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

/** Wire a bridge to a frame: answers only messages from that frame's window. */
export function connectFrame(getFrameWindow, bridge) {
  const on = async e => {
    const req = e.data?.sv && e.data.ai;
    if (!req || !e.source || e.source !== getFrameWindow()) return;
    const res = await bridge.handle(req);
    e.source.postMessage({ svAi: { id: req.id, ...res } }, "*");   // sandboxed frames have an opaque origin
  };
  addEventListener("message", on);
  return () => removeEventListener("message", on);
}
