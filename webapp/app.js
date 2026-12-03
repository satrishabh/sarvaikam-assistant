import { CreateWebWorkerMLCEngine, hasModelInCache, prebuiltAppConfig } from "https://esm.run/@mlc-ai/web-llm@0.2.89";
import { makeTools, parseToolCalls, stripToolCalls } from "./tools.js";

const MODELS = [
  { id: "Qwen3.5-0.8B-q4f16_1-MLC", label: "Tiny: Qwen3.5 0.8B (1.6 GB, phones)" },
  { id: "Qwen3.5-2B-q4f16_1-MLC", label: "Small: Qwen3.5 2B (2.2 GB)" },
  { id: "Qwen3.5-4B-q4f16_1-MLC", label: "Balanced: Qwen3.5 4B (3.8 GB, recommended)" },
  { id: "Qwen3.5-9B-q4f16_1-MLC", label: "Smart: Qwen3.5 9B (6.3 GB, 16 GB+ RAM)" },
].filter(m => prebuiltAppConfig.model_list.some(x => x.model_id === m.id));
const MAX_ROUNDS = 5, HISTORY_CHARS = 9000;

const $ = s => document.querySelector(s);
const T = makeTools(localStorage);
let engine = null, loadedModel = null, busy = false;
let chats = JSON.parse(localStorage.getItem("sv.chats") || "[]");
let chat = null;
const saveChats = () => localStorage.setItem("sv.chats", JSON.stringify(chats.slice(0, 50)));

function defaultModel() {
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  const mem = navigator.deviceMemory || 8;
  const pick = mobile ? "Qwen3.5-0.8B" : mem >= 8 ? "Qwen3.5-4B" : "Qwen3.5-2B";
  return (MODELS.find(m => m.id.startsWith(pick)) || MODELS[0]).id;
}

function systemPrompt() {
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

# Tools

You may call one or more functions to assist with the user query.

You are provided with function signatures within <tools></tools> XML tags:
<tools>
${T.schemas.map(s => JSON.stringify(s)).join("\n")}
</tools>

For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:
<tool_call>
{"name": <function-name>, "arguments": <args-json-object>}
</tool_call>`;
}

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
      { initProgressCallback: onProgress });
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
    if (n > HISTORY_CHARS && out.length) break;
    out.unshift(messages[i]);
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true; $("#send").disabled = true;
  if (!chat) { chat = { id: Date.now().toString(36), title: text.slice(0, 50), messages: [] }; chats.unshift(chat); }
  chat.messages.push({ role: "user", content: text, show: true });
  addUser(text);
  const box = addAssistant(), parts = box.querySelector(".parts");
  let bubble = newBubble(parts);
  try {
    const eng = await ensureEngine();
    let lastSig = "";
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const msgs = [{ role: "system", content: systemPrompt() },
        ...windowed(chat.messages).map(({ role, content }) => ({ role, content }))];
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
      const calls = parseToolCalls(raw);
      chat.messages.push({ role: "assistant", content: raw, show: !!stripToolCalls(raw) });
      if (!stripToolCalls(raw)) bubble.remove();
      if (!calls.length) break;
      const sig = JSON.stringify(calls);
      if (sig === lastSig) { bubble = newBubble(parts); bubble.innerHTML = md("Sorry, I couldn't get that tool to work. Could you rephrase?"); break; }
      lastSig = sig;
      const responses = [];
      for (const c of calls) {
        const el = toolEl(c.name, c.arguments); parts.append(el);
        const result = await T.run(c.name, c.arguments);
        el.querySelector("pre").textContent = result;
        responses.push(`<tool_response>\n${result}\n</tool_response>`);
      }
      chat.messages.push({ role: "user", content: responses.join("\n"), show: false, tool: true });
      bubble = newBubble(parts);
    }
  } catch (e) {
    bubble.innerHTML = md(`**Error:** ${e.message}`);
    console.error(e);
  }
  parts.querySelectorAll(".cursor").forEach(b => { b.classList.remove("cursor"); if (!b.textContent.trim()) b.remove(); });
  if (!parts.querySelector(".bubble")) { const b = newBubble(parts); b.classList.remove("cursor"); b.innerHTML = md("Sorry, I couldn't finish that. Try rephrasing, or pick a larger model on the right."); }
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
  $("#model").innerHTML = MODELS.map(m => `<option value="${m.id}">${m.label}</option>`).join("");
  $("#model").value = localStorage.getItem("sv.model") || defaultModel();
  $("#model").onchange = () => { if (!busy) ensureEngine().catch(e => setStatus("Error: " + e.message, 1)); };
  const auto = $("#q"); auto.oninput = () => { auto.style.height = "auto"; auto.style.height = Math.min(auto.scrollHeight, 200) + "px"; };
  auto.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); const v = auto.value; auto.value = ""; auto.oninput(); send(v); } };
  $("#f").onsubmit = e => { e.preventDefault(); const v = auto.value; auto.value = ""; auto.oninput(); send(v); };
  $("#newchat").onclick = () => { if (busy) return; chat = null; empty(); renderChats(); };
  $("#clear").onclick = () => { if (confirm("Delete all chats, notes, tasks and memory stored in this browser?")) { Object.keys(localStorage).filter(k => k.startsWith("sv.")).forEach(k => localStorage.removeItem(k)); location.reload(); } };
  empty(); renderChats(); renderSide();
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter().catch(() => null))) {
    setStatus("This browser has no WebGPU. Use a recent Chrome, Edge or Safari 26+ on a laptop or desktop.", 1);
    $("#send").disabled = true; return;
  }
  setStatus("Send a message to load the model (downloaded once, then cached).", 0);
  if (await hasModelInCache($("#model").value).catch(() => false)) ensureEngine().catch(e => setStatus("Error: " + e.message, 1));
}
boot();
