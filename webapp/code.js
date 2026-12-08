// Sarvaikam Code: a Copilot / Cursor-style editor and low-code app builder in the browser.
//  • ✨ Build: describe an app and watch it being written and run, or start from a template,
//  • command palette (⌘⇧P), quick open (⌘P), inline AI edit (⌘I), live preview, status bar,
//  • ghost-text autocomplete (Tab to accept), • ask / change code with a reviewable diff,
//  • run JavaScript, HTML and Python (Pyodide) in a sandbox, • any provider via the Auto router.
import {
  EditorView, basicSetup, EditorState, StateField, StateEffect, Compartment, Prec, keymap, Decoration, WidgetType,
  indentWithTab, oneDark, javascript, python, html, css, json, markdown, sql, java, cpp, rust, php, go,
} from "./vendor/codemirror.js";
import { createAutoEngine, byId, PROVIDERS, modelFor } from "./providers.js";
import { keys, openKeys, keyCount } from "./keys.js";
import { md, esc } from "./md.js";
import { langFor, intentOf, extractCode, cleanCompletion, diffLines, hunks, diffStats, streamingView, fuzzyScore, bundleHtml, htmlReferences, appFileName, injectHead } from "./codeutil.js";
import { TEMPLATES, IDEAS, loadTemplate } from "./templates.js";
import { openPalette } from "./palette.js";
import { CONSOLE_SHIM, STORAGE_SHIM, PICK_SHIM, packApp, makeVersions, ago } from "./preview.js";
import { Hooks, installGuardrails, findSensitive, redact } from "./hooks.js";
import { getRules } from "./rulesui.js";
import { openStore } from "./db-client.js";
import { pickSkill, skillPrompt } from "./skills.js";
import { AI_SHIM, makeAiBridge, connectFrame } from "./aibridge.js";
import { parseTable, dataBrief, dataScript, looksLikeSheet, hideData, restoreData, withData } from "./datautil.js";
import { makeOntology, ontologyBrief } from "./ontology.js";
import { makeDataBridge } from "./aibridge.js";
const onto = makeOntology();
import { skills, openSkills, attachSlash } from "./skillsui.js";
import { mountAccount } from "./authui.js";
mountAccount(document.getElementById("account"));
window.svAppearance?.mount(document.getElementById("appearance"), { compact: true });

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
const saveFiles = () => {
  try { localStorage.setItem("sv.code.files", JSON.stringify(files)); localStorage.setItem("sv.code.active", active); if ($("#saved")) delete $("#saved").dataset.full; }
  catch { const s = $("#saved"); if (s) { s.textContent = "⚠️ Browser storage is full: download your files (⇩) and delete big ones"; s.dataset.full = "1"; } }
};
// Versions keep the app without a spreadsheet's rows (so big data apps still get versions); restoring puts today's rows back.
const saveVersion = (name, content, label) => versions.add(name, hideData(content).text, label);
const cur = () => files.find(f => f.name === active);

// ---------------- guardrails + history ----------------
let store = null, convId = null;
const hooks = new Hooks(e => store?.logEvent({ ...e, conversation_id: convId }).catch(() => {}));
installGuardrails(hooks, { actionClaims: false, rules: getRules });   // the editor has no task/note tools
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
// Follows ⚙ Appearance (System / Light / Dark), not just the device.
const dark = { get matches() { return window.svAppearance ? svAppearance.dark() : matchMedia("(prefers-color-scheme: dark)").matches; } };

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
  { key: "Mod-k", run: () => { showPanel("ai"); $("#ask").focus(); return true; } },
  { key: "Mod-i", run: () => { inlineEdit(); return true; } },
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
  if (u.selectionSet || u.docChanged) renderStatus();
  if (u.docChanged) { if (!$("#saved").dataset.full) $("#saved").textContent = "✓ Saved in this browser"; scheduleLive(); }
  if (u.selectionSet || u.focusChanged || u.geometryChanged || u.viewportChanged) requestAnimationFrame(placeSelTools);
});

const view = new EditorView({
  parent: $("#editor"),
  state: EditorState.create({ doc: cur().content, extensions: [
    basicSetup, ghostKeys, keymap.of([indentWithTab]), ghostField, onUpdate,
    langConf.of([]), themeConf.of(dark.matches ? oneDark : []), EditorView.lineWrapping,
  ] }),
});
window.svAppearance?.onChange(() => view.dispatch({ effects: themeConf.reconfigure(dark.matches ? oneDark : []) }));

function openFile(name) {
  active = name; saveFiles();
  view.setState(EditorState.create({ doc: cur().content, extensions: [
    basicSetup, ghostKeys, keymap.of([indentWithTab]), ghostField, onUpdate,
    langConf.of(LANG_EXT[langFor(name)]?.() ?? []), themeConf.of(dark.matches ? oneDark : []), EditorView.lineWrapping,
  ] }));
  renderFiles(); renderSelInfo(); renderStatus(); convId = null;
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
function setPill(t, title) {
  const p = $("#copilot"); p.dataset.state = t; p.title = title || "";
  $("#cpstat").textContent = !copilotOn() ? "Copilot off" : t === "…" ? "Copilot thinking…" : t === "!" ? "Copilot: error (hover the button)" : "Copilot ready";
}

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

async function ask(text, forced, extra = "") {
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
  const hidden = hideData(full);                          // a spreadsheet's rows stay out of the request
  if (hidden.text.length > MAX_FILE) { busy = false; $("#send").disabled = false; addMsg("ai", `This file is ${Math.round(hidden.text.length / 1000)} KB; the assistant handles files up to ${MAX_FILE / 1000} KB. Select a part of it instead.`); return; }
  const s = view.state.selection.main, selText = s.empty ? "" : view.state.sliceDoc(s.from, s.to);
  const fileSafe = safe(hidden.text), selSafe = safe(selText);
  const lang = langFor(f.name);
  const system = mode === "edit"
    ? `You are Sarvaikam Code, an expert pair programmer (like Codex). The user wants a change to their file.
Reply with: 1) one or two sentences saying what you changed, then 2) the COMPLETE updated file in ONE fenced \`\`\`${lang} block.
Keep everything that should not change exactly as it is (same style, same names). Never invent APIs. If secrets appear as [... redacted], keep those placeholders.`
    : `You are Sarvaikam Code, an expert pair programmer. Answer the question about the user's code concisely and concretely, referring to line numbers. Use short code blocks only when they help.`;
  const look = mode === "edit" && skill?.scope !== "build" ? styleOf(f.name) : null;   // keep the app's design style
  const systemFull = system + skillPrompt(skill) + skillPrompt(look);
  const user = `File: ${f.name} (${lang})\n\`\`\`${lang}\n${fileSafe.text}\n\`\`\`\n` +
    (selText ? `\nThe user selected lines ${view.state.doc.lineAt(s.from).number}–${view.state.doc.lineAt(s.to).number}:\n\`\`\`${lang}\n${selSafe.text}\n\`\`\`\n${mode === "edit" ? "Change only the selected part unless the instruction requires more, but still return the complete file.\n" : ""}` : "") +
    `\n${mode === "edit" ? "Instruction" : "Question"}: ${pre.value}${extra}`;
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
    const code = mode === "edit" ? restoreData(extractCode(raw), hidden.tag) : null;
    body.innerHTML = md(mode === "edit" ? post.value.trim() || "Here is the change:" : post.value);
    if (code != null && code !== full) body.append(diffView(full, code, pre.value));
    else if (mode === "edit") body.append(Object.assign(document.createElement("p"), { className: "muted", textContent: code == null ? "No code came back. Try rephrasing." : "No changes were needed." }));
    thread.push({ role: "user", content: `${mode === "edit" ? "Instruction" : "Question"} about ${f.name}: ${pre.value}` }, { role: "assistant", content: post.value.slice(0, 1500) });
    box.querySelector(".meta").textContent += `${skill ? `🧩 ${skill.name}${pk.how === "auto" ? " (auto)" : ""} · ` : ""}${look ? `${look.icon} ${look.name} style · ` : ""}${routeText(eng().lastRoute)} · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    await log(text, post.value, eng().lastRoute);
  } catch (e) {
    body.innerHTML = md(`**Error:** ${e.message || e}`);
    if (e.noKeys || /rejected the key|no credit/.test(e.message)) body.append(keyButton());
  } finally { body.classList.remove("cursor"); busy = false; $("#send").disabled = false; scrollAi(); }
}
let busy = false;

function diffView(before, after, label = "AI change") {
  const d = diffLines(before, after), { added, removed } = diffStats(d);
  const wrap = document.createElement("div"); wrap.className = "diff";
  wrap.innerHTML = `<div class="dhead"><span>${esc(active)} <b class="add">+${added}</b> <b class="del">−${removed}</b></span>
    <span><button class="apply">Apply</button> <button class="discard">Discard</button></span></div>
    <pre>${hunks(d).map(x => `<span class="l ${{ "+": "add", "-": "del", "…": "gap" }[x.op] || ""}">${x.op === "…" ? "  ⋯" : esc(x.op + " " + x.line)}</span>`).join("")}</pre>`;
  const name = active;
  wrap.querySelector(".apply").onclick = () => {
    if (active !== name) openFile(name);
    if (view.state.doc.toString() !== before && !confirm("The file changed since this suggestion. Apply anyway?")) return;
    saveVersion(name, view.state.doc.toString(), `Before “${label.split("\n")[0].slice(0, 70)}”`);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: after }, userEvent: "input.ai" });
    wrap.querySelector(".dhead span:last-child").innerHTML = `<span class="muted">Applied ✓ (Ctrl/⌘+Z to undo)</span>`;
    view.focus();
  };
  wrap.querySelector(".discard").onclick = () => { wrap.querySelector(".dhead span:last-child").innerHTML = `<span class="muted">Discarded</span>`; wrap.querySelector("pre").remove(); };
  if (autoApply()) queueMicrotask(() => wrap.querySelector(".apply").click());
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
  d.innerHTML = `${who === "me" && mode ? `<span class="tag">${{ edit: "change", ask: "ask", build: "build" }[mode]}</span>` : ""}<div class="body">${who === "me" ? esc(text) : md(text)}</div>${who === "ai" ? `<div class="meta"></div>` : ""}`;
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
// Apps in the preview can't touch this site's storage (the frame is sandboxed). They get their own
// localStorage stand-in, saved here under a per-file key, so a to-do app remembers its items.
const appKey = n => `sv.code.appdata:${n}`;
// The design style each built app uses, so later changes keep its look: {fileName: skillId}
const styleMap = () => { try { return JSON.parse(localStorage.getItem("sv.code.styles") || "{}"); } catch { return {}; } };
const setStyleOf = (name, id) => { const m = styleMap(); id ? (m[name] = id) : delete m[name]; localStorage.setItem("sv.code.styles", JSON.stringify(m)); };
const styleOf = name => { const id = styleMap()[name]; const s = id && skills.get(id); return s && s.enabled ? s : null; };
let previewName = null;
addEventListener("message", e => {
  if (!e.data?.sv || e.source !== $("#frame").contentWindow || e.data.ai || e.data.data) return;
  if ("picked" in e.data) return onPicked(e.data.picked);
  if (e.data.store) {
    const v = e.data.store, json = JSON.stringify(v ?? {});
    if (previewName && v && typeof v === "object" && json.length < 2e6 && Object.values(v).every(x => typeof x === "string")) localStorage.setItem(appKey(previewName), json);
    return;
  }
  out(e.data.level, e.data.text);
});
function previewTarget() {
  const lang = langFor(active);
  if (lang === "html") return cur();
  if (lang === "css" || lang === "javascript") return files.find(f => langFor(f.name) === "html" && htmlReferences(f.content, active)) || null;
  return null;
}
const savedData = name => { try { return JSON.parse(localStorage.getItem(appKey(name)) || "{}"); } catch { return {}; } };
const previewDoc = (f, { pick = true, ai = true } = {}) => injectHead(bundleHtml(f.content, files), CONSOLE_SHIM + STORAGE_SHIM(savedData(f.name)) + AI_SHIM(ai) + (pick ? PICK_SHIM : ""));
// Apps can call `await sarvaikam.ai(prompt)`: answered here with the user's own key, which the app never sees.
const aiBridge = makeAiBridge({
  engine: () => ready() ? eng() : null,
  check: async prompt => { const r = await hooks.run("pre_input", { value: prompt }); return r.blocked ? (r.reply || "A guardrail blocked this AI request.") : null; },
  onUse: () => out("log", `🤖 ${previewName || "The app"} asked the AI (${routeText({ provider: eng().candidates("chat")[0], model: modelFor(eng().candidates("chat")[0], keys.get(eng().candidates("chat")[0]), "chat") })})`),
});
// Apps can also use the knowledge graph (`sarvaikam.data`), after the user allows it once per app and type:
// a sandboxed app can still reach the internet, so a remixed app must not read it silently.
const dataPerm = () => { try { return JSON.parse(localStorage.getItem("sv.code.dataperm") || "{}"); } catch { return {}; } };
const dataBridge = makeDataBridge({
  onto, app: () => previewName || "app",
  allow: async (t, app) => {
    const p = dataPerm(); if (p[app]?.includes(t.id)) return true;
    const ok = confirm(`Let ${app} read and change your ${t.plural} (${onto.objects(t.id).length}) in your knowledge graph?\n\nOnly allow apps you trust: an app could send what it reads to a website.`);
    if (ok) { p[app] = [...new Set([...(p[app] || []), t.id])]; localStorage.setItem("sv.code.dataperm", JSON.stringify(p)); }
    return ok;
  },
  onUse: ({ op, type }) => { if (op !== "list") out("log", `🧠 ${previewName} ${op === "save" ? "saved" : "removed"} a ${type.name.toLowerCase()} in your knowledge graph`); },
});
connectFrame(() => $("#frame").contentWindow, { ai: aiBridge, data: dataBridge });
const versions = makeVersions();

async function run({ quiet = false } = {}) {
  const lang = langFor(active), code = view.state.doc.toString();
  $("#out").innerHTML = ""; $("#fixerr").hidden = true; lastError = "";
  if (!quiet) showPanel("output");
  const frame = $("#frame"), target = previewTarget();
  previewName = target?.name ?? null;
  if (target) {
    frame.hidden = false;
    frame.srcdoc = previewDoc(target);
    if (target !== cur()) out("log", `Previewing ${target.name} (it uses ${active}).`);
  } else if (lang === "javascript") {
    frame.hidden = true;
    frame.srcdoc = `<!doctype html>${CONSOLE_SHIM}<script type="module">${code.replace(/<\/script/gi, "<\\/script")}\n;parent.postMessage({sv:1,level:"done",text:"✓ finished"},"*")<\/script>`;
  } else if (lang === "css" || lang === "markdown") {
    frame.hidden = false;
    const page = lang === "css" ? `<style>${code}</style><h1>Heading</h1><p>Paragraph with <a href="#">a link</a>.</p><button>Button</button>` : `<body style="font-family:system-ui;padding:16px">${md(code)}</body>`;
    frame.srcdoc = injectHead(page, CONSOLE_SHIM);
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
  $("#files").innerHTML = files.map(f => `<div class="file ${f.name === active ? "on" : ""}" data-n="${esc(f.name)}" title="Double-click to rename"><span>${esc(f.name)}</span><button data-ren title="Rename">✎</button><button data-del title="Delete">×</button></div>`).join("");
  $("#files").querySelectorAll(".file").forEach(el => {
    el.onclick = e => { if (e.target.closest("button")) return; openFile(el.dataset.n); showPanel("code"); };
    el.ondblclick = () => renameFile(el.dataset.n);
    el.querySelector("[data-ren]").onclick = () => renameFile(el.dataset.n);
    el.querySelector("[data-del]").onclick = () => deleteFile(el.dataset.n);
  });
}
function deleteFile(name) {
  if (files.length === 1) return alert("Keep at least one file.");
  if (!confirm(`Delete ${name}?`)) return;
  files = files.filter(f => f.name !== name); localStorage.removeItem(appKey(name)); versions.remove(name); setStyleOf(name, null);
  if (active === name) active = files[0].name;
  saveFiles(); openFile(active);
}
function renameFile(old) {
  const n = prompt("Rename file (the extension sets the language):", old)?.trim();
  if (!n || n === old) return;
  const name = uniqueName(n), f = files.find(x => x.name === old);
  f.name = name;
  const re = new RegExp(`((?:src|href)=["'](?:\\./)?)${old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(["'?#])`, "g");
  for (const h of files) if (h !== f && langFor(h.name) === "html") h.content = h.content.replace(re, `$1${name}$2`);
  const data = localStorage.getItem(appKey(old)); if (data) { localStorage.setItem(appKey(name), data); localStorage.removeItem(appKey(old)); }
  versions.rename(old, name);
  const st = styleMap()[old]; if (st) { setStyleOf(name, st); setStyleOf(old, null); }
  if (active === old) active = name;
  saveFiles(); openFile(active);
}
function uniqueName(n) { let name = n, i = 2; while (files.some(f => f.name === name)) name = n.replace(/(\.[^.]+)?$/, `-${i++}$1`); return name; }

function refreshEngine() {
  const ready = new Set(keys.configured());
  $("#engine").innerHTML = [`<option value="auto">✨ Auto${ready.size ? ` (${ready.size} key${ready.size > 1 ? "s" : ""})` : ""}</option>`, ...PROVIDERS.filter(p => ready.has(p.id)).map(p => `<option value="${p.id}">${p.label}</option>`)].join("");
  $("#engine").value = where();
  engine = null;
  const first = eng().candidates("code")[0];
  $("#route").textContent = first ? `Code: ${byId(first).label.replace(/ \(.*\)$/, "")} · ${modelFor(first, keys.get(first), "code")}` : "No API key yet";
  $("#keys").textContent = ready.size ? `🔑 ${ready.size}` : "🔑 Add key";
}

function showPanel(p) { document.body.dataset.panel = p; document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.p === p)); if (p === "code") view.requestMeasure(); }

function newFile() {
  const n = prompt("File name (the extension sets the language: .html, .js, .py, .css, .md…):", "untitled.html"); if (!n) return;
  const name = uniqueName(n.trim()); files.push({ name, content: "" }); openFile(name); showPanel("code"); view.focus();
}
$("#new").onclick = newFile;
$("#gupload").onchange = e => { $("#gallery").close(); $("#upload").onchange(e); };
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
const renderCopilot = () => { $("#copilot").classList.toggle("on", copilotOn()); $("#copilot").textContent = copilotOn() ? "Copilot: on" : "Copilot: off"; setPill("✓", ""); };
$("#chips").onclick = e => { const b = e.target.closest("[data-a]"); if (b) { const [mode, text] = ACTIONS[b.dataset.a]; ask(text, mode); } };
$("#f").onsubmit = e => { e.preventDefault(); const v = $("#ask").value; $("#ask").value = ""; ask(v); };
$("#ask").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#f").requestSubmit(); } };
$("#tabs").onclick = e => { const b = e.target.closest("button[data-p]"); if (b) showPanel(b.dataset.p); };

// ---------------- status bar, live preview, auto-apply ----------------
function renderStatus() {
  const st = view.state, s = st.selection.main, line = st.doc.lineAt(s.head);
  $("#pos").textContent = `Ln ${line.number}, Col ${s.head - line.from + 1}${s.empty ? "" : ` (${s.to - s.from} selected)`}`;
  $("#lang").textContent = langFor(active);
}
const liveOn = () => localStorage.getItem("sv.code.live") !== "off";
const autoApply = () => localStorage.getItem("sv.code.autoapply") === "on";
let liveTimer = null, building = false;
function scheduleLive() {
  if (!liveOn() || building) return;
  if (!(["css", "markdown"].includes(langFor(active)) || previewTarget())) return;
  clearTimeout(liveTimer); liveTimer = setTimeout(() => run({ quiet: true }), 700);
}
const renderToggles = () => { $("#livebtn").classList.toggle("on", liveOn()); $("#livebtn").textContent = liveOn() ? "● Live preview" : "○ Live preview off"; $("#autoapply").checked = autoApply(); };
const toggle = (k, on) => { localStorage.setItem(k, on ? "on" : "off"); renderToggles(); };
$("#livebtn").onclick = () => { toggle("sv.code.live", !liveOn()); if (liveOn()) run({ quiet: true }); };
$("#autoapply").onchange = e => toggle("sv.code.autoapply", e.target.checked);
$("#bigger").onclick = () => document.querySelector("main").classList.toggle("big");

// ---------------- selection toolbar + inline edit (⌘I) ----------------
const selTools = document.createElement("div"); selTools.className = "seltools"; selTools.hidden = true;
selTools.innerHTML = `<button data-s="edit">✨ Edit <kbd>⌘I</kbd></button><button data-s="explain">💬 Explain</button><button data-s="fix">🛠 Fix</button><button data-s="tests">🧪 Tests</button>`;
document.body.append(selTools);
selTools.onmousedown = e => {
  e.preventDefault();
  const b = e.target.closest("[data-s]"); if (!b) return;
  selTools.hidden = true;
  if (b.dataset.s === "edit") return inlineEdit();
  const [mode, text] = ACTIONS[b.dataset.s]; showPanel("ai"); ask(text, mode);
};
function placeSelTools() {
  const s = view.state.selection.main;
  if (s.empty || !view.hasFocus || busy || !inline.hidden) { selTools.hidden = true; return; }
  const c = view.coordsAtPos(s.from), box = view.scrollDOM.getBoundingClientRect();
  if (!c || c.top < box.top || c.top > box.bottom) { selTools.hidden = true; return; }
  selTools.hidden = false;
  selTools.style.top = `${Math.max(box.top + 2, c.top - selTools.offsetHeight - 6)}px`;
  selTools.style.left = `${Math.max(4, Math.min(c.left, innerWidth - selTools.offsetWidth - 8))}px`;
}
view.scrollDOM.addEventListener("scroll", () => requestAnimationFrame(placeSelTools));

const inline = document.createElement("form"); inline.className = "inline"; inline.hidden = true;
inline.innerHTML = `<input aria-label="Describe the change"><button class="primary" title="Make the change">✨</button>`;
document.body.append(inline);
const inlineInput = inline.querySelector("input");
function inlineEdit() {
  inlineCtx = null;
  const st = view.state, s = st.selection.main;
  const a = st.doc.lineAt(s.from).number, b = st.doc.lineAt(s.to).number;
  inlineInput.placeholder = s.empty ? `Change ${active}: e.g. "add input validation"` : `Change lines ${a}–${b}: e.g. "handle errors"`;
  const c = view.coordsAtPos(s.to) || view.dom.getBoundingClientRect();
  inline.hidden = false; selTools.hidden = true;
  inline.style.top = `${Math.min(innerHeight - inline.offsetHeight - 8, (c.bottom ?? c.top) + 6)}px`;
  inline.style.left = `${Math.max(4, Math.min(c.left, innerWidth - inline.offsetWidth - 8))}px`;
  inlineInput.focus();
}
let inlineCtx = null;    // set when the user pointed at an element in the preview
inline.onsubmit = e => {
  e.preventDefault();
  const v = inlineInput.value.trim(), ctx = inlineCtx; inline.hidden = true; inlineInput.value = ""; inlineCtx = null;
  if (!ctx) view.focus();
  if (!v) return;
  if (!autoApply()) showPanel("ai");
  ctx ? ask(`🎯 ${ctx.label}: ${v}`, "edit", ctx.extra) : ask(v, "edit");
};
inlineInput.onkeydown = e => { if (e.key === "Escape") { inline.hidden = true; view.focus(); } };
inlineInput.onblur = () => setTimeout(() => { if (!inline.contains(document.activeElement)) inline.hidden = true; }, 150);

// ---------------- command palette (⌘⇧P) + quick open (⌘P) ----------------
const ACTION_LABELS = { explain: "Explain this code", fix: "Fix bugs", tests: "Write tests", docs: "Add docs and types", refactor: "Refactor", review: "Review like a senior engineer" };
function commands() {
  const t = previewTarget();
  return [
    { icon: "✨", label: "Build an app from a description", run: openGallery },
    { icon: "📦", label: "New from template…", run: openGallery },
    { icon: "＋", label: "New empty file", run: newFile },
    { icon: "▶", label: t ? `Preview ${t.name}` : `Run ${active}`, key: "⌘↵", run: () => run() },
    { icon: "✏️", label: "Edit with AI (inline)", key: "⌘I", run: inlineEdit },
    { icon: "💬", label: "Ask AI about this file", key: "⌘K", run: () => { showPanel("ai"); $("#ask").focus(); } },
    ...Object.entries(ACTIONS).map(([k, [mode, text]]) => ({ icon: "🤖", label: `AI: ${ACTION_LABELS[k]}`, run: () => { showPanel("ai"); ask(text, mode); } })),
    { icon: "🧩", label: "Skills…", run: () => openSkills({ scope: "code" }) },
    { icon: "🔑", label: "API keys…", run: () => openKeys({ changed: refreshEngine }) },
    { icon: "⏯", label: `Copilot suggestions: turn ${copilotOn() ? "off" : "on"}`, run: () => $("#copilot").click() },
    { icon: "●", label: `Live preview: turn ${liveOn() ? "off" : "on"}`, run: () => $("#livebtn").click() },
    { icon: "⚡", label: `Apply AI changes automatically: turn ${autoApply() ? "off" : "on"}`, run: () => toggle("sv.code.autoapply", !autoApply()) },
    { icon: "#", label: "Go to line…", hint: "type :42", run: () => setTimeout(() => openPalette(paletteSource, { value: ":" })) },
    { icon: "🕘", label: `Versions of ${active}…`, hint: "restore an earlier version", run: () => setTimeout(showVersions) },
    { icon: "✎", label: `Rename ${active}`, run: () => renameFile(active) },
    { icon: "🗑", label: `Delete ${active}`, run: () => deleteFile(active) },
    { icon: "⇩", label: `Download ${active}`, run: () => $("#download").click() },
    ...(t ? [
      { icon: "📤", label: `Export ${t.name} as one HTML file`, hint: "CSS and JS inlined", run: () => exportApp(t) },
      { icon: "↗", label: "Open the preview in a new tab", run: popout },
      { icon: "🔗", label: "Share a link to this app", hint: "no sign-up, works on phones", run: share },
      { icon: "🎯", label: "Point at part of the page and change it", run: startPick },
      ...buildStyles().map(st => ({ icon: st.icon, label: `Restyle ${t.name}: ${st.name}`, hint: styleOf(t.name)?.id === st.id ? "current style" : "design style", run: () => restyle(t, st) })),
      { icon: "🎨", label: "Create your own design style (brand)…", run: brandStyle },
      { icon: "🧹", label: `Clear data saved by ${t.name}`, run: () => { localStorage.removeItem(appKey(t.name)); run({ quiet: true }); } },
    ] : []),
    { icon: "⌨️", label: "Keyboard shortcuts", run: shortcuts },
    { icon: "←", label: "Back to chat", run: () => { location.href = "./"; } },
  ];
}
function paletteSource(q) {
  if (q.startsWith(":")) {
    const total = view.state.doc.lines, n = Math.min(parseInt(q.slice(1), 10) || 0, total);
    return [{ icon: "#", label: n ? `Go to line ${n}` : `Type a line number (1–${total})`, run: () => n && gotoLine(n) }];
  }
  const cmdOnly = q.startsWith(">"), qq = (cmdOnly ? q.slice(1) : q).trim();
  const fileItems = cmdOnly ? [] : files.map(f => ({ icon: "📄", label: f.name, hint: f.name === active ? "open" : langFor(f.name), run: () => { openFile(f.name); showPanel("code"); view.focus(); } }));
  const all = [...fileItems, ...commands()];
  return qq ? all.map(it => ({ it, s: fuzzyScore(qq, it.label) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s).map(x => x.it) : all;
}
function gotoLine(n) { const l = view.state.doc.line(n); showPanel("code"); view.dispatch({ selection: { anchor: l.from }, scrollIntoView: true }); view.focus(); }
const palette = (cmd = true) => openPalette(paletteSource, { value: cmd ? ">" : "", placeholder: cmd ? "Run a command…" : "Go to a file, or > for commands, : for a line" });
addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "p") { e.preventDefault(); palette(e.shiftKey); }
  else if (e.key === "F1") { e.preventDefault(); palette(true); }
}, true);
$("#cmd").onclick = () => palette(true);
function shortcuts() {
  showPanel("ai");
  addMsg("ai", `**Keyboard shortcuts** (Ctrl on Windows/Linux)
- **⌘⇧P** or F1: command palette · **⌘P**: go to file (\`:\` for a line)
- **⌘I**: edit the selection with AI · **⌘K**: ask the AI
- **Tab**: accept a Copilot suggestion · **Esc**: dismiss it
- **⌘↵**: run / preview · **⌘F**: find · **⌘⌥F**: replace · **⌘D**: select next match
- **⌘/**: comment · **⌥↑/↓**: move line · **⇧⌥↓**: copy line · **⌘Z**: undo (also undoes AI changes)`);
}

function exportApp(t) {
  const a = document.createElement("a");
  const html = bundleHtml(t.content, files);
  a.href = URL.createObjectURL(new Blob([/sarvaikam\.ai\b/.test(html) ? injectHead(html, AI_SHIM(false)) : html], { type: "text/html" }));
  a.download = t.name; a.click();
}
function popout() {
  const t = previewTarget(); if (!t) return out("warn", "Open an HTML page (or a file it uses) to preview it in a new tab.");
  const w = open("", "_blank"); if (!w) return alert("Allow pop-ups for this site to open the preview in a new tab.");
  w.document.write(`<!doctype html><title>${esc(t.name)} · preview</title><style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block}</style><iframe sandbox="allow-scripts allow-modals allow-forms"></iframe>`);
  w.document.close();
  w.document.querySelector("iframe").srcdoc = previewDoc(t, { ai: false });
  w.opener = null;
}
$("#popout").onclick = popout;

// ---------------- point & edit (🎯), share links (🔗), versions (🕘) ----------------
function startPick() {
  const t = previewTarget();
  if (!t) { showPanel("output"); return out("warn", "Open an HTML page (or a file it uses) to point at its parts."); }
  showPanel("output");
  run({ quiet: true });
  $("#frame").addEventListener("load", () => $("#frame").contentWindow?.postMessage({ svPick: true }, "*"), { once: true });
  $("#pick").classList.add("on");
  out("log", "🎯 Click any part of the page to change it (Esc cancels).");
}
function onPicked(p) {
  $("#pick").classList.remove("on");
  if (!p || typeof p !== "object") return;
  const t = previewTarget(); if (!t) return;
  if (active !== t.name) openFile(t.name);
  const tag = String(p.tag || "element").slice(0, 20), text = String(p.text || "").slice(0, 60), html = String(p.html || "").slice(0, 900), path = String(p.path || "").slice(0, 200);
  // Show where it is in the code.
  const open = html.slice(0, html.indexOf(">") + 1), at = open ? view.state.doc.toString().indexOf(open) : -1;
  view.dispatch({ selection: { anchor: at >= 0 ? at : view.state.selection.main.head }, scrollIntoView: true });
  const label = `<${tag}>${text ? ` “${text.length > 40 ? text.slice(0, 40) + "…" : text}”` : ""}`;
  inlineCtx = { label, extra: `\n\nThe user clicked this element in the running page (CSS path: ${path}):\n\`\`\`html\n${html}\n\`\`\`\nChange that element (and any CSS or JS it needs); leave the rest of the page as it is.` };
  inlineInput.placeholder = `Change ${label}: e.g. "make it bigger and green"`;
  const r = $("#frame").getBoundingClientRect();
  inline.hidden = false; selTools.hidden = true;
  inline.style.top = `${Math.max(8, Math.min(innerHeight - inline.offsetHeight - 8, r.top + 8))}px`;
  inline.style.left = `${Math.max(4, Math.min(r.left + 8, innerWidth - inline.offsetWidth - 8))}px`;
  inlineInput.focus();
}
$("#pick").onclick = () => $("#pick").classList.contains("on") ? ($("#frame").contentWindow?.postMessage({ svPick: false }, "*"), $("#pick").classList.remove("on")) : startPick();

async function share() {
  const t = previewTarget();
  showPanel("output");
  if (!t) return out("warn", "Open an HTML page (or a file it uses) to share it.");
  const html = bundleHtml(t.content, files);
  const hits = findSensitive(html).filter(h => SECRET_KINDS.test(h.kind));
  if (hits.length && !confirm(`${t.name} contains what looks like a ${hits[0].kind}. Anyone with the link can read the whole code. Share anyway?`)) return;
  const url = new URL(`play.html#z=${await packApp(html)}`, location.href).href;
  let copied = false; try { await navigator.clipboard.writeText(url); copied = true; } catch { /* show the link instead */ }
  out("done", `🔗 ${copied ? "Link copied" : "Link ready"} (${(url.length / 1024).toFixed(1)} KB). Whoever opens it sees ${t.name} running, and can remix it. The app is inside the link: nothing is uploaded.`);
  const a = Object.assign(document.createElement("a"), { href: url, target: "_blank", rel: "noopener", textContent: "Open the shared link ↗" });
  a.className = "o"; $("#out").append(a);
  if (url.length > 60000) out("warn", "This link is long, and some chat apps cut long links. If it doesn't open, use ⌘⇧P → Export as one HTML file instead.");
}
$("#share").onclick = share;

function showVersions(name = active) {
  const list = versions.list(name);
  openPalette(q => {
    if (!list.length) return [{ icon: "🕘", label: "No saved versions yet. One is saved before every AI change.", run() {} }];
    const items = list.map(v => ({ icon: "🕘", label: v.label, hint: `${ago(v.t)} · ${v.content.split("\n").length} lines`, run: () => restoreVersion(name, v) }));
    return q.trim() ? items.filter(i => fuzzyScore(q, i.label) >= 0) : items;
  }, { placeholder: `Versions of ${name}: pick one to restore` });
}
function restoreVersion(name, v) {
  if (active !== name) openFile(name);
  showPanel("code");
  const now = view.state.doc.toString();
  saveVersion(name, now, "Before restoring a version");
  const content = restoreData(v.content, hideData(now).tag);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content }, userEvent: "input.ai" });
  $("#saved").textContent = `🕘 Restored “${v.label.slice(0, 40)}” (${ago(v.t)}) · ⌘Z undoes`;
}
$("#vers").onclick = () => showVersions();

// ---------------- low-code: ✨ Build + templates ----------------
const BUILD_SYSTEM = `You are Sarvaikam Builder, an expert front-end engineer and product designer.
Build exactly what the user describes as ONE self-contained HTML file: semantic HTML, one <style> block, one <script> block.
- It must work by just opening the file: no build step, no frameworks, no external libraries, fonts or images unless the user asks (use emoji or inline SVG for icons; draw charts with <canvas> or SVG).
- Clean, modern design: CSS variables, generous spacing, rounded corners, a clear visual hierarchy, light and dark mode via prefers-color-scheme.
- Responsive down to 360px-wide phones; accessible (labels, focus states, good contrast, keyboard use).
- If the app holds user data, save it in localStorage and load it on start. Include realistic sample content (Indian context is fine: ₹, Indian names), never lorem ipsum.
- No alert()/prompt()/confirm(); show messages in the page. Handle empty and invalid input.
- Only if the app needs AI (generate, summarise, rewrite, classify, chat, quiz questions…): call \`const text = await sarvaikam.ai(prompt, { system })\` or \`const data = await sarvaikam.ai(prompt, { json: true })\` (returns parsed JSON; describe the exact shape in the prompt). It uses the user's own AI key, so never ask for a key or call any AI API directly. Show a loading state, disable the button while waiting, and show the error message (e.message) in the page if it fails.
Reply with ONE short sentence about what you built, then the complete file in ONE \`\`\`html block. Nothing after the block.`;
const FOLLOWUPS = ["Polish the design", "Add a dark mode toggle", "Make it work great on phones", "Add a way to export the data as CSV"];

function openGallery() {
  if (!$("#tgrid").childElementCount) {
    $("#ideas").innerHTML = IDEAS.map(i => `<button class="chip" type="button">${esc(i)}</button>`).join("");
    $("#tgrid").innerHTML = TEMPLATES.map(t => `<button class="tcard" type="button" data-t="${t.id}"><b>${t.icon} ${esc(t.name)}</b><span>${esc(t.desc)}</span></button>`).join("");
  }
  const c = ready() ? eng().candidates("code")[0] : null;
  $("#buildnote").textContent = c ? `Uses ${routeText({ provider: c, model: modelFor(c, keys.get(c), "code") })} · ⌘/Ctrl+Enter` : ready() ? "" : "Needs an API key (any provider). Templates work without one.";
  renderStyles();
  $("#gallery").showModal(); $("#idea").focus();
}
const buildStyles = () => skills.enabled("build").filter(s => s.scope === "build");
const chosenStyle = () => { const id = localStorage.getItem("sv.code.style"); return id ? buildStyles().find(s => s.id === id) || null : null; };
function renderStyles() {
  const cur = chosenStyle()?.id || "";
  $("#styles").innerHTML = `<span>Style:</span>` + [{ id: "", icon: "✨", name: "Any" }, ...buildStyles()].map(s =>
    `<button type="button" class="chip ${s.id === cur ? "on" : ""}" role="radio" aria-checked="${s.id === cur}" data-style="${esc(s.id)}" title="${esc(s.description || "Let the AI choose")}">${esc(s.icon)} ${esc(s.name)}</button>`).join("") +
    `<button type="button" class="chip add" data-brand title="Your colours, fonts and tone, used for every build">＋ Your brand</button>`;
}
$("#styles").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.hasAttribute("data-brand")) return brandStyle();
  b.dataset.style ? localStorage.setItem("sv.code.style", b.dataset.style) : localStorage.removeItem("sv.code.style");
  renderStyles();
};
function brandStyle() {
  openSkills({ scope: "build", changed: () => { if ($("#gallery").open) renderStyles(); },
    draft: { name: "My brand", icon: "🎨", scope: "build",
      description: "Design style: my brand's colours, fonts and tone of voice.",
      instructions: "Visual style: my brand.\n- Primary colour: #______ ; accent: #______ ; background: #______\n- Font: system-ui (or name a font)\n- Corner radius: __px; buttons: solid / outline\n- Tone of voice: friendly / formal / …\n- Logo text: ______" } });
}
async function restyle(t, st) {
  if (active !== t.name) openFile(t.name);
  setStyleOf(t.name, st.id); showPanel("ai");
  await ask(`Restyle this app in the "${st.name}" design style. Change only the look (CSS, colours, layout polish, labels as the style requires); keep every feature, the data and the localStorage keys working exactly as before.`, "edit");
}
$("#ideas").onclick = e => { const b = e.target.closest("button"); if (b) { $("#idea").value = b.textContent; $("#idea").focus(); } };
$("#tgrid").onclick = e => { const b = e.target.closest("[data-t]"); if (b) useTemplate(TEMPLATES.find(t => t.id === b.dataset.t)); };
$("#gobuild").onclick = () => build($("#idea").value);
attachSlash($("#idea"), "build");
$("#idea").onkeydown = e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) build($("#idea").value); };
$("#gclose").onclick = () => $("#gallery").close();

// 📷 Build from a picture: a screenshot, a hand-drawn sketch, a photo of a paper form.
let picture = null;                                       // data URL, shrunk to at most 1600px
async function shrinkImage(file, max = 1600) {
  if (!/^image\//.test(file.type)) throw new Error("That isn't a picture.");
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.88);
}
async function setPicture(file) {
  try { picture = file ? await shrinkImage(file) : null; }
  catch (e) { picture = null; $("#gimgnote").textContent = e.message; return; }
  $("#gthumb").hidden = !picture; if (picture) $("#gthumb img").src = picture;
  $("#gimgnote").textContent = picture ? "The picture goes to your AI provider. Add words to say what should differ." : "or paste / drop a screenshot or sketch";
  $("#idea").placeholder = picture ? "Optional: e.g. make it a working app that saves entries" : "e.g. An expense tracker with categories, monthly totals and a pie chart";
}
$("#gimg").onchange = e => { setPicture(e.target.files[0]); e.target.value = ""; };
$("#gimgx").onclick = () => setPicture(null);
$("#idea").addEventListener("paste", e => {
  const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith("image/"));
  if (f) { e.preventDefault(); return setPicture(f); }
  const t = e.clipboardData?.getData("text/plain") || "";
  if (looksLikeSheet(t)) { e.preventDefault(); setData(t, "pasted rows"); }
});
$("#gallery").addEventListener("dragover", e => { if ([...e.dataTransfer.items].some(i => i.kind === "file")) { e.preventDefault(); $("#gallery").classList.add("drop"); } });
$("#gallery").addEventListener("dragleave", e => { if (e.target === $("#gallery")) $("#gallery").classList.remove("drop"); });
$("#gallery").addEventListener("drop", e => {
  $("#gallery").classList.remove("drop");
  const fs = [...e.dataTransfer.files], img = fs.find(f => f.type.startsWith("image/")), sheet = fs.find(f => /\.(csv|tsv|txt|json)$/i.test(f.name));
  if (img || sheet) e.preventDefault();
  if (img) setPicture(img);
  if (sheet) sheet.text().then(t => setData(t, sheet.name));
});

// 📊 Build from a spreadsheet: only column names and a few rows go to the AI; all rows go into the file.
let table = null;                                         // {columns, rows, name}
function setData(text, name, preset = null) {
  try { table = preset ?? (text == null ? null : { ...parseTable(text, name), name }); if (table && !table.typeId) dataScript(table); }
  catch (e) { table = null; $("#gimgnote").textContent = `📊 ${e.message}`; }
  $("#gdatab").hidden = !table; $("#gkeepl").hidden = !table || !!table.typeId;
  if (table && !table.typeId) $("#gkeepas").value = name.replace(/\.\w+$/, "").replace(/[-_]+/g, " ").replace(/(ies)$/i, "y").replace(/s$/i, "").replace(/^pasted rows$/, "Record").slice(0, 30);
  if (table?.typeId) { const t = onto.type(table.typeId);
    $("#gdatab span").textContent = `🧠 ${t.plural} · ${table.rows.length} (live, shared with your other apps)`;
    $("#gimgnote").textContent = "The app reads and saves these through sarvaikam.data. Only the field names and 5 samples go to the AI.";
  } else if (table) {
    $("#gdatab span").textContent = `📊 ${name} · ${table.rows.length} rows × ${table.columns.length} columns`;
    $("#gimgnote").textContent = "Only the column names and 5 sample rows go to the AI. All rows are added to the app in your browser.";
    if (!$("#idea").value.trim()) $("#idea").placeholder = "Optional: e.g. a dashboard with monthly totals and a chart per category";
  }
}
$("#gdata").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (f) setData(await f.text(), f.name); };
/** 🧠 Build on a type from the knowledge graph. */
function setOntoType(tid) {
  const t = onto.type(tid); if (!t) return;
  setData(null, t.plural, { ...onto.table(tid), name: t.plural, typeId: tid });
}
$("#gonto").onclick = () => {
  const counts = {}; for (const o of onto.objects()) counts[o.type] = (counts[o.type] || 0) + 1;
  openPalette(q => onto.types().filter(t => !q || fuzzyScore(q, t.plural) >= 0).sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))
    .map(t => ({ icon: t.icon, label: t.plural, hint: `${counts[t.id] || 0} in your knowledge graph`, run: () => setOntoType(t.id) })),
    { placeholder: "Build on which kind of thing? (People, Projects, Customers…)" });
};
$("#gdatax").onclick = () => { setData(null); $("#gimgnote").textContent = "or paste / drop a screenshot, sketch or spreadsheet rows"; };

const SEE_SYSTEM = `You turn a picture of an app or web page into a precise build spec for a front-end developer who cannot see it.
The picture may be a screenshot, a design mock-up, a hand-drawn sketch or a photo of a paper form.
Write Markdown, no code:
1. **What it is**: one sentence, and whether it's a screenshot, mock-up or sketch.
2. **Layout**, top to bottom: every section, its arrangement (columns, cards, sidebar, table) and rough proportions.
3. **Text**: all visible text, word for word (transcribe handwriting; mark unreadable words with [?]).
4. **Controls and data**: every input, button, list, table or chart, with the sample values shown.
5. **Look**: colours as hex estimates, corner roundness, font feel, spacing, light or dark.
6. **Behaviour** the design implies (what buttons do, what gets saved or calculated).
For a sketch, describe the polished app it intends, not the pencil marks. If it shows a real company's sign-in, payment or account page, describe a generic version without that company's name or logo.`;

/** Step 1 of a picture build: a vision model writes a spec the code model can build from. */
async function readPicture(img, desc, body) {
  if (!eng().candidates("vision").length) throw new Error("None of your AI providers can read pictures (DeepSeek can't). Add a key for Claude, OpenAI, Gemini, Hugging Face or Groq, or describe the app in words.");
  body.innerHTML = md("📷 _Reading your picture…_");
  const stream = await eng().chat.completions.create({ task: "vision", max_tokens: 2000, temperature: 0.2, messages: [
    { role: "system", content: SEE_SYSTEM },
    { role: "user", content: [{ type: "text", text: desc ? `The user also says: ${desc}` : "Describe this for the developer." }, { type: "image_url", image_url: { url: img } }] },
  ] });
  let spec = "";
  for await (const c of stream) { spec += c.choices[0]?.delta?.content ?? ""; body.innerHTML = md(`📷 _Reading your picture…_\n\n${spec}`); scrollAi(); }
  spec = spec.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (spec.length < 40) throw new Error("The AI couldn't read the picture. Try a clearer or larger image, or describe the app in words.");
  return { spec, route: eng().lastRoute };
}
$("#gnew").onclick = () => { $("#gallery").close(); newFile(); };
$("#build").onclick = openGallery;

async function useTemplate(t) {
  try {
    const added = await loadTemplate(t, uniqueName);
    files.push(...added); $("#gallery").close();
    openFile(added[0].name); showPanel("code");
    addMsg("ai", `Started from the **${t.name}** template (${added.map(f => `\`${f.name}\``).join(", ")}). Edit the code and the preview updates, or ask for changes, e.g. “add a search box”.`);
    if (previewTarget()) run({ quiet: true });
  } catch (e) { alert(e.message); }
}

async function build(desc) {
  desc = String(desc).trim();
  const img = picture, tbl = table;
  if (!desc && !img && !tbl) return $("#idea").focus();
  if (busy) return;
  $("#gallery").close();
  if (!ready()) { showPanel("ai"); addMsg("ai", "Building an app needs an API key: any provider works, and the provider is detected from the key. Or start from a template (✨ Build → templates), which needs no key.").querySelector(".body").append(keyButton()); return; }
  const pk = pickSkill(desc, buildStyles(), { auto: false });   // "/playful a habit tracker"
  const look = pk.skill || chosenStyle();
  if (pk.skill) desc = pk.text || "A simple, useful app";
  const fallback = img ? "Build the app in this picture." : "Build a useful app for this data: a searchable, sortable table with totals, plus a chart.";
  const pre = await hooks.run("pre_input", { value: desc || fallback });
  const me = addMsg("me", (look ? `${look.icon} ${look.name} · ` : "") + (desc || fallback) + (tbl ? `\n📊 ${tbl.name} (${tbl.rows.length} rows × ${tbl.columns.length} columns)` : ""), "build");
  if (img) { const i = document.createElement("img"); i.className = "shot"; i.src = img; i.alt = "Attached picture"; me.querySelector(".body").append(i); }
  if (pre.blocked) { addMsg("ai", pre.reply || "I can't help with that."); return; }
  const name = uniqueName(desc ? appFileName(desc) : tbl ? appFileName(tbl.name.replace(/\.\w+$/, "") + " app") : "from-picture.html");
  // Spreadsheet + "keep it": rows go into the knowledge graph and the app uses them live, like 🧠 builds.
  let live = tbl?.typeId ? onto.type(tbl.typeId) : null;
  if (tbl && !live && $("#gkeep").checked && $("#gkeepas").value.trim()) {
    try { live = onto.importTable(tbl, $("#gkeepas").value.trim(), "import").type; } catch (e) { addMsg("ai", `Couldn't add the rows to your knowledge graph: ${e.message}`); }
  }
  if (live) { const p = dataPerm(); p[name] = [...new Set([...(p[name] || []), live.id])]; localStorage.setItem("sv.code.dataperm", JSON.stringify(p)); }   // you built it for this data
  const dataTag = tbl && !live ? dataScript(tbl) : null;
  files.push({ name, content: "" }); openFile(name); showPanel("code");
  busy = building = true; $("#send").disabled = true;
  const box = addMsg("ai", ""), body = box.querySelector(".body"); body.classList.add("cursor");
  const t0 = performance.now();
  let raw = "", lastPaint = 0;
  const paint = (final = false) => {
    let code = extractCode(raw); if (code == null) return;
    if (final && dataTag) code = withData(code, dataTag);                  // the user's rows, added here (never sent to the AI)
    const f = files.find(x => x.name === name); if (!f) return;
    if (active === name) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code }, selection: { anchor: code.length }, scrollIntoView: true, userEvent: "input.ai" });
    else { f.content = code; saveFiles(); }
  };
  let seen = null, specEl = "";
  try {
    if (img) {
      seen = await readPicture(img, desc ? pre.value : "", body);
      specEl = `<details class="spec"><summary>📷 What the AI saw${seen.route ? ` (${esc(routeText(seen.route))})` : ""}</summary>${md(seen.spec)}</details>`;
    }
    let request = seen
      ? `${desc ? pre.value : "Build the app shown in the user's picture."}\n\nThe user attached a picture. A colleague who can see it described it below. Recreate it faithfully as a working app: same layout, text and colours${look ? " (but follow the design style above where they conflict)" : ""}, with real behaviour behind every control.\n\n---\n${seen.spec}`
      : pre.value;
    if (live) request += `\n\n${ontologyBrief(live, onto.table(live.id))}`;
    else if (tbl) request += `\n\n${dataBrief(tbl, tbl.name)}`;
    const stream = await eng().chat.completions.create({ task: "code", max_tokens: 8192, temperature: 0.4, messages: [
      { role: "system", content: BUILD_SYSTEM + skillPrompt(look) }, { role: "user", content: request },
    ] });
    for await (const c of stream) {
      raw += c.choices[0]?.delta?.content ?? "";
      body.innerHTML = specEl + md(streamingView(raw)); scrollAi();
      if (performance.now() - lastPaint > 150) { lastPaint = performance.now(); paint(); }
    }
    raw = raw.replace(/<think>[\s\S]*?<\/think>/g, "");
    if (extractCode(raw) == null) throw new Error("No code came back. Try describing the app differently, or start from a template.");
    paint(true);
    saveVersion(name, files.find(x => x.name === name)?.content ?? extractCode(raw), `✨ Built: ${(desc || (tbl ? `from ${tbl.name}` : "from a picture")).slice(0, 70)}`);
    if (tbl && table === tbl) setData(null);
    setStyleOf(name, look?.id);
    const post = await hooks.run("post_output", { value: raw.replace(/```[\s\S]*?(```|$)/g, "").trim(), userText: desc, toolsRun: [] });
    body.innerHTML = specEl + md(`${post.value || "Here it is."}\n\nBuilt **${name}** and it's running in the preview. Ask for changes below, or try:`);
    const chips = document.createElement("div"); chips.className = "ideas";
    for (const f of FOLLOWUPS) { const b = document.createElement("button"); b.className = "chip"; b.textContent = f; b.onclick = () => ask(f, "edit"); chips.append(b); }
    body.append(chips);
    box.querySelector(".meta").textContent = `${look ? `${look.icon} ${look.name} style · ` : ""}${routeText(eng().lastRoute)} · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    thread.push({ role: "user", content: `Build: ${desc || "the app in my picture"}` }, { role: "assistant", content: `Built ${name}.` });
    if (img && picture === img) setPicture(null);           // keep it on failure so the user can retry
    building = false; run();
    await log(`Build: ${desc || "📷 from a picture"}`, post.value, eng().lastRoute);
  } catch (e) {
    body.innerHTML = specEl + md(`**Error:** ${e.message || e}`);
    if (e.noKeys || /rejected the key|no credit/.test(e.message)) body.append(keyButton());
    const f = files.find(x => x.name === name);
    if (f && !f.content.trim() && files.length > 1) { files = files.filter(x => x !== f); active = files[0].name; saveFiles(); openFile(active); }
  } finally { building = false; busy = false; $("#send").disabled = false; body.classList.remove("cursor"); scrollAi(); }
}

const firstVisit = !localStorage.getItem("sv.code.files");
renderCopilot(); renderToggles(); refreshEngine(); openFile(active); showPanel("code");
addMsg("ai", `**Sarvaikam Code**: AI pair programmer and app builder.
- **✨ Build**: describe an app in plain words and watch it get written and run, or start from a template.
- **Copilot**: type and pause; **Tab** accepts the grey suggestion.
- **⌘I**: select code and say what to change (or use the buttons that appear over a selection). You review a **diff** first, unless you tick *Apply AI changes automatically*.
- **Live preview** for HTML, CSS and Markdown; **▶ Run** for JavaScript and Python too.
- **⌘⇧P**: every command · **⌘P**: jump to a file · **/** for skills like \`/security-review\`.`);
if (!ready()) $("#msgs").lastElementChild.querySelector(".body").append(keyButton());
let remixed = false;
try {
  const imp = JSON.parse(localStorage.getItem("sv.code.import") || "null");
  localStorage.removeItem("sv.code.import");
  if (location.hash === "#remix" && imp?.content) {
    const name = uniqueName(String(imp.name || "shared-app.html").replace(/[^\w.-]/g, "-"));
    files.push({ name, content: String(imp.content).slice(0, 500000) }); openFile(name); remixed = true;
    addMsg("ai", `Opened **${name}** from a shared link. It's your own copy now: change anything, or ask the AI to.`);
    run({ quiet: true }); history.replaceState(null, "", location.pathname);
  }
} catch { /* nothing to import */ }
const ontoHash = location.hash.match(/^#onto=([\w-]+)/);
if (ontoHash) { history.replaceState(null, "", location.pathname); openGallery(); setOntoType(decodeURIComponent(ontoHash[1])); }
else if (!remixed && (location.hash === "#build" || firstVisit)) openGallery();
