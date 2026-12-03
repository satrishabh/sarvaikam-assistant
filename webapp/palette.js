// A VS Code-style command palette / quick open.
import { esc } from "./md.js";

let box = null, input, list, items = [], idx = 0, source = () => [];
const close = () => { if (box) box.hidden = true; };

/** source(query) returns [{icon, label, hint, key, run}] already filtered and ranked. */
export function openPalette(src, { value = "", placeholder = "Type a command or file name…" } = {}) {
  source = src;
  if (!box) {
    box = document.createElement("div"); box.className = "palette"; box.hidden = true;
    box.innerHTML = `<div class="pbox" role="dialog" aria-label="Command palette"><input aria-label="Command" autocomplete="off" spellcheck="false"><div class="plist" role="listbox"></div></div>`;
    document.body.append(box);
    input = box.querySelector("input"); list = box.querySelector(".plist");
    box.onmousedown = e => { if (e.target === box) { e.preventDefault(); close(); } };
    input.oninput = () => { idx = 0; render(); };
    input.onkeydown = e => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); idx = (idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % Math.max(items.length, 1); render(); }
      else if (e.key === "Enter") { e.preventDefault(); choose(items[idx]); }
      else if (e.key === "Escape") { e.preventDefault(); close(); }
    };
    list.onmousedown = e => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); choose(items[+d.dataset.i]); } };
  }
  input.placeholder = placeholder; input.value = value; idx = 0;
  box.hidden = false; render(); input.focus(); input.setSelectionRange(value.length, value.length);
}
function choose(it) { if (!it) return; close(); it.run(); }
function render() {
  items = source(input.value).slice(0, 60);
  list.innerHTML = items.length ? items.map((it, i) => `<div class="pi ${i === idx ? "on" : ""}" data-i="${i}" role="option"><span class="pic">${esc(it.icon || "›")}</span><span class="plabel">${esc(it.label)}</span>${it.hint ? `<span class="phint">${esc(it.hint)}</span>` : ""}${it.key ? `<kbd>${esc(it.key)}</kbd>` : ""}</div>`).join("")
    : `<div class="pempty">No matches</div>`;
  list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
}
export const paletteOpen = () => box && !box.hidden;
