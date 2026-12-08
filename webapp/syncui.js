// "☁️ Sync with AIO" in Settings: an opt-in copy of this browser's data in the user's AIO workspace.
import { auth } from "./authui.js";
import { makeWorkspaceClient, syncAll, lastSync, syncOn, setSyncOn, setConsent, eraseAio, DOCS } from "./workspace.js";

export const SYNC_NOTICE = "Keep a copy in your AIO workspace?\n\nShared: your chats, memory, tasks, notes, skills, knowledge graph, the apps you built and appearance settings. Never your API keys.\nWhere: your private workspace on the AIO platform (app.sarvaikam.com).\nWhy: so your work follows you to other browsers.\nKept: until you delete it (Settings → Your data).\n\nYou can turn this off at any time. Details: Privacy notice.";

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
    el.innerHTML = `<label><input type="checkbox" data-on ${syncOn() ? "checked" : ""}> ☁️ Keep a copy in my AIO workspace</label> <a href="./privacy.html" style="font-size:12px">What's shared?</a>
      ${syncOn() ? `<button class="link" data-now ${busy ? "disabled" : ""}>${busy ? "Syncing…" : "Sync now"}</button>` : ""}
      <div style="color:var(--muted);font-size:12px;margin-top:4px">${esc(msg || (syncOn() ? (t ? `Last synced ${ago(t)}` : "Not synced yet") : `Syncs ${[...Object.values(DOCS).map(d => d.label.toLowerCase()), ...Object.keys(extra)].join(", ")}. API keys never leave this browser.`))}${usage ? ` · ${mb(usage.usedBytes)} of ${mb(usage.limitBytes)}` : ""}</div>`;
    el.querySelector("[data-on]").onchange = async e => {
      if (e.target.checked) {
        if (!confirm(SYNC_NOTICE)) { e.target.checked = false; return; }
        setConsent("sync", true); setSyncOn(true); msg = ""; render(); run();
      } else {
        setSyncOn(false); setConsent("sync", false); msg = "Sync is off.";
        if (confirm("Sync is off. Also delete the copy already on AIO? (This browser keeps its data.)")) {
          try { const gone = await eraseAio(client); msg = `Sync is off and the AIO copy is deleted (${gone.length} documents).`; usage = null; }
          catch (err) { msg = `Sync is off, but deleting the AIO copy didn't finish: ${err.message}`; }
        }
        render();
      }
    };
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
  return { run, client };
}
