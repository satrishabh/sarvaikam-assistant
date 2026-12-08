// "☁️ Sync with AIO" in Settings: an opt-in copy of this browser's data in the user's AIO workspace.
import { auth } from "./authui.js";
import { makeWorkspaceClient, syncAll, lastSync, syncOn, setSyncOn, DOCS } from "./workspace.js";

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const ago = t => { const s = (Date.now() - t) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t).toLocaleDateString(); };

/**
 * Mount into `el`. `extra` adds documents kept elsewhere (the chat page passes its SQLite chats);
 * `onPulled(results)` runs when changes from another browser were applied here.
 */
export function mountSync(el, { extra = {}, onPulled = () => {}, every = 3 * 60e3 } = {}) {
  const client = makeWorkspaceClient({ token: () => auth.accessToken() });
  let busy = false, msg = "", usage = null;
  const render = () => {
    if (!auth.user()) { el.innerHTML = `<span style="color:var(--muted)">Sign in (👤) to keep a copy of your chats, apps and knowledge graph in your AIO workspace. Without it everything stays in this browser.</span>`; return; }
    const t = lastSync();
    el.innerHTML = `<label><input type="checkbox" data-on ${syncOn() ? "checked" : ""}> ☁️ Keep a copy in my AIO workspace</label>
      ${syncOn() ? `<button class="link" data-now ${busy ? "disabled" : ""}>${busy ? "Syncing…" : "Sync now"}</button>` : ""}
      <div style="color:var(--muted);font-size:12px;margin-top:4px">${esc(msg || (syncOn() ? (t ? `Last synced ${ago(t)}` : "Not synced yet") : `Syncs ${[...Object.values(DOCS).map(d => d.label.toLowerCase()), ...Object.keys(extra)].join(", ")}. API keys never leave this browser.`))}${usage ? ` · ${mb(usage.usedBytes)} of ${mb(usage.limitBytes)}` : ""}</div>`;
    el.querySelector("[data-on]").onchange = e => { setSyncOn(e.target.checked); msg = ""; render(); if (e.target.checked) run(); };
    el.querySelector("[data-now]")?.addEventListener("click", () => run());
  };
  const run = async () => {
    if (busy || !syncOn() || !auth.user()) return;
    busy = true; msg = ""; render();
    try {
      const results = await syncAll(client, { extra });
      const pulled = Object.entries(results).filter(([, r]) => r.pulled.length);
      msg = pulled.length ? `Updated from AIO: ${pulled.map(([n]) => DOCS[n]?.label.toLowerCase() || n).join(", ")}` : "";
      usage = await client.summary().catch(() => usage);
      if (pulled.length) onPulled(results);
    } catch (e) { msg = `Sync didn't finish: ${e.message}`; }
    busy = false; render();
  };
  render();
  run();
  setInterval(run, every);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") run(); });
  return { run };
}
