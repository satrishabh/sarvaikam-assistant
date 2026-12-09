import { pickClaude } from "./modelstrategy.js";
// Bring-your-own-key AI providers, called straight from the browser (every endpoint below
// allows CORS). Each engine exposes the WebLLM-style interface the app already uses:
//   engine.chat.completions.create({ messages, max_tokens, stop, task }) -> async iterator of
//   { choices: [{ delta: { content } }] } chunks.
// The "auto" router picks the best configured provider for the task and falls over to the
// next one when a key is rejected, out of credit or rate-limited.

export const HF_TOKEN_PAGE = "https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained";

// `prefer` patterns pick a model from the provider's live /models list when the user hasn't
// chosen one; `def` is used until that list is fetched.
export const PROVIDERS = [
  { id: "sarvaikam", label: "Sarvaikam AI (via AIO)", kind: "aio", keyless: true, base: "https://app.sarvaikam.com",
    steps: "No key needed: sign in (👤) with your AIO account. Claude with a usage limit per 5 hours and per week, like Claude's own plans; the model is picked per request.",
    def: { chat: "auto", code: "auto", fast: "auto" } },
  { id: "anthropic", label: "Anthropic (Claude)", kind: "anthropic", hint: "sk-ant-…",
    keyUrl: "https://platform.claude.com/settings/keys", steps: "Sign in → API keys → Create key. Paid, best for code.",
    def: { chat: "claude-opus-5-5", code: "claude-opus-5-5", fast: "claude-opus-5-5" },
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"] },
  { id: "openai", label: "OpenAI", kind: "openai", base: "https://api.openai.com/v1", hint: "sk-proj-…", strict: true,
    keyUrl: "https://platform.openai.com/api-keys", steps: "Sign in → Create new secret key. Paid.",
    def: { chat: "gpt-5-mini", code: "gpt-5-mini", fast: "gpt-5-mini" },
    prefer: { chat: [/^gpt-5(\.\d+)?$/, /^gpt-5/, /^gpt-4\.1$/], code: [/^gpt-5(\.\d+)?$/, /^gpt-5/], fast: [/^gpt-5(\.\d+)?-mini$/, /mini/] },
    skip: /codex|audio|realtime|tts|transcribe|image|embedding|search|moderation|dall|whisper|babbage|davinci|instruct|-pro/ },
  { id: "gemini", label: "Google Gemini", kind: "openai", base: "https://generativelanguage.googleapis.com/v1beta/openai", hint: "AIza…",
    keyUrl: "https://aistudio.google.com/apikey", steps: "Sign in → Create API key. Has a free tier.",
    def: { chat: "gemini-2.5-flash", code: "gemini-2.5-pro", fast: "gemini-2.5-flash" },
    prefer: { chat: [/^gemini-\d(\.\d)?-flash$/], code: [/^gemini-\d(\.\d)?-pro$/, /^gemini-\d(\.\d)?-flash$/], fast: [/^gemini-\d(\.\d)?-flash-lite$/, /^gemini-\d(\.\d)?-flash$/] },
    skip: /image|tts|audio|live|embedding|preview-\d|exp|thinking|aqa|gemma|veo|imagen|lyria/ },
  { id: "azure", label: "Azure OpenAI / AI Foundry", kind: "openai", hint: "32-char key", strict: true,
    keyUrl: "https://ai.azure.com/", steps: "Foundry portal → your resource → Keys and Endpoint. Model = your deployment name.",
    fields: [{ k: "endpoint", label: "Endpoint", ph: "https://NAME.openai.azure.com" }],
    def: { chat: "", code: "", fast: "" } },
  { id: "bedrock", label: "AWS Bedrock", kind: "bedrock", hint: "ABSK…",
    keyUrl: "https://console.aws.amazon.com/bedrock/home#/api-keys", steps: "AWS console → Bedrock → API keys → Generate. Enable model access first.",
    fields: [{ k: "region", label: "Region", ph: "us-east-1" }],
    def: { chat: "us.amazon.nova-pro-v1:0", code: "openai.gpt-oss-120b-1:0", fast: "us.amazon.nova-lite-v1:0" },
    models: ["us.amazon.nova-pro-v1:0", "us.amazon.nova-lite-v1:0", "openai.gpt-oss-120b-1:0", "openai.gpt-oss-20b-1:0", "us.meta.llama4-maverick-17b-instruct-v1:0", "deepseek.v3-v1:0"] },
  { id: "openrouter", label: "OpenRouter (300+ models)", kind: "openai", base: "https://openrouter.ai/api/v1", hint: "sk-or-…",
    keyUrl: "https://openrouter.ai/settings/keys", steps: "Sign in → Create key. Some models are free.",
    def: { chat: "openrouter/auto", code: "openrouter/auto", fast: "openrouter/auto" } },
  { id: "groq", label: "Groq (fastest)", kind: "openai", base: "https://api.groq.com/openai/v1", hint: "gsk_…",
    keyUrl: "https://console.groq.com/keys", steps: "Sign in → Create API key. Free tier, very fast.",
    def: { chat: "openai/gpt-oss-120b", code: "openai/gpt-oss-120b", fast: "openai/gpt-oss-20b", vision: "meta-llama/llama-4-scout-17b-16e-instruct" },
    prefer: { chat: [/gpt-oss-120b/, /llama-3\.3-70b/], code: [/gpt-oss-120b/, /qwen.*coder/i], fast: [/gpt-oss-20b/, /llama-3\.1-8b/], vision: [/llama-4-maverick/, /llama-4-scout/] },
    skip: /whisper|tts|guard|playai|orpheus|compound/ },
  { id: "mistral", label: "Mistral (Codestral)", kind: "openai", base: "https://api.mistral.ai/v1", hint: "32-char key",
    keyUrl: "https://console.mistral.ai/api-keys", steps: "Sign in → API keys → Create new key. Free experiment tier.",
    def: { chat: "mistral-large-latest", code: "codestral-latest", fast: "codestral-latest", vision: "mistral-medium-latest" } },
  { id: "deepseek", label: "DeepSeek", kind: "openai", base: "https://api.deepseek.com", hint: "sk-…",
    keyUrl: "https://platform.deepseek.com/api_keys", steps: "Sign in → API keys → Create. Very cheap.",
    def: { chat: "deepseek-chat", code: "deepseek-chat", fast: "deepseek-chat" }, vision: false },
  { id: "together", label: "Together AI", kind: "openai", base: "https://api.together.xyz/v1", hint: "tgp_…",
    keyUrl: "https://api.together.ai/settings/api-keys", steps: "Sign in → API keys.",
    def: { chat: "meta-llama/Llama-3.3-70B-Instruct-Turbo", code: "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8", fast: "meta-llama/Llama-3.3-70B-Instruct-Turbo", vision: "meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8" },
    prefer: { code: [/Qwen3-Coder-480B/, /Coder/], vision: [/Llama-4-Maverick/, /-VL-/i] } },
  { id: "huggingface", label: "Hugging Face", kind: "openai", base: "https://router.huggingface.co/v1", hint: "hf_…",
    keyUrl: HF_TOKEN_PAGE, steps: "Sign in → keep “Make calls to Inference Providers” ticked → Create token. Free monthly credits.",
    def: { chat: "Qwen/Qwen3.8-27B", code: "Qwen/Qwen3-Coder-480B-A35B-Instruct", fast: "Qwen/Qwen3-Coder-30B-A3B-Instruct", vision: "Qwen/Qwen3-VL-235B-A22B-Instruct" },
    prefer: { vision: [/Qwen3(\.\d+)?-VL-.*Instruct/i, /-VL-/i] },
    models: ["Qwen/Qwen3.8-27B", "Qwen/Qwen3-Coder-480B-A35B-Instruct", "Qwen/Qwen3-Coder-Next", "Qwen/Qwen3-Coder-30B-A3B-Instruct", "moonshotai/Kimi-K2.7-Code", "zai-org/GLM-5.3-Flash", "openai/gpt-oss-120b", "deepseek-ai/DeepSeek-V3.2"] },
  { id: "custom", label: "Custom (OpenAI-compatible)", kind: "openai", hint: "optional",
    keyUrl: "", steps: "Any OpenAI-compatible server: Ollama (OLLAMA_ORIGINS=*), LM Studio, vLLM, LiteLLM…",
    fields: [{ k: "base", label: "Base URL", ph: "http://localhost:11434/v1" }], keyOptional: true,
    def: { chat: "", code: "", fast: "" } },
];
export const byId = id => PROVIDERS.find(p => p.id === id);

// Auto's default order per task, used until the user reorders providers themselves.
export const DEFAULT_RANK = {
  chat: ["anthropic", "sarvaikam", "openai", "gemini", "azure", "bedrock", "openrouter", "deepseek", "mistral", "groq", "together", "huggingface", "custom"],
  code: ["anthropic", "sarvaikam", "openai", "gemini", "mistral", "deepseek", "azure", "bedrock", "openrouter", "together", "huggingface", "groq", "custom"],
  vision: ["anthropic", "sarvaikam", "openai", "gemini", "openrouter", "azure", "bedrock", "mistral", "groq", "together", "huggingface", "custom"],   // reads screenshots and sketches
  fast: ["anthropic", "sarvaikam", "groq", "mistral", "gemini", "openai", "deepseek", "together", "huggingface", "openrouter", "azure", "bedrock", "custom"],
};

/** Guess which provider a pasted key belongs to. */
export function detectProvider(key) {
  const k = (key || "").trim();
  if (/^sk-ant-/.test(k)) return "anthropic";
  if (/^hf_/.test(k)) return "huggingface";
  if (/^gsk_/.test(k)) return "groq";
  if (/^sk-or-/.test(k)) return "openrouter";
  if (/^AIza[\w-]{30,}$/.test(k)) return "gemini";
  if (/^ABSK/.test(k)) return "bedrock";
  if (/^tgp_/.test(k)) return "together";
  if (/^sk-(proj|svcacct|admin)-/.test(k)) return "openai";
  if (/^sk-[a-f0-9]{32}$/.test(k)) return "deepseek";
  if (/^sk-/.test(k)) return "openai";
  if (/^[a-f0-9]{32}$/i.test(k) || /^[A-Za-z0-9]{84}$/.test(k)) return "azure";
  if (/^[A-Za-z0-9]{32}$/.test(k)) return "mistral";
  return null;
}

// ---------------- platform sign-in (keyless providers) ----------------
// The page connects this to its sign-in (authui.js), so this module needn't know about Keycloak.
const platform = { token: async () => null, signedIn: () => false, onAllowance: () => {} };
export function connectPlatform(hooks) { Object.assign(platform, hooks); }

// ---------------- key store (localStorage, this browser only) ----------------
export function makeKeyStore(ls = globalThis.localStorage) {
  const read = () => { try { return JSON.parse(ls.getItem("sv.keys") || "{}"); } catch { return {}; } };
  const write = v => ls.setItem("sv.keys", JSON.stringify(v));
  const legacy = ls.getItem("sv.hf-token");             // from the first Hugging Face version
  if (legacy) { const v = read(); v.huggingface ??= { key: legacy }; write(v); ls.removeItem("sv.hf-token"); }
  return {
    all: read,
    get: id => read()[id] || null,
    set(id, patch) { const v = read(); v[id] = { ...(v[id] || {}), ...patch }; write(v); clearCooldown(id, ls); },
    remove(id) { const v = read(); delete v[id]; write(v); },
    ready(id) { const p = byId(id); if (p?.keyless) return !!platform.signedIn();
      const c = read()[id]; if (!c || !p) return false;
      if (!c.key && !p.keyOptional) return false;
      return (p.fields || []).every(f => c[f.k]) && (p.id !== "azure" || !!c.models?.chat); },
    configured() { return PROVIDERS.map(p => p.id).filter(id => this.ready(id)); },
    order(task) { const u = (() => { try { return JSON.parse(ls.getItem("sv.priority") || "null"); } catch { return null; } })();
      const base = u || DEFAULT_RANK[task] || DEFAULT_RANK.chat;
      return [...base, ...PROVIDERS.map(p => p.id).filter(id => !base.includes(id))]; },
    setOrder(list) { ls.setItem("sv.priority", JSON.stringify(list)); },
    resetOrder() { ls.removeItem("sv.priority"); },
    customOrder: () => !!ls.getItem("sv.priority"),
  };
}

// ---------------- cooldowns: skip a provider for a while after it fails ----------------
const COOL = { auth: 24 * 3600e3, credit: 6 * 3600e3, rate: 60e3, down: 30e3 };
function readCool(ls) { try { return JSON.parse(ls.getItem("sv.cooldown") || "{}"); } catch { return {}; } }
export function coolingDown(id, ls = globalThis.localStorage, now = Date.now()) { const c = readCool(ls)[id]; return c && c.until > now ? c : null; }
function setCooldown(id, why, ls, ms) { const v = readCool(ls); v[id] = { why, until: Date.now() + (ms ?? COOL[why]) }; ls.setItem("sv.cooldown", JSON.stringify(v)); }
export function clearCooldown(id, ls = globalThis.localStorage) { const v = readCool(ls); delete v[id]; ls.setItem("sv.cooldown", JSON.stringify(v)); }

export class ProviderError extends Error {
  constructor(provider, status, detail = "") {
    const name = byId(provider)?.label ?? provider;
    const why = status === 401 || status === 403 ? "auth" : status === 402 ? "credit" : status === 429 ? "rate" : status === 0 || status >= 500 ? "down" : "bad";
    const text = {
      auth: `${name} rejected the key. Check it in 🔑 API keys.`,
      credit: `${name}: no credit left on this key. Add credit, or add another provider's key.`,
      rate: `${name} is rate-limiting requests. Try again in a minute.`,
      down: status === 0 ? `Couldn't reach ${name} (network or browser blocked the request).` : `${name} is having trouble (${status}).`,
      bad: `${name} error ${status}: ${String(detail).slice(0, 220)}`,
    }[why];
    super(text); this.provider = provider; this.status = status; this.why = why;
  }
}
function errDetail(body) { try { const j = JSON.parse(body); return j?.error?.message ?? j?.message ?? j?.error ?? body; } catch { return body; } }

/** Parse an OpenAI-style SSE byte stream into chunk objects. */
export async function* sseChunks(body) {
  const reader = body.getReader(), dec = new TextDecoder(); let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try { yield JSON.parse(data); } catch { /* keep-alive or partial */ }
    }
  }
}

/** Merge consecutive same-role turns and split out the system prompt (Anthropic/Bedrock need strict alternation). */
export function splitSystem(messages) {
  const system = messages.filter(m => m.role === "system").map(m => textOf(m.content)).join("\n\n");
  const out = [];
  const parts = c => Array.isArray(c) ? c : [{ type: "text", text: String(c) }];
  for (const m of messages) {
    if (m.role === "system" || !(Array.isArray(m.content) ? m.content.length : String(m.content ?? "").trim())) continue;
    const role = m.role === "assistant" ? "assistant" : "user", prev = out.at(-1);
    if (prev?.role === role) prev.content = typeof prev.content === "string" && !Array.isArray(m.content) ? prev.content + "\n\n" + m.content : [...parts(prev.content), ...parts(m.content)];
    else out.push({ role, content: Array.isArray(m.content) ? m.content : String(m.content) });
  }
  if (out[0]?.role === "assistant") out.unshift({ role: "user", content: "(continuing)" });
  return { system, messages: out };
}

const chunk = content => ({ choices: [{ delta: { content } }] });

// Messages may carry OpenAI-style parts: [{type:"text",text}, {type:"image_url",image_url:{url}}].
export const textOf = c => Array.isArray(c) ? c.filter(p => p.type === "text").map(p => p.text).join("\n") : String(c ?? "");
const dataUrl = u => String(u).match(/^data:(image\/[\w.+-]+);base64,(.*)$/s);
/** OpenAI image parts -> Anthropic content blocks. */
export function toAnthropicContent(c) {
  if (!Array.isArray(c)) return c;
  return c.map(p => {
    if (p.type !== "image_url") return { type: "text", text: p.text ?? "" };
    const m = dataUrl(p.image_url.url);
    return m ? { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } } : { type: "image", source: { type: "url", url: p.image_url.url } };
  });
}
/** OpenAI image parts -> Bedrock Converse content blocks. */
export function toBedrockContent(c) {
  if (!Array.isArray(c)) return [{ text: c }];
  return c.map(p => {
    if (p.type !== "image_url") return { text: p.text ?? "" };
    const m = dataUrl(p.image_url.url);
    if (!m) throw new ProviderError("bedrock", 400, "images must be uploaded, not linked");
    return { image: { format: m[1].split("/")[1].replace("jpg", "jpeg"), source: { bytes: m[2] } } };
  });
}

// ---------------- adapters ----------------
function openaiTarget(p, cfg) {
  if (p.id === "azure") return { url: `${cfg.endpoint.replace(/\/+$/, "").replace(/\/openai(\/v1)?$/, "")}/openai/v1/chat/completions`, headers: { "api-key": cfg.key } };
  const base = (p.id === "custom" ? cfg.base : p.base).replace(/\/+$/, "");
  const headers = cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {};
  if (p.id === "openrouter") Object.assign(headers, { "X-Title": "Sarvaikam" });
  return { url: `${base}/chat/completions`, headers, base };
}

async function* openaiStream(p, cfg, model, req, fetchFn) {
  const { url, headers } = openaiTarget(p, cfg);
  const body = { model, messages: req.messages, stream: true };
  if (p.strict) body.max_completion_tokens = req.max_tokens;          // OpenAI reasoning models
  else Object.assign(body, { max_tokens: req.max_tokens, temperature: req.temperature, stop: req.stop?.slice(0, 4) });
  let r = await fetchFn(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: req.signal });
  if (r.status === 400 && !p.strict) {                                  // some models reject temperature/stop
    const text = await r.text().catch(() => "");
    if (/unsupported|not supported|stop|temperature/i.test(text)) {
      delete body.temperature; delete body.stop;
      r = await fetchFn(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: req.signal });
    } else throw new ProviderError(p.id, 400, errDetail(text));
  }
  if (!r.ok) throw new ProviderError(p.id, r.status, errDetail(await r.text().catch(() => "")));
  for await (const c of sseChunks(r.body)) {
    if (c.error) throw new ProviderError(p.id, c.error.code === 429 ? 429 : 500, c.error.message ?? "");
    const d = c.choices?.[0]?.delta?.content;
    if (d) yield chunk(d);
  }
}

async function* anthropicStream(p, cfg, model, req, fetchFn) {
  const { Anthropic } = await import("./vendor/anthropic.js");
  const client = new Anthropic({ apiKey: cfg.key, dangerouslyAllowBrowser: true, maxRetries: 0, ...(fetchFn !== globalThis.fetch ? { fetch: fetchFn } : {}) });
  const { system, messages } = splitSystem(req.messages);
  const params = {
    model, system, messages: messages.map(m => ({ ...m, content: toAnthropicContent(m.content) })),
    max_tokens: Math.max(req.max_tokens ?? 0, 16000),                    // room for adaptive thinking
    output_config: { effort: req.effort || (req.task === "fast" ? "low" : "medium") },   // set explicitly: defaults differ by model
  };
  const stops = (req.stop || []).filter(s => s.trim());
  if (stops.length) params.stop_sequences = stops;
  if (/^claude-(opus-5|sonnet-5-5|fable-5)/.test(model)) {                // re-run a declined turn on a fallback model
    params.betas = ["server-side-fallback-2026-07-01"]; params.fallbacks = "default";
  }
  let stream;
  try {
    stream = client.beta.messages.stream(params, { signal: req.signal });
    for await (const ev of stream) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield chunk(ev.delta.text);
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") yield chunk("\n\n_Claude declined to answer this request._");
  } catch (e) {
    if (e instanceof Anthropic.APIError) throw new ProviderError(p.id, e.status ?? 0, e.error?.error?.message ?? e.message);
    throw e;
  }
}

async function* bedrockStream(p, cfg, model, req, fetchFn) {
  const { system, messages } = splitSystem(req.messages);
  const url = `https://bedrock-runtime.${cfg.region}.amazonaws.com/model/${encodeURIComponent(model)}/converse`;
  const stops = (req.stop || []).filter(s => s.trim()).slice(0, 4);
  const r = await fetchFn(url, {
    method: "POST", signal: req.signal,
    headers: { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(system ? { system: [{ text: system }] } : {}),
      messages: messages.map(m => ({ role: m.role, content: toBedrockContent(m.content) })),
      inferenceConfig: { maxTokens: Math.min(req.max_tokens ?? 4096, 8192), ...(stops.length ? { stopSequences: stops } : {}) },
    }),
  });
  if (!r.ok) throw new ProviderError(p.id, r.status, errDetail(await r.text().catch(() => "")));
  const j = await r.json();
  const text = (j.output?.message?.content || []).map(c => c.text ?? "").join("");
  if (text) yield chunk(text);
}

// Sarvaikam AI: Claude through the AIO gateway with the user's AIO sign-in. The platform's key
// stays on the server, which also picks the model (same strategy as modelstrategy.js) and caps use like Claude's plans:
// a rolling 5-hour window and a weekly limit. The server says when usage frees up (resetsAt).
const untilUtcMidnight = (now = Date.now()) => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now; };
export function aioError(id, status, msg = "", resetsAt = null) {
  const e = new ProviderError(id, status === 404 ? 503 : status, msg);
  const say = t => { e.message = `Sarvaikam AI: ${t}`; };
  if (status === 401) { say("your sign-in has expired. Sign in again (👤)."); e.coolMs = 60e3; }
  else if (status === 403) { say(msg || "your AIO account can't use it."); e.coolMs = 6 * 3600e3; }
  else if (status === 404) { say("it isn't turned on for AIO yet."); e.why = "down"; e.coolMs = 3600e3; }
  else if (status === 429 && /allowance/i.test(msg)) { say(msg); e.why = "credit";
    const at = Date.parse(resetsAt ?? ""); e.coolMs = Number.isFinite(at) && at > Date.now() ? at - Date.now() : untilUtcMidnight(); }
  else if (msg) say(msg);
  return e;
}

/** The allowance that applies now: {enabled, used, limit, remaining, resetsAt, period: "5h" | "week"}. */
export async function aioUsage(fetchFn = globalThis.fetch?.bind(globalThis), id = "sarvaikam") {
  const token = await platform.token();
  if (!token) throw aioError(id, 401);
  const r = await fetchFn(`${byId(id).base}/api/ai/usage`, { headers: { Authorization: `Bearer ${token}` } }).catch(e => { throw new ProviderError(id, 0, e.message); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw aioError(id, r.status, j.message, j.resetsAt);
  platform.onAllowance(j);
  return j;
}

async function* aioStream(p, cfg, model, req, fetchFn) {
  const token = await platform.token();
  if (!token) throw aioError(p.id, 401);
  const { system, messages } = splitSystem(req.messages);
  let r;
  try {
    r = await fetchFn(`${p.base}/api/ai/messages`, {
      method: "POST", signal: req.signal, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ task: req.task, system: system || null, messages: messages.map(m => ({ role: m.role, content: toAnthropicContent(m.content) })), maxTokens: req.max_tokens }),
    });
  } catch (e) { if (req.signal?.aborted) throw e; throw new ProviderError(p.id, 0, e.message); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw aioError(p.id, r.status, j.message, j.resetsAt);
  if (j.allowance) platform.onAllowance(j.allowance);
  let text = String(j.text ?? "");
  for (const s of (req.stop || []).filter(s => s.trim())) { const at = text.indexOf(s); if (at >= 0) text = text.slice(0, at); }   // the gateway doesn't take stop sequences
  const tier = j.tier ? j.tier[0].toUpperCase() + j.tier.slice(1) : "";
  yield { ...chunk(text), route: { ...(j.model ? { model: j.model } : {}), ...(j.why ? { why: tier ? `${tier}: ${j.why}` : j.why } : {}) } };
}

const ADAPTERS = { openai: openaiStream, anthropic: anthropicStream, bedrock: bedrockStream, aio: aioStream };

/** Which model a provider uses for a task: the user's pick, else the best match in its live list, else the default. */
/**
 * The model (and Claude effort) for one request. Claude without a pinned model follows the context
 * strategy (modelstrategy.js): Haiku / Sonnet / Opus by what the request needs. Returns {model, effort?, why?}.
 */
export function chooseModel(id, cfg, task, req = {}) {
  if (byId(id)?.kind === "anthropic" && !cfg?.models?.[task]) {
    const c = pickClaude({ ...req, task });
    const listed = cfg?.listed || [];
    if (!listed.length || listed.includes(c.model)) return { model: c.model, effort: c.effort, why: `${c.label}: ${c.why}` };
  }
  return { model: modelFor(id, cfg, task) };
}

export function modelFor(id, cfg, task = "chat") {
  const p = byId(id);
  if (cfg?.models?.[task]) return cfg.models[task];
  if (p.id === "azure") return cfg?.models?.chat || "";
  if (task === "vision" && !p.def.vision && !p.prefer?.vision) return modelFor(id, cfg, "chat");   // its chat models see images
  const listed = cfg?.listed || [];
  for (const re of p.prefer?.[task] || []) { const hit = listed.find(m => re.test(m) && !(p.skip?.test(m))); if (hit) return hit; }
  return p.def[task] || p.def.chat || cfg?.models?.chat || "";
}

/** Fetch a provider's model list (free: no tokens used). Returns ids, or throws ProviderError. */
export async function listModels(id, cfg, fetchFn = globalThis.fetch?.bind(globalThis)) {
  const p = byId(id);
  if (p.kind === "aio") return [];
  if (p.kind === "bedrock" || p.id === "azure") return p.models || [];
  if (p.kind === "anthropic") {
    const r = await fetchFn("https://api.anthropic.com/v1/models?limit=100", { headers: {
      "x-api-key": cfg.key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" } });
    if (!r.ok) throw new ProviderError(id, r.status, errDetail(await r.text().catch(() => "")));
    return (await r.json()).data.map(m => m.id);
  }
  const { base, headers } = openaiTarget(p, cfg);
  const r = await fetchFn(`${base}/models`, { headers });
  if (!r.ok) throw new ProviderError(id, r.status, errDetail(await r.text().catch(() => "")));
  const j = await r.json();
  return (j.data || j.models || []).map(m => String(m.id ?? m.name).replace(/^models\//, "")).filter(m => !(p.skip?.test(m)));
}

/** One provider as an engine. */
export function createProviderEngine(id, cfg, { fetchFn = globalThis.fetch?.bind(globalThis), task = "chat" } = {}) {
  const p = byId(id);
  return {
    kind: "cloud", provider: id,
    chat: { completions: { create: async req => {
      const t = req.task || task, pick = req.model ? { model: req.model } : chooseModel(id, cfg, t, req);
      if (!pick.model) throw new ProviderError(id, 400, "no model set: pick one in 🔑 API keys");
      return ADAPTERS[p.kind](p, cfg, pick.model, { max_tokens: 4096, temperature: 0.6, ...req, effort: req.effort || pick.effort, task: t }, fetchFn);
    } } },
  };
}

/**
 * Auto router: try configured providers in priority order for the task. A provider that fails
 * before sending any text is put on cooldown and the next one is tried, so a rejected key,
 * an empty balance or a rate limit never stops the user. `onRoute({provider, model})` reports
 * which one answered.
 */
export function createAutoEngine({ keys, only = null, ls = globalThis.localStorage, fetchFn = globalThis.fetch?.bind(globalThis), onRoute = () => {} }) {
  const engine = {
    kind: "cloud", provider: only || "auto", lastRoute: null,
    candidates(task = "chat") {
      const ids = (only ? [only] : keys.order(task).filter(id => keys.ready(id))).filter(id => task !== "vision" || byId(id).vision !== false);
      const fresh = ids.filter(id => !coolingDown(id, ls));
      return fresh.length ? fresh : ids;                  // all cooling down: try anyway
    },
    chat: { completions: { create: async req => {
      const task = req.task || "chat";
      const ids = engine.candidates(task);
      if (!ids.length) { const e = new Error("No API key added yet. Open 🔑 API keys to add one."); e.noKeys = true; throw e; }
      const errors = [];
      for (const id of ids) {
        const cfg = keys.get(id), pick = req.model && only ? { model: req.model } : chooseModel(id, cfg, task, req), model = pick.model;
        try {
          const it = createProviderEngine(id, cfg, { fetchFn, task }).chat.completions.create({ ...req, model, effort: req.effort || pick.effort });
          const iter = (await it)[Symbol.asyncIterator]();
          const first = await iter.next();                // fail over only before any text arrives
          engine.lastRoute = { provider: id, model, ...(pick.why ? { why: pick.why } : {}), ...(first.value?.route || {}) }; onRoute(engine.lastRoute);
          clearCooldown(id, ls);
          return (async function* () { if (!first.done) yield first.value; for (let n = await iter.next(); !n.done; n = await iter.next()) yield n.value; })();
        } catch (e) {
          if (req.signal?.aborted) throw e;
          const pe = e instanceof ProviderError ? e : new ProviderError(id, 0, e?.message);
          if (pe.why !== "bad") setCooldown(id, pe.why, ls, pe.coolMs);
          errors.push(pe);
        }
      }
      if (errors.length === 1) throw errors[0];
      const err = new Error(errors.map(e => "• " + e.message).join("\n")); err.all = errors; throw err;
    } } },
  };
  return engine;
}
