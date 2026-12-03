import { CreateWebWorkerMLCEngine, hasModelInCache, prebuiltAppConfig } from "https://esm.run/@mlc-ai/web-llm@0.2.89";
import { makeTools, parseToolCalls, stripToolCalls, confirmAction, ACTION_TOOLS } from "./tools.js";

// Families shown in the picker; the q4f16 / q4f32 build is chosen per device.
const FAMILIES = [
  { base: "Qwen3.5-0.8B", label: "Tiny: Qwen3.5 0.8B (older phones, basic)" },
  { base: "Qwen3-1.7B", label: "Small: Qwen3 1.7B (phones, recommended)" },
  { base: "Qwen3.5-2B", label: "Small: Qwen3.5 2B" },
  { base: "Qwen3.5-4B", label: "Balanced: Qwen3.5 4B (laptops)" },
  { base: "Qwen3.5-9B", label: "Smart: Qwen3.5 9B (16 GB+ RAM)" },
];
const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let MODELS = [], GPU = { f16: true, low: false };

function buildCatalogue() {
  const list = prebuiltAppConfig.model_list;
  const params = new URLSearchParams(location.search);
  const f16 = GPU.f16 && params.get("f32") !== "1";
  MODELS = [];
  for (const f of FAMILIES) {
    const m = list.find(x => x.model_id === `${f.base}-${f16 ? "q4f16_1" : "q4f32_1"}-MLC`);
    if (!m) continue;
    if (GPU.low && !m.low_resource_required) continue;  // won't fit this GPU's buffer limits
    const gb = (m.vram_required_MB / 1024).toFixed(1);
    MODELS.push({ id: m.model_id, label: `${f.label} · ${gb} GB` });
  }
}
const MAX_ROUNDS = 5;
const HISTORY_CHARS = () => (IS_MOBILE || GPU.low ? 3000 : 9000);

const $ = s => document.querySelector(s);
const T = makeTools(localStorage);
let engine = null, loadedModel = null, busy = false;
let chats = JSON.parse(localStorage.getItem("sv.chats") || "[]");
let chat = null;
const saveChats = () => localStorage.setItem("sv.chats", JSON.stringify(chats.slice(0, 50)));

function defaultModel() {
  const mem = navigator.deviceMemory || 8;
  // Phones: Qwen3 1.7B is the smallest model that uses tools reliably; 0.8B only on <=4 GB devices.
  const pick = IS_MOBILE || GPU.low ? (mem <= 4 ? "Qwen3.5-0.8B" : "Qwen3-1.7B") : mem >= 8 ? "Qwen3.5-4B" : "Qwen3.5-2B";
  return (MODELS.find(m => m.id.startsWith(pick)) || MODELS[0]).id;
}

function errText(e) {
  const t = typeof e === "string" ? e : e?.message || e?.error?.message || (e && JSON.stringify(e)) || "unknown error";
  if (/memory|OOM|allocate|device was lost|DeviceLost|exceeds limit|buffer/i.test(t))
    return `${t}\n\nThis model is too big for this device. Pick a smaller one (⚙ Settings → Model) and try again.`;
  return t;
}

function systemPrompt(withTools = true) {
  const mem = T.memories();
  return `You are Sarvaikam, a private personal assistant running entirely inside the user's web browser.
Today is ${new Date().toDateString()}.

What you remember about the user:
${mem.length ? mem.map((m, i) => `${i + 1}. ${m}`).join("\n") : "(nothing yet)"}

Guidelines:
- Be concise, warm and practical. Use Markdown when it helps.
- When the user shares a lasting preference or fact about themselves, call remember.
- Use the task tools for to-dos and reminders, notes for anything worth keeping, calculate for arithmetic.
- When asked about the user's plans or saved info, check both search_notes and list_tasks.
- Use web_search / read_wikipedia for facts you are unsure about and cite the link.
- Never invent tool results.
${withTools ? TOOL_SECTION() : "\nThe tools have already run; their results are above. Now reply directly to the user in one or two friendly sentences, saying what was done or answering the question. Do not explain your reasoning and do not call any tools."}`;
}

const TOOL_SECTION = () => `
# Tools

You may call one or more functions to assist with the user query.

You are provided with function signatures within <tools></tools> XML tags:
<tools>
${T.schemas.map(s => JSON.stringify(s)).join("\n")}
</tools>

For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:
<tool_call>
{"name": <function-name>, "arguments": <args-json-object>}
</tool_call>

You CAN save reminders, tasks, notes and memories: always do it with a tool call, never just describe it.
Example. User: remind me to call mom tomorrow
Assistant:
<tool_call>
{"name": "add_task", "arguments": {"text": "Call mom", "due": "tomorrow"}}
</tool_call>

Example. User: my name is Asha and I work as a nurse
Assistant:
<tool_call>
{"name": "remember", "arguments": {"fact": "Name is Asha; works as a nurse"}}
</tool_call>`;

// Small models (<= 2B) chain unrelated tool calls; after one round they just answer.
const isSmall = id => /-(0\.\d+|1\.\d+|2)B-/.test(id);
// Destructive tools run only when the user actually asked for that change.
const NEEDS_INTENT = { complete_task: /\b(done|did|finish|complete|completed|tick|mark|check off|paid|cancel)/i,
                       forget: /\b(forget|delete|remove|erase|clear|wrong|incorrect)/i };

// ---------------- model ----------------
// Serialize loads: page boot, the model picker and send() may all ask at once.
let loading = Promise.resolve();
function ensureEngine() {
  const next = loading.then(loadSelected, loadSelected);
  loading = next.catch(() => {});
  return next;
}

async function loadSelected() {
  const id = $("#model").value;
  if (engine && loadedModel === id) return engine;
  setStatus(`Loading ${id.split("-q4")[0]} …`, 0);
  const cached = await hasModelInCache(id).catch(() => false);
  const onProgress = r => setStatus((cached ? "Loading from cache: " : "Downloading model (once): ") + r.text.replace(/\[.*?\]\s*/, ""), r.progress);
  if (!engine) {
    engine = await CreateWebWorkerMLCEngine(new Worker(new URL("./worker.js", import.meta.url), { type: "module" }), id,
      { initProgressCallback: onProgress }, { context_window_size: IS_MOBILE || GPU.low ? 2048 : 4096 });
  } else {
    engine.setInitProgressCallback(onProgress);
    await engine.reload(id);
  }
  loadedModel = id;
  localStorage.setItem("sv.model", id);
  setStatus("Ready: runs on your device's GPU, nothing leaves the browser", 1);
  return engine;
}

function setStatus(text, p) {
  $("#status").textContent = text;
  $("#bar").style.width = `${Math.round((p ?? 0) * 100)}%`;
  $("#bar").parentElement.style.visibility = p >= 1 ? "hidden" : "visible";
}

// ---------------- agent loop ----------------
function windowed(messages) {
  const out = []; let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    n += messages[i].content.length;
    if (n > HISTORY_CHARS() && out.length) break;
    out.unshift(messages[i]);
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true; $("#send").disabled = true;
  if (!chat) { chat = { id: Date.now().toString(36), title: text.slice(0, 50), messages: [] }; chats.unshift(chat); }
  const turnStart = chat.messages.length;
  chat.messages.push({ role: "user", content: text, show: true });
  addUser(text);
  const box = addAssistant(), parts = box.querySelector(".parts");
  let bubble = newBubble(parts);
  try {
    const eng = await ensureEngine();
    let lastSig = "", answerMode = false, lastResults = [];
    const small = isSmall(loadedModel);
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      if (round === MAX_ROUNDS) answerMode = true;
      // Small models drift when the history is full of tool internals: give them only the
      // last two visible exchanges (memory and tasks are already in the system prompt).
      const history = small
        ? [...chat.messages.slice(0, turnStart).filter(m => m.show).slice(-4)
             .map(m => ({ ...m, content: m.call ?? (m.role === "assistant" ? stripToolCalls(m.content) : m.content) })),
           ...chat.messages.slice(turnStart)]
        : windowed(chat.messages);
      const msgs = [{ role: "system", content: systemPrompt(!answerMode) },
        ...history.map(({ role, content }) => ({ role, content }))];
      let raw = "", t0 = performance.now(), tokens = 0;
      const stream = await eng.chat.completions.create({
        messages: msgs, stream: true, temperature: 0.7, top_p: 0.9, max_tokens: 1024,
        extra_body: { enable_thinking: false }, stream_options: { include_usage: true },
        stop: ["<|im_start|>", "<|im_end|>", "<tool_response>"],
      });
      for await (const chunk of stream) {
        const d = chunk.choices[0]?.delta?.content;
        if (d) { raw += d; tokens++; bubble.innerHTML = md(stripToolCalls(raw)); scroll(); }
        if (chunk.usage) box.dataset.stats = `${chunk.usage.extra?.decode_tokens_per_s?.toFixed(1) ?? (tokens / ((performance.now() - t0) / 1000)).toFixed(1)} tok/s`;
      }
      raw = raw.split("<|im_start|>")[0];
      const calls = answerMode ? [] : parseToolCalls(raw);
      if (answerMode && !stripToolCalls(raw) && lastResults.length) {  // model said nothing: show the results
        raw = lastResults.join("\n\n");
        bubble.innerHTML = md(raw);
      }
      chat.messages.push({ role: "assistant", content: raw, show: !!stripToolCalls(raw) });
      if (!stripToolCalls(raw)) bubble.remove();
      if (!calls.length) break;
      const sig = JSON.stringify(calls);
      if (sig === lastSig) { chat.messages.pop(); answerMode = true; bubble = newBubble(parts); continue; }  // repeating itself: just answer
      lastSig = sig;
      const responses = [], confirmations = [];
      lastResults = [];
      for (const c of calls) {
        const el = toolEl(c.name, c.arguments); parts.append(el);
        const gate = NEEDS_INTENT[c.name];
        const result = gate && !gate.test(text)
          ? `Skipped: the user did not ask to ${c.name.replace("_", " ")}. Do not do this unless asked.`
          : await T.run(c.name, c.arguments);
        el.querySelector("pre").textContent = result;
        responses.push(`<tool_response>\n${result}\n</tool_response>`);
        lastResults.push(result);
        confirmations.push(ACTION_TOOLS.has(c.name) || result.startsWith("Skipped") ? confirmAction(c.name, c.arguments, result) : null);
      }
      chat.messages.push({ role: "user", content: responses.join("\n"), show: false, tool: true });
      if (small) answerMode = true;
      bubble = newBubble(parts);
      if (small && confirmations.every(Boolean)) {  // only actions: confirm them ourselves, skip a model pass
        const reply = confirmations.join("\n\n");
        bubble.innerHTML = md(reply);
        // Remember the call that produced it: small models are shown the call, not this text,
        // so they learn "request -> tool call" instead of parroting a confirmation.
        chat.messages.push({ role: "assistant", content: reply, show: true, call: raw });
        break;
      }
    }
  } catch (e) {
    console.error(e);
    if (!parts.contains(bubble)) bubble = newBubble(parts);
    bubble.innerHTML = md(`**Error:** ${errText(e)}`);
    if (/lost|memory|OOM/i.test(String(e?.message ?? e))) { engine = null; loadedModel = null; }  // recreate next time
  }
  parts.querySelectorAll(".cursor").forEach(b => { b.classList.remove("cursor"); if (!b.textContent.trim()) b.remove(); });
  if (!parts.querySelector(".bubble")) { const b = newBubble(parts); b.classList.remove("cursor"); b.innerHTML = md("Sorry, I couldn't finish that. Try rephrasing, or pick a larger model in Settings."); }
  if (box.dataset.stats) { const s = document.createElement("div"); s.className = "stats"; s.textContent = box.dataset.stats; parts.append(s); }
  saveChats(); renderChats(); renderSide();
  busy = false; $("#send").disabled = false; $("#q").focus();
}

// ---------------- UI ----------------
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function md(src) {
  const blocks = [];
  src = src.replace(/```(\w*)\n?([\s\S]*?)(```|$)/g, (_, l, code) => { blocks.push(code); return `\u0000${blocks.length - 1}\u0000`; });
  let h = esc(src).replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  const out = []; let list = null;
  for (const line of h.split("\n")) {
    const ul = line.match(/^\s*[-*•] (.*)/), ol = line.match(/^\s*\d+[.)] (.*)/), hd = line.match(/^(#{1,3}) (.*)/);
    const kind = ul ? "ul" : ol ? "ol" : null;
    if (list && list !== kind) { out.push(`</${list}>`); list = null; }
    if (kind) { if (!list) { out.push(`<${kind}>`); list = kind; } out.push(`<li>${(ul || ol)[1]}</li>`); }
    else if (hd) out.push(`<h3>${hd[2]}</h3>`);
    else if (line.trim()) out.push(`<p>${line}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return out.join("\n").replace(/<p>\u0000(\d+)\u0000<\/p>|\u0000(\d+)\u0000/g, (_, a, b) => `<pre><code>${esc(blocks[a ?? b])}</code></pre>`);
}
const scroll = () => { const l = $("#log"); if (l.scrollHeight - l.scrollTop - l.clientHeight < 200) l.scrollTop = l.scrollHeight; };
function newBubble(parts) { const b = document.createElement("div"); b.className = "bubble cursor"; parts.append(b); return b; }
function addUser(text) {
  $(".empty")?.remove();
  const d = document.createElement("div"); d.className = "msg user"; d.innerHTML = `<div class="bubble">${esc(text)}</div>`;
  $("#log").append(d); scroll();
}
function addAssistant() { const d = document.createElement("div"); d.className = "msg"; d.innerHTML = '<div class="parts"></div>'; $("#log").append(d); return d; }
function toolEl(name, args, result) {
  const el = document.createElement("details"); el.className = "tool";
  el.innerHTML = `<summary>🔧 ${esc(name)}(${esc(JSON.stringify(args)).slice(1, -1).slice(0, 120)})</summary><pre>${esc(result ?? "…")}</pre>`;
  return el;
}
function empty() {
  $("#log").innerHTML = `<div class="empty"><h1>Hi, I'm Sarvaikam.</h1>
    <div>A private AI assistant that runs <b>entirely in your browser</b>. The model runs on your own GPU, and your chats, notes, tasks and memory never leave this device.</div>
    <div class="chips">${["What can you do?", "Remind me to call the bank on Friday", "I prefer short answers", "What's 18% GST on 12,450?", "Who invented the transistor?"]
      .map(t => `<button type="button">${t}</button>`).join("")}</div></div>`;
  $("#log").querySelectorAll(".chips button").forEach(b => b.onclick = () => send(b.textContent));
}
function openChat(c) {
  if (busy) return; chat = c; $("#log").innerHTML = "";
  for (const m of c.messages) {
    if (!m.show) continue;
    if (m.role === "user") addUser(m.content);
    else { const b = addAssistant(); b.querySelector(".parts").innerHTML = `<div class="bubble">${md(stripToolCalls(m.content))}</div>`; }
  }
  if (!c.messages.length) empty();
  renderChats();
}
function renderChats() {
  $("#chats").innerHTML = "";
  for (const c of chats) {
    const d = document.createElement("div"); d.className = "chat-item" + (c === chat ? " active" : "");
    d.innerHTML = `<span>${esc(c.title)}</span><button title="Delete">✕</button>`;
    d.onclick = () => openChat(c);
    d.querySelector("button").onclick = e => { e.stopPropagation(); chats = chats.filter(x => x !== c); if (c === chat) { chat = null; empty(); } saveChats(); renderChats(); };
    $("#chats").append(d);
  }
}
function renderSide() {
  const m = T.memories();
  $("#memory").innerHTML = m.length ? "<ol>" + m.map(x => `<li>${esc(x)}</li>`).join("") + "</ol>" : "Nothing yet. Tell me about yourself.";
  $("#tasks").textContent = T.listTasks();
}

// ---------------- boot ----------------
async function boot() {
  const adapter = navigator.gpu ? await navigator.gpu.requestAdapter().catch(() => null) : null;
  if (adapter) {
    GPU.f16 = adapter.features.has("shader-f16");
    GPU.low = adapter.limits.maxStorageBufferBindingSize < 1024 * 1024 * 1024;
  }
  buildCatalogue();
  $("#model").innerHTML = MODELS.map(m => `<option value="${m.id}">${m.label}</option>`).join("");
  const saved = localStorage.getItem("sv.model");
  const forced = new URLSearchParams(location.search).get("model");
  $("#model").value = [forced, saved].find(v => v && MODELS.some(m => m.id === v)) || defaultModel();
  $("#model").onchange = () => { if (!busy) ensureEngine().catch(e => setStatus("Error: " + errText(e), 1)); };
  if (IS_MOBILE) $("#q").placeholder = "Message Sarvaikam";
  const auto = $("#q"); auto.oninput = () => { auto.style.height = "auto"; auto.style.height = Math.min(auto.scrollHeight, 200) + "px"; };
  auto.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); const v = auto.value; auto.value = ""; auto.oninput(); send(v); } };
  $("#f").onsubmit = e => { e.preventDefault(); const v = auto.value; auto.value = ""; auto.oninput(); send(v); };
  const close = () => document.body.classList.remove("show-left", "show-right");
  $("#menu").onclick = () => document.body.classList.toggle("show-left");
  $("#settings").onclick = () => document.body.classList.toggle("show-right");
  $("#scrim").onclick = close;
  $("#chats").addEventListener("click", e => { if (e.target.closest(".chat-item")) close(); });
  $("#newchat").onclick = () => { close(); if (busy) return; chat = null; empty(); renderChats(); };
  $("#clear").onclick = () => { if (confirm("Delete all chats, notes, tasks and memory stored in this browser?")) { Object.keys(localStorage).filter(k => k.startsWith("sv.")).forEach(k => localStorage.removeItem(k)); location.reload(); } };
  empty(); renderChats(); renderSide();
  if (!adapter) {
    setStatus(IS_MOBILE
      ? "This phone's browser has no WebGPU yet. On iPhone update to iOS 26+ (Safari); on Android use Chrome 121+."
      : "This browser has no WebGPU. Use a recent Chrome, Edge, or Safari 26+.", 1);
    $("#send").disabled = true; return;
  }
  setStatus("Send a message to load the model (downloaded once, then cached).", 0);
  if (await hasModelInCache($("#model").value).catch(() => false)) ensureEngine().catch(e => setStatus("Error: " + errText(e), 1));
}
boot();
