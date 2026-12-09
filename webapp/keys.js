// "🔑 API keys" dialog shared by the chat and the code editor: paste any key (the provider is
// detected), set models per task, test, and order providers for Auto.
import { PROVIDERS, byId, detectProvider, makeKeyStore, listModels, modelFor, coolingDown, clearCooldown, aioUsage } from "./providers.js";

export const keys = makeKeyStore();
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const TASKS = [["chat", "Chat"], ["code", "Code"], ["fast", "Autocomplete"]];

const CSS = `
dialog.keys { width: min(760px, 96vw); max-height: 90vh; padding: 0; border: 1px solid var(--line); border-radius: 14px; background: var(--bg); color: var(--ink); }
dialog.keys::backdrop { background: #0006; }
.keys header { position: sticky; top: 0; background: var(--panel); padding: 14px 18px; border-bottom: 1px solid var(--line); display: flex; gap: 10px; align-items: center; z-index: 1; }
.keys header h2 { margin: 0; font-size: 17px; flex: 1; }
.keys .body { padding: 14px 18px 20px; }
.keys .paste { display: flex; gap: 8px; margin-bottom: 6px; }
.keys input, .keys select { font: inherit; font-size: 13px; padding: 7px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); min-width: 0; }
.keys .paste input { flex: 1; }
.keys button { font: inherit; font-size: 13px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); cursor: pointer; }
.keys button.primary { background: var(--accent, #3b5bdb); color: #fff; border-color: transparent; }
.keys .note { font-size: 12px; color: var(--muted); margin: 4px 0 12px; }
.keys .prov { border: 1px solid var(--line); border-radius: 10px; margin: 8px 0; background: var(--panel); }
.keys .prov > summary { display: flex; align-items: center; gap: 8px; padding: 10px 12px; cursor: pointer; list-style: none; }
.keys .prov > summary::-webkit-details-marker { display: none; }
.keys .prov .name { flex: 1; font-weight: 600; font-size: 14px; }
.keys .dot { width: 9px; height: 9px; border-radius: 50%; background: #bbb; flex: none; }
.keys .dot.on { background: #2f9e44; } .keys .dot.warn { background: #f08c00; }
.keys .status { font-size: 12px; color: var(--muted); }
.keys .grid { display: grid; grid-template-columns: 110px 1fr; gap: 8px 10px; padding: 0 12px 12px; align-items: center; font-size: 13px; }
.keys .row { display: flex; gap: 6px; flex-wrap: wrap; padding: 0 12px 12px; }
.keys .mv { padding: 2px 7px; font-size: 12px; }
.keys .msg { font-size: 12.5px; padding: 0 12px 10px; white-space: pre-wrap; }
.keys .msg.err { color: #c92a2a; } .keys .msg.ok { color: #2f9e44; }
@media (max-width: 560px) { .keys .grid { grid-template-columns: 1fr; } }`;

let dlg = null, onChange = () => {};

export function keyCount() { return keys.configured().length; }

/** Open the dialog. `focus` = provider id to expand. `changed` runs after any save. */
export function openKeys({ focus = null, changed = () => {} } = {}) {
  onChange = changed;
  if (!dlg) {
    const st = document.createElement("style"); st.textContent = CSS; document.head.append(st);
    dlg = document.createElement("dialog"); dlg.className = "keys"; document.body.append(dlg);
    dlg.addEventListener("close", () => onChange());
  }
  render(focus);
  dlg.showModal();
}

function render(focus) {
  const ready = new Set(keys.configured());
  const order = keys.order("chat");
  const list = [...PROVIDERS].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  dlg.innerHTML = `<header><h2>🔑 API keys</h2><button data-close>Done</button></header><div class="body">
    <div class="paste"><input id="k-any" type="password" placeholder="Paste any API key: the provider is detected" autocomplete="off" spellcheck="false"><button class="primary" id="k-add">Add</button></div>
    <div class="note">Keys stay in <b>this browser only</b> (localStorage) and are sent only to that provider. Auto tries providers top to bottom
      and skips one for a while if its key is rejected, out of credit or rate-limited.
      ${keys.customOrder() ? `Using your order · <button class="link" id="k-reset">reset to smart order</button>` : "Smart order: best provider per task (chat, code, autocomplete). Use ↑↓ to set your own."}</div>
    ${list.map(p => card(p, ready.has(p.id), focus === p.id)).join("")}
  </div>`;
  dlg.querySelector("[data-close]").onclick = () => dlg.close();
  dlg.querySelector("#k-reset")?.addEventListener("click", () => { keys.resetOrder(); render(); });
  const add = dlg.querySelector("#k-add"), any = dlg.querySelector("#k-any");
  const doAdd = async () => {
    const v = any.value.trim(); if (!v) return;
    const id = detectProvider(v);
    if (!id) { any.value = ""; any.placeholder = "Couldn't tell which provider that key is for: paste it in the right card below"; return; }
    keys.set(id, { key: v }); any.value = "";
    render(id); test(id); onChange();
  };
  add.onclick = doAdd; any.onkeydown = e => { if (e.key === "Enter") doAdd(); };
  for (const el of dlg.querySelectorAll(".prov")) wire(el);
}

function card(p, isReady, open) {
  if (p.keyless) {
    const cool = coolingDown(p.id), dot = isReady ? (cool ? "warn" : "on") : "";
    const status = isReady ? (cool ? `paused (${cool.why}) until ${new Date(cool.until).toLocaleTimeString()}` : "ready") : "sign in to use";
    return `<details class="prov" data-id="${p.id}" ${open ? "open" : ""}><summary><span class="dot ${dot}"></span><span class="name">${esc(p.label)}</span>
      <span class="status">${status}</span><button class="mv" data-mv="-1" title="Higher priority">↑</button><button class="mv" data-mv="1" title="Lower priority">↓</button></summary>
    <div class="msg"></div>
    <div class="row">${isReady ? `<button data-test>Check allowance</button>` : ""}<span class="status" style="align-self:center">${esc(p.steps)}</span></div>
  </details>`;
  }
  const cfg = keys.get(p.id) || {}, cool = coolingDown(p.id);
  const dot = isReady ? (cool ? "warn" : "on") : "";
  const status = isReady ? (cool ? `paused (${cool.why}) until ${new Date(cool.until).toLocaleTimeString()}` : "ready") : cfg.key ? "needs details" : "not set";
  const opts = [...new Set([...(cfg.listed || []), ...(p.models || [])])];
  return `<details class="prov" data-id="${p.id}" ${open ? "open" : ""}><summary><span class="dot ${dot}"></span><span class="name">${esc(p.label)}</span>
      <span class="status">${status}</span><button class="mv" data-mv="-1" title="Higher priority">↑</button><button class="mv" data-mv="1" title="Lower priority">↓</button></summary>
    <div class="grid">
      <label>Key</label><input data-f="key" type="password" value="${esc(cfg.key)}" placeholder="${esc(p.hint)}" autocomplete="off" spellcheck="false">
      ${(p.fields || []).map(f => `<label>${esc(f.label)}</label><input data-f="${f.k}" value="${esc(cfg[f.k])}" placeholder="${esc(f.ph)}" spellcheck="false">`).join("")}
      ${TASKS.map(([t, l]) => `<label>${l} model</label><input data-m="${t}" list="dl-${p.id}" value="${esc(cfg.models?.[t] || "")}" placeholder="${esc(p.id === "azure" ? "deployment name" : (modelFor(p.id, cfg, t) || "model id") + " (auto)")}" spellcheck="false">`).join("")}
      <datalist id="dl-${p.id}">${opts.map(m => `<option value="${esc(m)}">`).join("")}</datalist>
    </div>
    <div class="msg"></div>
    <div class="row">${p.keyUrl ? `<a href="${p.keyUrl}" target="_blank" rel="noopener"><button type="button">Get a key ↗</button></a>` : ""}
      <button data-test>Test</button>${cfg.key || cfg.base ? `<button data-rm>Remove</button>` : ""}<span class="status" style="align-self:center">${esc(p.steps)}</span></div>
  </details>`;
}

function wire(el) {
  const id = el.dataset.id;
  const save = () => {
    const patch = { models: {} };
    el.querySelectorAll("[data-f]").forEach(i => patch[i.dataset.f] = i.value.trim());
    el.querySelectorAll("[data-m]").forEach(i => { if (i.value.trim()) patch.models[i.dataset.m] = i.value.trim(); });
    keys.set(id, patch); onChange();
  };
  el.querySelectorAll("input").forEach(i => i.onchange = save);
  el.querySelector("[data-test]")?.addEventListener("click", e => { e.preventDefault(); if (!byId(id).keyless) save(); test(id); });
  el.querySelector("[data-rm]")?.addEventListener("click", e => { e.preventDefault(); keys.remove(id); clearCooldown(id); render(); onChange(); });
  el.querySelectorAll("[data-mv]").forEach(b => b.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    const o = keys.order("chat"), i = o.indexOf(id), j = i + +b.dataset.mv;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j], o[i]]; keys.setOrder(o); render(id);
  });
}

/** Check a key without spending tokens (lists models where the provider allows it). */
export async function test(id) {
  const el = dlg?.querySelector(`.prov[data-id="${id}"] .msg`);
  const say = (t, cls) => { if (el) { el.textContent = t; el.className = "msg " + cls; } };
  if (byId(id).keyless) {
    say("Checking…", "");
    try {
      const u = await aioUsage();
      if (!u.enabled) return say("✗ Sarvaikam AI isn't turned on for AIO yet.", "err");
      const when = new Date(u.resetsAt), soon = when - Date.now() < 86400e3;
      say(`✓ ${u.remaining.toLocaleString()} of ${u.limit.toLocaleString()} tokens left ${u.period === "week" ? "this week" : u.period === "day" ? "today" : `in this ${String(u.period).replace("h", "-hour")} window`} (frees up ${soon ? "at " + when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "on " + when.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}).`, "ok");
    } catch (e) { say("✗ " + (e.message || e), "err"); }
    return;
  }
  const cfg = keys.get(id);
  if (!cfg) return;
  say("Checking…", "");
  try {
    const ids = await listModels(id, cfg);
    keys.set(id, { listed: ids.slice(0, 400) });
    const p = byId(id);
    const note = p.kind === "bedrock" || id === "azure" ? "Saved. (This provider is checked on first use.)" : `✓ Key works: ${ids.length} models available.`;
    say(`${note} Using ${modelFor(id, keys.get(id), "chat") || "(set a model)"} for chat.`, "ok");
    onChange();
  } catch (e) { say("✗ " + (e.message || e), "err"); }
}
