// "🛡 Your rules" in Settings: the user's own block/hide lists (see parseRules in hooks.js). Kept in this browser.
import { parseRules } from "./hooks.js";

const KEY = "sv.rules";
const EXAMPLE = "# One rule per line. Examples:\n# block: project titan\n# hide: Acme Corp\n# hide: /EMP-\\d+/\n";
let cache = { text: null, rules: null };

/** The current rules, parsed once per change. */
export function getRules() {
  const text = localStorage.getItem(KEY) ?? "";
  if (cache.text !== text) cache = { text, rules: parseRules(text) };
  return cache.rules;
}

export function mountRules(el) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  el.innerHTML = `<div style="color:var(--muted);font-size:12px;margin-bottom:4px"><b>block:</b> refuses messages that mention it.
    <b>hide:</b> replaces it with [hidden] before any AI or your history sees it. Your own hooks: they run with the built-in guardrails on every message, in chat and in the code editor.</div>
    <textarea data-rules rows="4" style="width:100%;font:12px ui-monospace,Menlo,monospace" placeholder="${esc(EXAMPLE)}" spellcheck="false">${esc(localStorage.getItem(KEY) ?? "")}</textarea>
    <button class="link" data-save>Save rules</button> <span data-msg style="color:var(--muted);font-size:12px"></span>`;
  const box = el.querySelector("[data-rules]"), msg = el.querySelector("[data-msg]");
  el.querySelector("[data-save]").onclick = () => {
    const r = parseRules(box.value);
    if (r.errors.length) { msg.textContent = r.errors.join(" · "); return; }
    localStorage.setItem(KEY, box.value);
    msg.textContent = `Saved: ${r.block.length} block, ${r.hide.length} hide.`;
  };
}
