// Sarvaikam Code: a Copilot / Codex-style editor in the browser.
//  • ghost-text autocomplete (Tab to accept), • ask / change code with a reviewable diff,
//  • run JavaScript, HTML and Python (Pyodide) in a sandbox, • any provider via the Auto router.
import {
  EditorView, basicSetup, EditorState, StateField, StateEffect, Compartment, Prec, keymap, Decoration, WidgetType,
  indentWithTab, oneDark, javascript, python, html, css, json, markdown, sql, java, cpp, rust, php, go,
} from "./vendor/codemirror.js";
import { createAutoEngine, byId, PROVIDERS, modelFor } from "./providers.js";
import { keys, openKeys, keyCount } from "./keys.js";
import { md, esc } from "./md.js";
import { langFor, intentOf, extractCode, cleanCompletion, diffLines, hunks, diffStats, streamingView } from "./codeutil.js";
import { Hooks, installGuardrails, findSensitive, redact } from "./hooks.js";
import { openStore } from "./db-client.js";
import { pickSkill, skillPrompt } from "./skills.js";
import { skills, openSkills, attachSlash } from "./skillsui.js";

const $ = s => document.querySelector(s);
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const MAX_FILE = 60000;

// ---------------- files (this browser only) ----------------
const SAMPLE = [
  { name: "demo.js", content: `// Try: select this function and ask "fix the bug", or press Run.
function average(numbers) {
  let total = 0;
  for (let i = 0; i <= numbers.length; i++) total += numbers[i];
  return total / numbers.length;
}

console.log("average:", average([4, 8, 15, 16, 23, 42]));
` },
  { name: "hello.py", content: `# Python runs in your browser (Pyodide). Try: "add type hints and a docstring"
def fizzbuzz(n):
    for i in range(1, n + 1):
        print("FizzBuzz" if i % 15 == 0 else "Fizz" if i % 3 == 0 else "Buzz" if i % 5 == 0 else i)

fizzbuzz(15)
` },
  { name: "index.html", content: `<!doctype html>
<h1>Hello from Sarvaikam</h1>
<button onclick="this.textContent = 'Clicked ' + (++n) + ' times'">Click me</button>
<script>let n = 0; console.log("page ready");</script>
` },
];
let files = JSON.parse(localStorage.getItem("sv.code.files") || "null") || SAMPLE;
let active = localStorage.getItem("sv.code.active") || files[0].name;
if (!files.some(f => f.name === active)) active = files[0].name;
const saveFiles = () => { localStorage.setItem("sv.code.files", JSON.stringify(files)); localStorage.setItem("sv.code.active", active); };
const cur = () => files.find(f => f.name === active);

// ---------------- guardrails + history ----------------
let store = null, convId = null;
const hooks = new Hooks(e => store?.logEvent({ ...e, conversation_id: convId }).catch(() => {}));
installGuardrails(hooks, { actionClaims: false });   // the editor has no task/note tools
try { store = openStore(); } catch { store = null; }

// ---------------- AI engine ----------------
const where = () => { const w = localStorage.getItem("sv.code.engine") || "auto"; return w === "auto" || keys.ready(w) ? w : "auto"; };
let engine = null;
function eng() {
  if (!engine || engine.where !== where()) { engine = createAutoEngine({ keys, only: where() === "auto" ? null : where() }); engine.where = where(); }
  return engine;
}
const ready = () => keyCount() > 0;
const routeText = r => r ? `${byId(r.provider).label.replace(/ \(.*\)$/, "")} · ${r.model}` : "";

// ---------------- editor ----------------
const LANG_EXT = { javascript: () => javascript(), typescript: () => javascript({ typescript: true }), python, html, css, json, markdown, sql, java, c: cpp, cpp, rust, php, go };
const langConf = new Compartment(), themeConf = new Compartment();
const dark = matchMedia("(prefers-color-scheme: dark)");

// Ghost text (Copilot-style inline suggestion)
const setGhost = StateEffect.define();
class Ghost extends WidgetType {
  constructor(text) { super(); this.text = text; }
  eq(o) { return o.text === this.text; }
  toDOM() { const s = document.createElement("span"); s.className = "ghost"; s.textContent = this.text; s.title = "Tab to accept, Esc to dismiss (tap to accept)";
    s.onmousedown = e => { e.preventDefault(); acceptGhost(view); }; return s; }
  ignoreEvent() { return false; }
}
const ghostField = StateField.define({
  create: () => null,
  update(v, tr) { for (const e of tr.effects) if (e.is(setGhost)) return e.value; return tr.docChanged || tr.selection ? null : v; },
  provide: f => EditorView.decorations.from(f, g => g ? Decoration.set([Decoration.widget({ widget: new Ghost(g.text), side: 1 }).range(g.pos)]) : Decoration.none),
});
function acceptGhost(v) {
  const g = v.state.field(ghostField); if (!g) return false;
  v.dispatch({ changes: { from: g.pos, insert: g.text }, selection: { anchor: g.pos + g.text.length }, userEvent: "input.complete" });
  return true;
}
const ghostKeys = Prec.highest(keymap.of([
  { key: "Tab", run: acceptGhost },
  { key: "Escape", run: v => { if (!v.state.field(ghostField)) return false; v.dispatch({ effects: setGhost.of(null) }); return true; } },
  { key: "Mod-k", run: () => { $("#ask").focus(); return true; } },
  { key: "Mod-Enter", run: () => { run(); return true; } },
]));

let typingTimer = null, completeCtl = null;
const copilotOn = () => localStorage.getItem("sv.code.copilot") !== "off";
const onUpdate = EditorView.updateListener.of(u => {
  if (u.docChanged) { cur().content = u.state.doc.toString(); saveFiles(); }
  if (u.docChanged && u.transactions.some(t => t.isUserEvent("input.type") || t.isUserEvent("delete") || t.isUserEvent("input.paste"))) {
    clearTimeout(typingTimer); completeCtl?.abort();
    if (copilotOn() && ready()) typingTimer = setTimeout(complete, 650);
  }
  if (u.selectionSet) renderSelInfo();
});

const view = new EditorView({
  parent: $("#editor"),
  state: EditorState.create({ doc: cur().content, extensions: [
    basicSetup, ghostKeys, keymap.of([indentWithTab]), ghostField, onUpdate,
    langConf.of([]), themeConf.of(dark.matches ? oneDark : []), EditorView.lineWrapping,
  ] }),
});
dark.addEventListener("change", () => view.dispatch({ effects: themeConf.reconfigure(dark.matches ? oneDark : []) }));

function openFile(name) {
  active = name; saveFiles();
  view.setState(EditorState.create({ doc: cur().content, extensions: [
    basicSetup, ghostKeys, keymap.of([indentWithTab]), ghostField, onUpdate,
    langConf.of(LANG_EXT[langFor(name)]?.() ?? []), themeConf.of(dark.matches ? oneDark : []), EditorView.lineWrapping,
  ] }));
  renderFiles(); renderSelInfo(); convId = null;
  $("#fname").textContent = name;
  $("#run").hidden = !["javascript", "html", "python", "css", "markdown"].includes(langFor(name));
}

// ---------------- autocomplete ----------------
async function complete() {
  const st = view.state, sel = st.selection.main;
  if (!sel.empty) return;
  const doc = st.doc.toString(), pos = sel.head;
  const prefix = doc.slice(Math.max(0, pos - 3000), pos), suffix = doc.slice(pos, pos + 1200);
  const lineAfter = suffix.split("\n")[0];
  if (lineAfter.trim() && !/^[\s)\]};,]*$/.test(lineAfter)) return;      // only at end of line (or before closers)
  if (prefix.trim().length < 8) return;
  completeCtl = new AbortController();
  const signal = completeCtl.signal;
  setPill("…", "Thinking of a suggestion");
  try {
    const { text: p } = safe(prefix), { text: s } = safe(suffix);
    const stream = await eng().chat.completions.create({ task: "fast", max_tokens: 200, temperature: 0.2, signal, stop: ["\n\n\n"], messages: [
      { role: "system", content: "You are a code completion engine like GitHub Copilot. Reply with ONLY the exact text to insert at <CURSOR>: no explanation, no markdown fences, no repetition of text before or after the cursor. Complete the current statement or the next few lines at most. If nothing useful fits, reply with nothing." },
      { role: "user", content: `File: ${active} (${langFor(active)})\n\n${p}<CURSOR>${s}` },
    ] });
    let raw = ""; for await (const c of stream) { if (signal.aborted) return; raw += c.choices[0]?.delta?.content ?? ""; }
    const text = cleanCompletion(raw, prefix, suffix);
    if (!signal.aborted && text && view.state.selection.main.head === pos && view.state.doc.length === st.doc.length)
      view.dispatch({ effects: setGhost.of({ pos, text }) });
    setPill("✓", routeText(eng().lastRoute));
  } catch (e) { if (!signal.aborted) setPill("!", e.message); }
}
function setPill(t, title) { const p = $("#copilot"); p.dataset.state = t; p.title = title || ""; }

// ---------------- secrets never leave the browser ----------------
const SECRET_KINDS = /api key|private key|password|token|card|aadhaar|pan/i;
function safe(text) {
  const hits = findSensitive(text).filter(h => SECRET_KINDS.test(h.kind));
  return { text: hits.length ? redact(text, hits) : text, redacted: hits.length };
}

// ---------------- ask / change ----------------
const thread = [];   // { role, content } summaries for follow-ups (code itself is always resent fresh)
function renderSelInfo() {
  const s = view.state.selection.main;
  if (s.empty) { $("#selinfo").textContent = `Whole file: ${active}`; return; }
  const a = view.state.doc.lineAt(s.from).number, b = view.state.doc.lineAt(s.to).number;
  $("#selinfo").textContent = `Selection: lines ${a}–${b} of ${active}`;
}

const ACTIONS = {
  explain: ["ask", "Explain what this code does, step by step, and point out anything risky."],
  fix: ["edit", "Find and fix the bugs. Mention each bug you fixed."],
  tests: ["edit", "Add thorough unit tests for this code (same file, using the language's standard test approach or simple asserts)."],
  docs: ["edit", "Add clear docstrings/comments and type hints where the language supports them. Do not change behaviour."],
  refactor: ["edit", "Refactor for readability and performance without changing behaviour."],
  review: ["ask", "Review this code like a senior engineer: bugs, security issues, edge cases, and concrete improvements."],
};

async function ask(text, forced) {
  text = text.trim(); if (!text || busy) return;
  // Skill: "/security-review …", or auto-picked from its description
  const pk = pickSkill(text, skills.enabled("code"), { auto: skills.autoOn() && !forced });
  const skill = pk.skill;
  if (pk.how === "slash") { text = pk.text || (skill.scope === "chat" ? "Help with this file." : `Apply the ${skill.name} skill to this code.`); }
  if (!ready()) { addMsg("ai", "Add an API key first: any provider works, and the provider is detected from the key.").querySelector(".body").append(keyButton()); return; }
  const mode = forced || (skill && /review|explain|security/i.test(skill.id) && pk.how === "slash" && !pk.text ? "ask" : intentOf(text));
  const pre = await hooks.run("pre_input", { value: text });
  addMsg("me", (skill ? `${skill.icon} /${skill.id} ` : "") + text, mode);
  if (pre.blocked) { addMsg("ai", pre.reply || "I can't help with that."); return; }
  busy = true; $("#send").disabled = true;
  const f = cur(), full = view.state.doc.toString();
  if (full.length > MAX_FILE) { busy = false; $("#send").disabled = false; addMsg("ai", `This file is ${Math.round(full.length / 1000)} KB; the assistant handles files up to ${MAX_FILE / 1000} KB. Select a part of it instead.`); return; }
  const s = view.state.selection.main, selText = s.empty ? "" : view.state.sliceDoc(s.from, s.to);
  const fileSafe = safe(full), selSafe = safe(selText);
  const lang = langFor(f.name);
  const system = mode === "edit"
    ? `You are Sarvaikam Code, an expert pair programmer (like Codex). The user wants a change to their file.
Reply with: 1) one or two sentences saying what you changed, then 2) the COMPLETE updated file in ONE fenced \`\`\`${lang} block.
Keep everything that should not change exactly as it is (same style, same names). Never invent APIs. If secrets appear as [... redacted], keep those placeholders.`
    : `You are Sarvaikam Code, an expert pair programmer. Answer the question about the user's code concisely and concretely, referring to line numbers. Use short code blocks only when they help.`;
  const systemFull = system + skillPrompt(skill);
  const user = `File: ${f.name} (${lang})\n\`\`\`${lang}\n${fileSafe.text}\n\`\`\`\n` +
    (selText ? `\nThe user selected lines ${view.state.doc.lineAt(s.from).number}–${view.state.doc.lineAt(s.to).number}:\n\`\`\`${lang}\n${selSafe.text}\n\`\`\`\n${mode === "edit" ? "Change only the selected part unless the instruction requires more, but still return the complete file.\n" : ""}` : "") +
    `\n${mode === "edit" ? "Instruction" : "Question"}: ${pre.value}`;
  const msgs = [{ role: "system", content: systemFull }, ...thread.slice(-6), { role: "user", content: user }];
  const box = addMsg("ai", ""), body = box.querySelector(".body");
  body.classList.add("cursor");
  if (fileSafe.redacted + selSafe.redacted) box.querySelector(".meta").textContent = `🛡 ${fileSafe.redacted + selSafe.redacted} secret(s) redacted before sending · `;
  const t0 = performance.now();
  let raw = "";
  try {
    const stream = await eng().chat.completions.create({ task: "code", messages: msgs, max_tokens: 8192, temperature: 0.2 });
    for await (const c of stream) { raw += c.choices[0]?.delta?.content ?? ""; body.innerHTML = md(mode === "edit" ? streamingView(raw) : raw); scrollAi(); }
    raw = raw.replace(/<think>[\s\S]*?<\/think>/g, "");
    const post = await hooks.run("post_output", { value: mode === "edit" ? raw.replace(/```[\s\S]*?(```|$)/g, "") : raw, userText: text, toolsRun: [] });
    const code = mode === "edit" ? extractCode(raw) : null;
    body.innerHTML = md(mode === "edit" ? post.value.trim() || "Here is the change:" : post.value);
    if (code != null && code !== full) body.append(diffView(full, code));
    else if (mode === "edit") body.append(Object.assign(document.createElement("p"), { className: "muted", textContent: code == null ? "No code came back. Try rephrasing." : "No changes were needed." }));
    thread.push({ role: "user", content: `${mode === "edit" ? "Instruction" : "Question"} about ${f.name}: ${pre.value}` }, { role: "assistant", content: post.value.slice(0, 1500) });
    box.querySelector(".meta").textContent += `${skill ? `🧩 ${skill.name}${pk.how === "auto" ? " (auto)" : ""} · ` : ""}${routeText(eng().lastRoute)} · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    await log(text, post.value, eng().lastRoute);
  } catch (e) {
    body.innerHTML = md(`**Error:** ${e.message || e}`);
    if (e.noKeys || /rejected the key|no credit/.test(e.message)) body.append(keyButton());
  } finally { body.classList.remove("cursor"); busy = false; $("#send").disabled = false; scrollAi(); }
}
let busy = false;

function diffView(before, after) {
  const d = diffLines(before, after), { added, removed } = diffStats(d);
  const wrap = document.createElement("div"); wrap.className = "diff";
  wrap.innerHTML = `<div class="dhead"><span>${esc(active)} <b class="add">+${added}</b> <b class="del">−${removed}</b></span>
    <span><button class="apply">Apply</button> <button class="discard">Discard</button></span></div>
    <pre>${hunks(d).map(x => `<span class="l ${{ "+": "add", "-": "del", "…": "gap" }[x.op] || ""}">${x.op === "…" ? "  ⋯" : esc(x.op + " " + x.line)}</span>`).join("")}</pre>`;
  const name = active;
  wrap.querySelector(".apply").onclick = () => {
    if (active !== name) openFile(name);
    if (view.state.doc.toString() !== before && !confirm("The file changed since this suggestion. Apply anyway?")) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: after }, userEvent: "input.ai" });
    wrap.querySelector(".dhead span:last-child").innerHTML = `<span class="muted">Applied ✓ (Ctrl/⌘+Z to undo)</span>`;
    view.focus();
  };
  wrap.querySelector(".discard").onclick = () => { wrap.querySelector(".dhead span:last-child").innerHTML = `<span class="muted">Discarded</span>`; wrap.querySelector("pre").remove(); };
  return wrap;
}

async function log(question, answer, route) {
  if (!store) return;
  try {
    convId ??= "code-" + Date.now().toString(36);
    await store.upsertConversation({ id: convId, title: `⌨️ ${active}: ${redact(question).slice(0, 60)}`, model: route ? `${route.provider}:${route.model}` : "" });
    await store.addMessage({ conversation_id: convId, role: "user", content: redact(question), visible: true });
    await store.addMessage({ conversation_id: convId, role: "assistant", content: answer, visible: true, model: route ? `${route.provider}:${route.model}` : null });
  } catch { /* history is best-effort */ }
}

function addMsg(who, text, mode) {
  const d = document.createElement("div"); d.className = "m " + who;
  d.innerHTML = `${who === "me" && mode ? `<span class="tag">${mode === "edit" ? "change" : "ask"}</span>` : ""}<div class="body">${who === "me" ? esc(text) : md(text)}</div>${who === "ai" ? `<div class="meta"></div>` : ""}`;
  $("#msgs").append(d); scrollAi(); return d;
}
const scrollAi = () => { const m = $("#msgs"); m.scrollTop = m.scrollHeight; };
function keyButton() { const b = document.createElement("button"); b.className = "chip"; b.textContent = "🔑 Add an API key"; b.onclick = () => openKeys({ changed: refreshEngine }); return b; }

// ---------------- run ----------------
let pyWorker = null;
function out(level, text) {
  const o = $("#out"); const l = document.createElement("div"); l.className = "o " + level; l.textContent = text; o.append(l); o.scrollTop = o.scrollHeight;
  if (level === "error") { lastError = text; $("#fixerr").hidden = false; }
}
let lastError = "";
const CONSOLE_SHIM = `<script>(()=>{const s=(l,a)=>parent.postMessage({sv:1,level:l,text:a.map(x=>{try{return x!==null&&typeof x==="object"?JSON.stringify(x):String(x)}catch{return String(x)}}).join(" ")},"*");
for(const l of ["log","info","warn","error"]){const o=console[l];console[l]=(...a)=>{s(l==="info"?"log":l,a);o.apply(console,a)}}
addEventListener("error",e=>s("error",[e.message+" (line "+e.lineno+")"]));addEventListener("unhandledrejection",e=>s("error",["Unhandled: "+(e.reason?.message||e.reason)]));})()<\/script>`;
addEventListener("message", e => { if (e.data?.sv && e.source === $("#frame").contentWindow) out(e.data.level, e.data.text); });

async function run() {
  const lang = langFor(active), code = view.state.doc.toString();
  $("#out").innerHTML = ""; $("#fixerr").hidden = true; lastError = "";
  showPanel("output");
  const frame = $("#frame");
  if (lang === "javascript") {
    frame.hidden = true;
    frame.srcdoc = `<!doctype html>${CONSOLE_SHIM}<script type="module">${code.replace(/<\/script/gi, "<\\/script")}\n;parent.postMessage({sv:1,level:"done",text:"✓ finished"},"*")<\/script>`;
  } else if (lang === "html" || lang === "css" || lang === "markdown") {
    frame.hidden = false;
    const page = lang === "html" ? code : lang === "css" ? `<style>${code}</style><h1>Heading</h1><p>Paragraph with <a href="#">a link</a>.</p><button>Button</button>` : `<body style="font-family:system-ui;padding:16px">${md(code)}</body>`;
    frame.srcdoc = CONSOLE_SHIM + page;
  } else if (lang === "python") {
    frame.hidden = true;
    if (!pyWorker) {
      out("log", "Loading Python (first run downloads ~10 MB)…");
      const src = `let py;onmessage=async e=>{try{if(!py){const {loadPyodide}=await import("${PYODIDE}pyodide.mjs");py=await loadPyodide({stdout:t=>postMessage({level:"log",text:t}),stderr:t=>postMessage({level:"error",text:t})})}
        await py.loadPackagesFromImports(e.data);const r=await py.runPythonAsync(e.data);if(r!==undefined&&r!==null)postMessage({level:"log",text:String(r)});postMessage({level:"done",text:"✓ finished"})}catch(err){postMessage({level:"error",text:String(err.message||err)})}};`;
      pyWorker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })), { type: "module" });
      pyWorker.onmessage = e => out(e.data.level, e.data.text);
    }
    pyWorker.postMessage(code);
  } else out("warn", `Running ${lang} isn't supported in the browser. Ask the AI to explain or test it instead.`);
}
function stop() { pyWorker?.terminate(); pyWorker = null; $("#frame").srcdoc = ""; out("warn", "Stopped."); }

// ---------------- UI wiring ----------------
function renderFiles() {
  $("#files").innerHTML = files.map(f => `<div class="file ${f.name === active ? "on" : ""}" data-n="${esc(f.name)}"><span>${esc(f.name)}</span><button data-del title="Delete">×</button></div>`).join("");
  $("#files").querySelectorAll(".file").forEach(el => {
    el.onclick = e => { if (e.target.closest("[data-del]")) return; openFile(el.dataset.n); showPanel("code"); };
    el.querySelector("[data-del]").onclick = () => {
      if (files.length === 1 || !confirm(`Delete ${el.dataset.n}?`)) return;
      files = files.filter(f => f.name !== el.dataset.n); if (active === el.dataset.n) active = files[0].name; saveFiles(); openFile(active);
    };
  });
}
function uniqueName(n) { let name = n, i = 2; while (files.some(f => f.name === name)) name = n.replace(/(\.[^.]+)?$/, `-${i++}$1`); return name; }

function refreshEngine() {
  const ready = new Set(keys.configured());
  $("#engine").innerHTML = [`<option value="auto">✨ Auto${ready.size ? ` (${ready.size} keys)` : ""}</option>`, ...PROVIDERS.filter(p => ready.has(p.id)).map(p => `<option value="${p.id}">${p.label}</option>`)].join("");
  $("#engine").value = where();
  engine = null;
  const first = eng().candidates("code")[0];
  $("#route").textContent = first ? `Code: ${byId(first).label.replace(/ \(.*\)$/, "")} · ${modelFor(first, keys.get(first), "code")}` : "No API key yet";
  $("#keys").textContent = ready.size ? `🔑 ${ready.size}` : "🔑 Add key";
}

function showPanel(p) { document.body.dataset.panel = p; document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.p === p)); if (p === "code") view.requestMeasure(); }

$("#new").onclick = () => {
  const n = prompt("File name (the extension sets the language):", "untitled.js"); if (!n) return;
  const name = uniqueName(n.trim()); files.push({ name, content: "" }); openFile(name); view.focus();
};
$("#upload").onchange = async e => {
  for (const f of e.target.files) { if (f.size > 1e6) { alert(`${f.name} is over 1 MB`); continue; } const name = uniqueName(f.name); files.push({ name, content: await f.text() }); active = name; }
  e.target.value = ""; openFile(active);
};
$("#download").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([view.state.doc.toString()])); a.download = active; a.click(); };
$("#run").onclick = run; $("#stop").onclick = stop;
$("#fixerr").onclick = () => { showPanel("ai"); ask(`Fix this error from running the file:\n${lastError}`, "edit"); };
$("#keys").onclick = () => openKeys({ changed: refreshEngine });
$("#skills").onclick = () => openSkills({ scope: "code" });
attachSlash($("#ask"), "code");
$("#engine").onchange = () => { localStorage.setItem("sv.code.engine", $("#engine").value); refreshEngine(); };
$("#copilot").onclick = () => { localStorage.setItem("sv.code.copilot", copilotOn() ? "off" : "on"); renderCopilot(); };
const renderCopilot = () => { $("#copilot").classList.toggle("on", copilotOn()); $("#copilot").textContent = copilotOn() ? "Copilot: on" : "Copilot: off"; };
$("#chips").onclick = e => { const b = e.target.closest("[data-a]"); if (b) { const [mode, text] = ACTIONS[b.dataset.a]; ask(text, mode); } };
$("#f").onsubmit = e => { e.preventDefault(); const v = $("#ask").value; $("#ask").value = ""; ask(v); };
$("#ask").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#f").requestSubmit(); } };
$("#tabs").onclick = e => { const b = e.target.closest("button[data-p]"); if (b) showPanel(b.dataset.p); };

renderCopilot(); refreshEngine(); openFile(active); showPanel("code");
addMsg("ai", `**Sarvaikam Code**: your AI pair programmer.\n- Type and pause: a grey suggestion appears, **Tab** accepts (Copilot-style).\n- Select code (or not) and ask a question or describe a change: you get a **diff to review** before anything is applied (Codex-style).\n- **Run** JavaScript, HTML or Python right here.\n\nType **/** for skills (e.g. \`/security-review\`, \`/tests\`) or add your own with 🧩.

Shortcuts: ⌘/Ctrl+K ask · ⌘/Ctrl+Enter run.`);
if (!ready()) $("#msgs").lastElementChild.querySelector(".body").append(keyButton());
