// UI for skills: the "🧩 Skills" manager dialog and the "/" command suggestions in text boxes.
import { makeSkillStore, parseSkillMd, toSkillMd, lintSkill, slug, SCOPES } from "./skills.js";
import { esc } from "./md.js";

export const skills = makeSkillStore();

const CSS = `
dialog.skills { width: min(760px, 96vw); max-height: 90vh; padding: 0; border: 1px solid var(--line); border-radius: 14px; background: var(--bg); color: var(--ink); }
dialog.skills::backdrop { background: #0006; }
.skills header { position: sticky; top: 0; background: var(--panel); padding: 14px 18px; border-bottom: 1px solid var(--line); display: flex; gap: 8px; align-items: center; z-index: 1; flex-wrap: wrap; }
.skills header h2 { margin: 0; font-size: 17px; flex: 1; }
.skills .body { padding: 12px 18px 20px; }
.skills button, .skills label.btn { font: inherit; font-size: 13px; padding: 6px 11px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); cursor: pointer; }
.skills button.primary { background: var(--accent, #3a5ccc); color: #fff; border-color: transparent; }
.skills label.btn input { display: none; }
.skills .note { font-size: 12px; color: var(--muted); margin: 2px 0 10px; }
.skills .sk { display: grid; grid-template-columns: 28px 1fr auto; gap: 4px 10px; align-items: start; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); margin: 8px 0; }
.skills .sk.off { opacity: .55; }
.skills .ic { font-size: 18px; line-height: 1.4; }
.skills .nm { font-weight: 600; font-size: 14px; } .skills .nm code { font-weight: 400; font-size: 12px; color: var(--muted); margin-left: 6px; }
.skills .ds { font-size: 12.5px; color: var(--muted); grid-column: 2; }
.skills .act { display: flex; gap: 4px; grid-row: 1 / span 2; grid-column: 3; flex-wrap: wrap; justify-content: flex-end; max-width: 210px; }
.skills .act button { padding: 3px 8px; font-size: 12px; }
.skills .tag { font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--accent, #3a5ccc); margin-left: 6px; }
.skills form { display: grid; gap: 8px; }
.skills form label { font-size: 12.5px; color: var(--muted); display: grid; gap: 4px; }
.skills input, .skills select, .skills textarea { font: inherit; font-size: 13.5px; padding: 7px 9px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); }
.skills textarea { min-height: 70px; resize: vertical; } .skills textarea.big { min-height: 200px; font-family: ui-monospace, Menlo, monospace; font-size: 12.5px; }
.skills .row { display: flex; gap: 8px; } .skills .row > * { flex: 1; }
.skills .warn { color: #c92a2a; font-size: 12.5px; white-space: pre-line; }
.slashpop { position: fixed; z-index: 40; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 8px 28px #0002; padding: 4px; max-height: 260px; overflow: auto; min-width: 260px; }
.slashpop div { padding: 6px 10px; border-radius: 7px; cursor: pointer; font-size: 13px; }
.slashpop div.on, .slashpop div:hover { background: var(--soft, #eef1fb); }
.slashpop small { color: var(--muted); margin-left: 6px; }`;
let styled = false;
const style = () => { if (styled) return; const s = document.createElement("style"); s.textContent = CSS; document.head.append(s); styled = true; };

let dlg = null, onChange = () => {};
/** `draft`: open straight into the editor with a pre-filled new skill (e.g. "your brand" style). */
export function openSkills({ changed = () => {}, scope = null, draft = null } = {}) {
  style(); onChange = changed;
  if (!dlg) { dlg = document.createElement("dialog"); dlg.className = "skills"; document.body.append(dlg); dlg.addEventListener("close", () => onChange()); }
  draft ? edit(draft, scope) : list(scope); dlg.showModal();
}

function list(scope) {
  // The code editor also builds apps, so it lists design styles ("build") too.
  const all = skills.all().filter(s => !scope || s.scope === "both" || s.scope === scope || (scope === "code" && s.scope === "build"));
  dlg.innerHTML = `<header><h2>🧩 Skills</h2><button class="primary" data-new>＋ New skill</button>
      <label class="btn">⇪ Import SKILL.md<input type="file" accept=".md,.markdown,.txt" multiple></label><button data-close>Done</button></header>
    <div class="body">
      <label class="note"><input type="checkbox" data-auto ${skills.autoOn() ? "checked" : ""}> Auto-pick a skill when a request clearly matches its description.
        Or type <b>/</b> to choose one, e.g. <code>/email ask for a refund</code>.</label>
      <div class="note">Skills use the same <code>SKILL.md</code> format as Claude's Agent Skills (front matter with <code>name</code> and <code>description</code>, then instructions), so you can import and share them. Skills shape answers; they can't switch guardrails off.</div>
      ${all.map(s => `<div class="sk ${s.enabled ? "" : "off"}" data-id="${esc(s.id)}"><span class="ic">${esc(s.icon || "🧩")}</span>
        <span class="nm">${esc(s.name)}<code>/${esc(s.id)}</code><span class="tag">${esc(s.scope)}${s.builtin ? " · built-in" : ""}</span></span>
        <span class="act"><button data-tog>${s.enabled ? "Turn off" : "Turn on"}</button><button data-edit>Edit</button><button data-exp>Export</button>${s.builtin ? "" : "<button data-del>Delete</button>"}</span>
        <span class="ds">${esc(s.description)}</span></div>`).join("")}
    </div>`;
  dlg.querySelector("[data-close]").onclick = () => dlg.close();
  dlg.querySelector("[data-new]").onclick = () => edit({ name: "", description: "", instructions: "", icon: "🧩", scope: scope || "both" }, scope);
  dlg.querySelector("[data-auto]").onchange = e => { skills.setAuto(e.target.checked); onChange(); };
  dlg.querySelector("input[type=file]").onchange = async e => {
    const bad = [];
    for (const f of e.target.files) {
      const s = parseSkillMd(await f.text()); const problems = lintSkill(s);
      if (problems.length) { bad.push(`${f.name}: ${problems.join(" ")}`); continue; }
      s.id = skills.get(s.id) ? skills.uniqueId(s.id) : s.id; skills.save(s);
    }
    if (bad.length) alert("Not imported:\n" + bad.join("\n"));
    list(scope); onChange();
  };
  for (const row of dlg.querySelectorAll(".sk")) {
    const s = skills.get(row.dataset.id);
    row.querySelector("[data-tog]").onclick = () => { skills.setEnabled(s.id, !s.enabled); list(scope); onChange(); };
    row.querySelector("[data-edit]").onclick = () => edit(s, scope);
    row.querySelector("[data-exp]").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([toSkillMd(s)], { type: "text/markdown" })); a.download = `${s.id}.SKILL.md`; a.click(); };
    row.querySelector("[data-del]")?.addEventListener("click", () => { if (confirm(`Delete the skill “${s.name}”?`)) { skills.remove(s.id); list(scope); onChange(); } });
  }
}

function edit(s, scope) {
  const isNew = !s.id;
  dlg.innerHTML = `<header><h2>${isNew ? "New skill" : "Edit skill"}</h2><button data-back>Cancel</button><button class="primary" data-save>Save</button></header>
    <div class="body"><form>
      <div class="row"><label>Name<input name="name" value="${esc(s.name)}" placeholder="e.g. Release notes" required></label>
        <label style="flex:.3">Icon<input name="icon" value="${esc(s.icon || "🧩")}" maxlength="4"></label>
        <label style="flex:.6">Use in<select name="scope">${SCOPES.map(o => `<option ${o === (s.scope || "both") ? "selected" : ""}>${o}</option>`).join("")}</select></label></div>
      <label>When to use it (Auto matches requests against this)<textarea name="description" placeholder="e.g. Write release notes from a list of commits. Use when the user asks for release notes or a changelog.">${esc(s.description)}</textarea></label>
      <label>Instructions (Markdown)<textarea name="instructions" class="big" placeholder="Step-by-step instructions, output format, examples…">${esc(s.instructions)}</textarea></label>
      <div class="warn"></div>
      ${s.builtin ? `<div class="note">This is a built-in skill: saving keeps your version. <button type="button" data-reset>Restore original</button></div>` : ""}
    </form></div>`;
  dlg.querySelector("[data-back]").onclick = () => list(scope);
  dlg.querySelector("[data-reset]")?.addEventListener("click", () => { skills.remove(s.id); list(scope); onChange(); });
  dlg.querySelector("[data-save]").onclick = () => {
    const f = new FormData(dlg.querySelector("form"));
    const next = { ...s, name: f.get("name").trim(), icon: f.get("icon").trim() || "🧩", scope: f.get("scope"), description: f.get("description").trim(), instructions: f.get("instructions").trim() };
    const problems = lintSkill(next);
    if (problems.length) { dlg.querySelector(".warn").textContent = problems.join("\n"); return; }
    if (isNew) next.id = skills.uniqueId(slug(next.name));
    skills.save(next); list(scope); onChange();
  };
}

/** "/" suggestions in a textarea. Picking one inserts "/id ". */
export function attachSlash(textarea, scope) {
  style();
  const pop = document.createElement("div"); pop.className = "slashpop"; pop.hidden = true;
  (textarea.closest("dialog") || document.body).append(pop);   // inside a modal dialog, or the top layer hides it
  let items = [], idx = 0;
  const hide = () => { pop.hidden = true; items = []; };
  const pick = s => { textarea.value = `/${s.id} `; hide(); textarea.focus(); textarea.dispatchEvent(new Event("input")); };
  const show = () => {
    const m = textarea.value.match(/^\/([a-z0-9-]*)$/i);
    if (!m) return hide();
    items = skills.enabled(scope).filter(s => scope !== "build" || s.scope === "build").filter(s => s.id.startsWith(m[1].toLowerCase()) || s.name.toLowerCase().includes(m[1].toLowerCase()));
    if (!items.length) return hide();
    idx = Math.min(idx, items.length - 1);
    pop.innerHTML = items.map((s, i) => `<div class="${i === idx ? "on" : ""}" data-i="${i}">${esc(s.icon)} /${esc(s.id)}<small>${esc(s.name)}</small></div>`).join("");
    const r = textarea.getBoundingClientRect();
    pop.hidden = false;
    pop.style.left = `${r.left}px`;
    const above = r.top - pop.offsetHeight - 6;
    pop.style.top = `${above > 4 ? above : r.bottom + 6}px`;
  };
  pop.onmousedown = e => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); pick(items[+d.dataset.i]); } };
  textarea.addEventListener("input", () => { idx = 0; show(); });
  textarea.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== textarea) hide(); }, 150));
  // Capture on the parent so Enter picks a suggestion instead of sending the message.
  textarea.parentElement.addEventListener("keydown", e => {
    if (pop.hidden || e.target !== textarea) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { idx = (idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; show(); }
    else if (e.key === "Enter" || e.key === "Tab") pick(items[idx]);
    else if (e.key === "Escape") hide();
    else return;
    e.preventDefault(); e.stopPropagation();
  }, true);
}
