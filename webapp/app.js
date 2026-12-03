import { CreateWebWorkerMLCEngine, hasModelInCache, prebuiltAppConfig } from "https://esm.run/@mlc-ai/web-llm@0.2.89";
import { makeTools, parseToolCalls, stripToolCalls, confirmAction, ACTION_TOOLS } from "./tools.js";
import { Hooks, installGuardrails } from "./hooks.js";
import { openStore } from "./db-client.js";
import { formatContext } from "./store.js";
import { createCloudEngine, CLOUD_MODELS, HF_TOKEN_PAGE } from "./cloud.js";

// Families shown in the picker; the q4f16 / q4f32 build is chosen per device.
const FAMILIES = [
  { base: "Qwen3-1.7B", label: "⚡ Fast: Qwen3 1.7B (recommended)" },
  { base: "Qwen3.5-4B", label: "Smart: Qwen3.5 4B" },
  { base: "Qwen3.5-9B", label: "Smartest: Qwen3.5 9B (16 GB+ RAM)" },
  { base: "Qwen3.5-2B", label: "Small: Qwen3.5 2B" },
  { base: "Qwen3.5-0.8B", label: "Tiny: Qwen3.5 0.8B (old phones, basic)" },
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
let engine = null, loadedModel = null, busy = false, HAS_GPU = false;
// Where the AI runs: "device" (WebLLM on WebGPU, private, downloads a model) or
// "cloud" (Hugging Face Inference Providers with the user's own token: nothing to download).
const where = () => localStorage.getItem("sv.engine") || (IS_MOBILE || !HAS_GPU ? "cloud" : "device");
const hfToken = () => localStorage.getItem("sv.hf-token") || "";
const cloudModel = () => localStorage.getItem("sv.cloud-model") || CLOUD_MODELS[0].id;
const activeModel = () => where() === "cloud" ? cloudModel() : $("#model").value;
let store = null, dbMode = "starting";
let chat = null;   // { id, title, messages: [{ role, content, show, call?, dbId?, rating? }] }
const hooks = new Hooks(e => store?.logEvent({ ...e, conversation_id: chat?.id ?? null }).catch(() => {}));
installGuardrails(hooks);
const TOOL_NAMES = new Set(T.schemas.map(s => s.function.name));

function defaultModel() {
  const mem = navigator.deviceMemory || 8;
  // Qwen3 1.7B + the small-model harness is accurate and the fastest to download (2 GB)
  // and run (~70 tok/s): the default everywhere. 0.8B only on <=4 GB phones.
  const pick = (IS_MOBILE || GPU.low) && mem <= 4 ? "Qwen3.5-0.8B" : "Qwen3-1.7B";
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
  return `You are Sarvaikam, a private personal assistant. The user's memory, tasks and notes live in their own browser.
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
const isSmall = id => where() === "device" && /-(0\.\d+|1\.\d+|2)B-/.test(id);

// ---------------- model ----------------
// Serialize loads: page boot, the model picker and send() may all ask at once.
let loading = Promise.resolve();
function ensureEngine() {
  const next = loading.then(loadSelected, loadSelected);
  loading = next.catch(() => {});
  return next;
}

async function loadSelected() {
  if (where() === "cloud") {
    if (!hfToken()) throw new Error("Add your Hugging Face token in ⚙ Settings first.");
    if (!(engine?.kind === "cloud" && engine.model === cloudModel() && engine.token === hfToken())) {
      engine = { ...createCloudEngine({ token: hfToken(), model: cloudModel() }), token: hfToken() };
      loadedModel = cloudModel();
    }
    setStatus(`Ready: ${cloudModel().split("/")[1]} via Hugging Face · no download`, 1);
    return engine;
  }
  if (engine?.kind === "cloud") { engine = null; loadedModel = null; }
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

async function persist(m) {
  if (!store) return;
  try { m.dbId = await store.addMessage({ conversation_id: chat.id, role: m.role, content: m.content, visible: m.show,
    call: m.call, model: m.model, latency_ms: m.latency_ms, tokens_per_s: m.tokens_per_s }); }
  catch (e) { console.warn("history not saved:", e); }
}

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true; $("#send").disabled = true;
  const tStart = performance.now();
  const isNew = !chat;
  if (isNew) chat = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: "", messages: [] };

  // ---- PRE-INPUT HOOKS (guardrails) ----
  const inCtx = { value: text };
  const pre = await hooks.run("pre_input", inCtx);
  if (pre.blocked && !pre.reply) { if (isNew) chat = null; busy = false; $("#send").disabled = false; return; }
  const userText = pre.blocked ? text.trim() : pre.value;
  const safeText = inCtx.storeValue ?? userText;   // redacted: the only version that is ever stored or displayed
  if (isNew) {
    chat.title = safeText.slice(0, 60);
    await store?.upsertConversation({ id: chat.id, title: chat.title, model: activeModel() }).catch(() => {});
  }
  const userMsg = { role: "user", content: safeText, show: true };
  chat.messages.push(userMsg); await persist(userMsg);
  addUser(userMsg.content);
  const box = addAssistant(), parts = box.querySelector(".parts");
  let bubble = newBubble(parts);

  if (pre.blocked) {  // answered by a guardrail: no model needed, instant
    const reply = { role: "assistant", content: pre.reply, show: true, model: `guardrail:${pre.hook}` };
    bubble.innerHTML = md(pre.reply); chat.messages.push(reply); await persist(reply);
    return finish(box, parts, reply);
  }

  const turnStart = chat.messages.length - 1;
  let final = null;
  try {
    // ---- RAG: retrieve from notes, uploaded docs, past chats and liked answers ----
    const small = isSmall(activeModel());
    let context = "";
    if (store) {
      const r = await store.retrieve(userText, { conversationId: chat.id, k: small ? 2 : 3 }).catch(() => null);
      if (r) {
        context = formatContext(r);
        if (small) context = context.slice(0, 1200);
        if (context) box.dataset.rag = `📚 used ${r.docs.length} doc · ${r.memories.length} past · ${r.liked.length} liked`;
      }
    }
    const notes = inCtx.notes.length ? `[Safety notes: ${inCtx.notes.join(" ")}]\n` : "";
    const promptFor = m => m === userMsg && (context || notes) ? `${notes}${context ? context + "\n\n[User message]\n" : ""}${m.content}` : m.content;

    if (where() === "cloud" && !hfToken() && !(await askForToken(bubble))) {
      const reply = { role: "assistant", show: true, model: "none",
        content: "No problem. Add a Hugging Face token in ⚙ Settings, or switch to **On this device** there." };
      bubble.innerHTML = md(reply.content); chat.messages.push(reply); await persist(reply);
      return finish(box, parts, reply);
    }
    if (where() === "device" && !engine && IS_MOBILE && !(await consentToDownload(bubble))) {
      const reply = { role: "assistant", show: true, model: "none",
        content: "No problem, nothing was downloaded. The assistant needs its model to answer; tap **Download** whenever you're on Wi-Fi." };
      bubble.innerHTML = md(reply.content); chat.messages.push(reply); await persist(reply);
      return finish(box, parts, reply);
    }
    const eng = await ensureEngine();
    let lastSig = "", answerMode = false, lastResults = [], turnCalls = 0, tps = null;
    const toolsRun = [];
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
        ...history.map(m => ({ role: m.role, content: promptFor(m) }))];
      let raw = "", t0 = performance.now(), tokens = 0;
      const stream = await eng.chat.completions.create(eng.kind === "cloud"
        ? { messages: msgs, stream: true, temperature: 0.6, top_p: 0.9, max_tokens: 1500, stop: ["<tool_response>"] }
        : { messages: msgs, stream: true, temperature: 0.7, top_p: 0.9, max_tokens: 1024,
            extra_body: { enable_thinking: false }, stream_options: { include_usage: true },
            stop: ["<|im_start|>", "<|im_end|>", "<tool_response>"] });
      for await (const chunk of stream) {
        const d = chunk.choices[0]?.delta?.content;
        if (d) { raw += d; tokens++; bubble.innerHTML = md(stripToolCalls(raw)); scroll(); }
        if (chunk.usage) tps = chunk.usage.extra?.decode_tokens_per_s ?? tokens / ((performance.now() - t0) / 1000);
      }
      raw = raw.split("<|im_start|>")[0].replace(/<think>[\s\S]*?<\/think>/g, "");
      if (eng.kind === "cloud") tps = tokens / ((performance.now() - t0) / 1000);
      const calls = answerMode ? [] : parseToolCalls(raw);
      if (answerMode && !stripToolCalls(raw) && lastResults.length) raw = lastResults.join("\n\n");  // model said nothing: show results
      if (!calls.length) {
        final = { role: "assistant", content: raw, show: true, toolsRun };
        break;
      }
      const sig = JSON.stringify(calls);
      if (sig === lastSig) { answerMode = true; continue; }  // repeating itself: just answer
      lastSig = sig;
      const callMsg = { role: "assistant", content: raw, show: false };
      chat.messages.push(callMsg); await persist(callMsg);
      bubble.remove();

      const responses = [], confirmations = [];
      lastResults = [];
      for (const c of calls) {
        const el = toolEl(c.name, c.arguments); parts.append(el);
        // ---- PRE-TOOL HOOKS ----
        const gate = await hooks.run("pre_tool", { value: c, userText, turnCalls: turnCalls++, tools: TOOL_NAMES });
        let result = gate.blocked ? gate.reply : await T.run(c.name, c.arguments);
        // ---- POST-TOOL HOOKS ----
        if (!gate.blocked) result = (await hooks.run("post_tool", { value: result, name: c.name })).value;
        const ok = !gate.blocked && !/^(Error|No )/.test(result);
        toolsRun.push({ name: c.name, ok });
        if (ok && c.name === "save_note") store?.indexDocument({ title: c.arguments.title, text: c.arguments.content, source: "note", key: `note:${c.arguments.title}` }).catch(() => {});
        el.querySelector("pre").textContent = result;
        el.classList.toggle("blocked", gate.blocked);
        responses.push(`<tool_response>\n${result}\n</tool_response>`);
        lastResults.push(result);
        confirmations.push(ACTION_TOOLS.has(c.name) || gate.blocked ? confirmAction(c.name, c.arguments, result) : null);
      }
      const respMsg = { role: "user", content: responses.join("\n"), show: false };
      chat.messages.push(respMsg); await persist(respMsg);
      if (small) answerMode = true;
      bubble = newBubble(parts);
      if (small && confirmations.every(Boolean)) {  // only actions: confirm them ourselves, skip a model pass
        // Small models are shown the call (not this text) later, so they learn "request -> tool call".
        final = { role: "assistant", content: confirmations.join("\n\n"), show: true, call: raw, toolsRun };
        break;
      }
    }
    // ---- POST-OUTPUT HOOKS ----
    final ??= { role: "assistant", content: lastResults.join("\n\n") || "", show: true, toolsRun };
    const post = await hooks.run("post_output", { value: final.content, userText, toolsRun: final.toolsRun });
    final.content = post.value;
    Object.assign(final, { model: loadedModel, latency_ms: Math.round(performance.now() - tStart), tokens_per_s: tps ? Math.round(tps * 10) / 10 : null });
    delete final.toolsRun;
    if (final.content.trim()) { bubble.innerHTML = md(final.content); chat.messages.push(final); await persist(final); }
  } catch (e) {
    console.error(e);
    if (!parts.contains(bubble)) bubble = newBubble(parts);
    bubble.innerHTML = md(`**Error:** ${errText(e)}`);
    if (/lost|memory|OOM/i.test(String(e?.message ?? e))) { engine = null; loadedModel = null; }  // recreate next time
  }
  return finish(box, parts, final);
}

// Cloud mode without a token: ask inline, right in the chat.
async function askForToken(bubble) {
  bubble.classList.remove("cursor");
  bubble.innerHTML = `<p>No model download needed: Sarvaikam can answer through <b>Hugging Face</b> using your own free token.</p>
    <ol><li><a href="${HF_TOKEN_PAGE}" target="_blank" rel="noopener">Create a token</a> (sign in, keep “Make calls to Inference Providers” ticked, Create).</li>
    <li>Paste it here:</li></ol>
    <p><input class="tok" type="password" placeholder="hf_…" autocomplete="off" spellcheck="false"> <button class="dl yes">Save</button> <button class="dl no">Not now</button></p>
    <p class="hint">The token stays in this browser and is only sent to huggingface.co. Messages go to Hugging Face to be answered.</p>`;
  const ok = await new Promise(res => {
    bubble.querySelector(".yes").onclick = () => { const t = bubble.querySelector(".tok").value.trim(); if (/^hf_\w{20,}$/.test(t)) { saveToken(t); res(true); } else bubble.querySelector(".tok").focus(); };
    bubble.querySelector(".no").onclick = () => res(false);
  });
  bubble.innerHTML = ""; bubble.classList.add("cursor");
  return ok;
}
function saveToken(t) { localStorage.setItem("sv.hf-token", t); $("#hftoken").value = t; }

// Phones never download a model without an explicit tap (it's ~2 GB of data).
async function consentToDownload(bubble) {
  const id = $("#model").value;
  if (localStorage.getItem("sv.download-ok") === id || await hasModelInCache(id).catch(() => false)) return true;
  const gb = (prebuiltAppConfig.model_list.find(m => m.model_id === id)?.vram_required_MB / 1024 || 2).toFixed(1);
  bubble.classList.remove("cursor");
  bubble.innerHTML = `<p>To answer, Sarvaikam needs to download its AI model <b>once</b> (about ${gb} GB). It then runs fully on this phone, offline and private.</p>
    <p><button class="dl yes">Download model (${gb} GB)</button> <button class="dl no">Not now</button></p><p class="hint">Tip: use Wi-Fi.</p>`;
  const ok = await new Promise(res => { bubble.querySelector(".yes").onclick = () => res(true); bubble.querySelector(".no").onclick = () => res(false); });
  bubble.innerHTML = ""; bubble.classList.add("cursor");
  if (ok) localStorage.setItem("sv.download-ok", id);
  return ok;
}

function finish(box, parts, final) {
  parts.querySelectorAll(".cursor").forEach(b => { b.classList.remove("cursor"); if (!b.textContent.trim()) b.remove(); });
  if (!parts.querySelector(".bubble")) { const b = newBubble(parts); b.classList.remove("cursor"); b.innerHTML = md("Sorry, I couldn't finish that. Try rephrasing, or pick a larger model in Settings."); }
  const meta = [box.dataset.rag, final?.tokens_per_s && `${final.tokens_per_s} tok/s`, final?.latency_ms && `${(final.latency_ms / 1000).toFixed(1)} s`].filter(Boolean);
  if (meta.length) { const s = document.createElement("div"); s.className = "stats"; s.textContent = meta.join(" · "); parts.append(s); }
  if (final?.dbId) parts.append(feedbackEl(final));
  renderChats(); renderSide();
  busy = false; $("#send").disabled = false; $("#q").focus();
}

function feedbackEl(m) {
  const d = document.createElement("div"); d.className = "fb";
  const paint = () => d.querySelectorAll("button").forEach(b => b.classList.toggle("on", +b.dataset.r === m.rating));
  d.innerHTML = `<button data-r="1" title="Good answer: Sarvaikam will reuse this style">👍</button><button data-r="-1" title="Bad answer: never reused">👎</button>`;
  d.querySelectorAll("button").forEach(b => b.onclick = async () => {
    const r = m.rating === +b.dataset.r ? 0 : +b.dataset.r;
    await store?.setFeedback(m.dbId, r); m.rating = r || undefined; paint();
  });
  paint(); return d;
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
    <div>${where() === "cloud"
      ? "A personal AI assistant. Answers come from open models on <b>Hugging Face</b> (nothing to download); your chats, notes, tasks and memory are stored only in this browser."
      : "A private AI assistant that runs <b>entirely in your browser</b>. The model runs on your own GPU, and your chats, notes, tasks and memory never leave this device."}</div>
    <div class="chips">${["What can you do?", "Remind me to call the bank on Friday", "I prefer short answers", "What's 18% GST on 12,450?", "Who invented the transistor?"]
      .map(t => `<button type="button">${t}</button>`).join("")}</div></div>`;
  $("#log").querySelectorAll(".chips button").forEach(b => b.onclick = () => send(b.textContent));
}
async function openChat(id) {
  if (busy || !store) return;
  const rows = await store.getMessages(id);
  const conv = (await store.listConversations()).find(c => c.id === id);
  chat = { id, title: conv?.title ?? "Chat", messages: rows.map(r => ({ role: r.role, content: r.content, show: !!r.visible, call: r.call ?? undefined, dbId: r.id, rating: r.rating ?? undefined })) };
  $("#log").innerHTML = "";
  for (const m of chat.messages) {
    if (!m.show) continue;
    if (m.role === "user") addUser(m.content);
    else { const b = addAssistant(), p = b.querySelector(".parts"); p.innerHTML = `<div class="bubble">${md(stripToolCalls(m.content))}</div>`; p.append(feedbackEl(m)); }
  }
  if (!chat.messages.length) empty();
  renderChats();
}
async function renderChats() {
  if (!store) return;
  const list = await store.listConversations(60).catch(() => []);
  $("#chats").innerHTML = "";
  for (const c of list) {
    const d = document.createElement("div"); d.className = "chat-item" + (c.id === chat?.id ? " active" : "");
    d.innerHTML = `<span>${esc(c.title)}</span><button title="Delete">✕</button>`;
    d.onclick = () => openChat(c.id);
    d.querySelector("button").onclick = async e => { e.stopPropagation(); await store.deleteConversation(c.id); if (c.id === chat?.id) { chat = null; empty(); } renderChats(); };
    $("#chats").append(d);
  }
}
async function renderDocs() {
  if (!store) return;
  const docs = await store.listDocuments().catch(() => []);
  $("#docs").innerHTML = docs.length ? docs.map(d => `<div class="doc"><span>${d.source === "note" ? "📝" : "📄"} ${esc(d.title)} <small>(${d.chunks})</small></span><button data-id="${d.id}" title="Remove">✕</button></div>`).join("") : "Upload .txt / .md files to let Sarvaikam answer from them.";
  $("#docs").querySelectorAll("button").forEach(b => b.onclick = async () => { await store.deleteDocument(+b.dataset.id); renderDocs(); });
}
function renderSide() {
  const m = T.memories();
  $("#memory").innerHTML = m.length ? "<ol>" + m.map(x => `<li>${esc(x)}</li>`).join("") + "</ol>" : "Nothing yet. Tell me about yourself.";
  $("#tasks").textContent = T.listTasks();
}

// ---------------- boot ----------------
async function boot() {
  const adapter = navigator.gpu ? await navigator.gpu.requestAdapter().catch(() => null) : null;
  HAS_GPU = !!adapter;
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
  $("#cloudmodel").innerHTML = CLOUD_MODELS.map(m => `<option value="${m.id}">${m.label}</option>`).join("");
  $("#cloudmodel").value = cloudModel();
  $("#hftoken").value = hfToken();
  $("#tokenlink").href = HF_TOKEN_PAGE;
  const applyWhere = () => {
    const cloud = where() === "cloud";
    $("#where").value = where();
    $("#devicebox").hidden = cloud; $("#cloudbox").hidden = !cloud;
    $("#privacy").textContent = cloud
      ? "Messages, retrieved notes and memory are sent to Hugging Face to be answered. History stays in this browser."
      : "The AI runs on this device. Everything stays in this browser.";
    $("#send").disabled = !cloud && !HAS_GPU;
  };
  const reload = () => { applyWhere(); if (!busy && (where() === "device" ? !IS_MOBILE : hfToken())) ensureEngine().catch(e => setStatus("Error: " + errText(e), 1)); };
  $("#where").onchange = () => { localStorage.setItem("sv.engine", $("#where").value); reload(); };
  $("#cloudmodel").onchange = () => { localStorage.setItem("sv.cloud-model", $("#cloudmodel").value); reload(); };
  $("#hftoken").onchange = () => { const t = $("#hftoken").value.trim(); t ? saveToken(t) : localStorage.removeItem("sv.hf-token"); reload(); };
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
  $("#clear").onclick = async () => {
    if (!confirm("Delete all chats, history, documents, notes, tasks and memory stored in this browser?")) return;
    await store?.wipe().catch(() => {});
    Object.keys(localStorage).filter(k => k.startsWith("sv.") && k !== "sv.model").forEach(k => localStorage.removeItem(k));
    location.reload();
  };
  $("#upload").onchange = async e => {
    for (const f of e.target.files) {
      if (f.size > 5e6) { alert(`${f.name} is over 5 MB`); continue; }
      const r = await store.indexDocument({ title: f.name, text: await f.text(), source: "upload", key: `upload:${f.name}` });
      setStatus(`Indexed ${f.name} (${r.chunks} chunks) for answers`, 1);
    }
    e.target.value = ""; renderDocs();
  };

  // ---- SQLite history (OPFS) ----
  try {
    store = openStore();
    dbMode = await store.mode();
    const old = JSON.parse(localStorage.getItem("sv.chats") || "[]");   // one-time migration
    for (const c of old.reverse()) {
      await store.upsertConversation({ id: c.id, title: c.title });
      for (const m of c.messages) await store.addMessage({ conversation_id: c.id, role: m.role, content: m.content, visible: !!m.show, call: m.call });
    }
    if (old.length) localStorage.removeItem("sv.chats");
  } catch (e) { console.warn("SQLite unavailable:", e); store = null; dbMode = "off"; }
  $("#dbmode").textContent = dbMode.startsWith("persistent") ? "Saved in on-device SQLite." : `History: ${dbMode}`;
  empty(); renderChats(); renderSide(); renderDocs();
  applyWhere();
  if (where() === "cloud") {
    if (hfToken()) ensureEngine().catch(e => setStatus("Error: " + errText(e), 1));
    else setStatus("Answers come from Hugging Face (no download). You'll be asked for a free token on your first message.", 1);
    return;
  }
  if (!adapter) {
    setStatus(IS_MOBILE
      ? "This phone's browser has no WebGPU yet. On iPhone update to iOS 26+ (Safari); on Android use Chrome 121+."
      : "This browser has no WebGPU. Use a recent Chrome, Edge, or Safari 26+, or switch to Hugging Face in ⚙ Settings.", 1);
    $("#send").disabled = true; return;
  }
  // Start loading right away (desktop, or if already cached) so the model is ready by the
  // time the first message is typed. Phones wait for the first message to save mobile data.
  const cached = await hasModelInCache($("#model").value).catch(() => false);
  if (cached || !IS_MOBILE) ensureEngine().catch(e => setStatus("Error: " + errText(e), 1));
  else setStatus("The AI model isn't downloaded yet. You'll be asked before anything is downloaded.", 0);
}
boot();
