// 🧠 Knowledge graph page: browse and edit the user's ontology (types, objects, links).
import { makeOntology } from "./ontology.js";
import { parseTable } from "./datautil.js";

const onto = makeOntology();
window.svAppearance?.mount(document.getElementById("appearance"), { compact: true });
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let typeId = null, selected = null, mode = "table", sortBy = null, sortDir = 1;

// Pairs the user said are different stay dismissed.
const NOTDUP = "sv.onto.notdup";
const pairKey = (x, y) => [x, y].sort().join("|");
const notDup = () => { try { return new Set(JSON.parse(localStorage.getItem(NOTDUP) || "[]")); } catch { return new Set(); } };
const dismiss = (x, y) => { const s = notDup(); s.add(pairKey(x, y)); localStorage.setItem(NOTDUP, JSON.stringify([...s].slice(-2000))); };
const dupes = opts => { const s = notDup(); return onto.duplicates({ limit: 200, ...opts }).filter(p => !s.has(pairKey(p.a.id, p.b.id))); };
const brief = o => Object.entries(o.props).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(" · ") || "no details";
function mergeInto(keep, drop) {
  if (!confirm(`Merge “${drop.name}” into “${keep.name}”?\n\n“${keep.name}” keeps its details and gains any that are missing, plus all links. “${drop.name}” becomes another name for it.`)) return false;
  try { onto.merge(keep.id, drop.id); } catch (e) { alert(e.message); return false; }
  if (selected === drop.id) selected = keep.id;
  return true;
}

const typeLabel = t => `${t.icon} ${t.plural || t.name}`;
const when = t => new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const srcText = s => s.startsWith("chat:") ? "a chat" : s.startsWith("app:") ? `the app ${s.slice(4)}` : s === "import" ? "an import" : s === "manual" ? "you" : s;

function renderTypes() {
  const counts = {}; for (const o of onto.objects()) counts[o.type] = (counts[o.type] || 0) + 1;
  const types = onto.types().sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0) || a.name.localeCompare(b.name));
  $("#types").innerHTML = `<button data-t="" class="${typeId ? "" : "on"}"><span>🌐 Everything</span><small>${onto.stats().objects}</small></button>` +
    types.map(t => `<button data-t="${esc(t.id)}" class="${t.id === typeId ? "on" : ""}"><span>${esc(typeLabel(t))}</span><small>${counts[t.id] || 0}</small></button>`).join("");
}
$("#types").onclick = e => { const b = e.target.closest("[data-t]"); if (!b) return; typeId = b.dataset.t || null; sortBy = null; render(); };

function rows() {
  const q = $("#q").value.trim();
  let list = q ? onto.search(q, { limit: 500, type: typeId }) : onto.objects(typeId || undefined);
  if (sortBy) list = [...list].sort((a, b) => { const va = sortBy === "name" ? a.name : a.props[sortBy] ?? "", vb = sortBy === "name" ? b.name : b.props[sortBy] ?? "";
    return (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "en-IN", { numeric: true })) * sortDir; });
  return list;
}

function renderTable() {
  if (mode === "dups") return renderDupes();
  const t = typeId && onto.type(typeId), list = rows(), dupCount = dupes({ type: typeId }).length;
  const cols = t ? t.fields.map(f => f.name).slice(0, 8) : [];
  $("#main").innerHTML = `<div class="bar"><b class="grow">${t ? esc(typeLabel(t)) : "🌐 Everything"} <span class="note">${list.length}</span></b>
      ${dupCount ? `<button id="dups" title="Things that look like the same one, added twice">🔀 ${dupCount} possible duplicate${dupCount > 1 ? "s" : ""}</button>` : ""}
      ${t ? `<button id="buildapp" title="Open the app builder with these ${esc(t.plural)} as the data">✨ Build an app from ${esc(t.plural)}</button>${t.builtin ? "" : `<button id="deltype" class="danger">Delete type</button>`}` : ""}</div>` +
    (list.length ? `<table><thead><tr><th data-s="name">Name</th>${t ? cols.map(c => `<th data-s="${esc(c)}">${esc(c)}</th>`).join("") : "<th>Type</th><th>Details</th>"}<th>Links</th></tr></thead><tbody>${
      list.map(o => { const ty = onto.type(o.type), n = onto.neighbours(o.id).length;
        return `<tr data-id="${esc(o.id)}" class="${o.id === selected ? "on" : ""}"><td><b>${esc(o.name)}</b></td>${t
          ? cols.map(c => `<td class="${typeof o.props[c] === "number" ? "num" : ""}">${esc(typeof o.props[c] === "number" ? o.props[c].toLocaleString("en-IN") : o.props[c] ?? "")}</td>`).join("")
          : `<td>${esc(ty ? typeLabel(ty) : o.type)}</td><td class="note">${esc(Object.entries(o.props).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(" · "))}</td>`}<td class="num">${n || ""}</td></tr>`; }).join("")
    }</tbody></table>` : `<div class="empty">${$("#q").value ? "Nothing matches." : t ? `No ${esc(t.plural.toLowerCase())} yet. Press ＋ Add, import a spreadsheet, or mention them in a chat.` : "Nothing here yet. Chat about the people and projects in your life, import a spreadsheet, or press ＋ Add."}</div>`);
  $("#main thead")?.addEventListener("click", e => { const th = e.target.closest("[data-s]"); if (!th) return; sortDir = sortBy === th.dataset.s ? -sortDir : 1; sortBy = th.dataset.s; renderTable(); });
  $("#main tbody")?.addEventListener("click", e => { const tr = e.target.closest("[data-id]"); if (tr) select(tr.dataset.id); });
  $("#dups")?.addEventListener("click", () => { mode = "dups"; render(); });
  $("#buildapp")?.addEventListener("click", () => { location.href = `./code.html#onto=${encodeURIComponent(typeId)}`; });
  $("#deltype")?.addEventListener("click", () => { if (confirm(`Delete the type “${t.name}” and all ${list.length} of its objects?`)) { onto.removeType(t.id); typeId = null; render(); } });
}

function renderDupes() {
  const list = dupes({ type: typeId });
  $("#main").innerHTML = `<div class="bar"><b class="grow">🔀 Possible duplicates <span class="note">${list.length}</span></b><button id="back">← Back</button></div>
    ${list.length ? `<p class="note">Chats sometimes add the same person or thing twice (“Asha” and “Asha Rao”). Merging keeps one, with every detail and link.</p>` + list.map((p, i) => {
      const ty = onto.type(p.a.type);
      return `<div class="dup" data-i="${i}"><span class="note">${esc(ty?.icon ?? "")} ${esc(p.why)}</span>
        <div class="pair"><div><b>${esc(p.a.name)}</b><div class="note">${esc(brief(p.a))}</div></div><div><b>${esc(p.b.name)}</b><div class="note">${esc(brief(p.b))}</div></div></div>
        <div class="row"><button data-k="a">Keep “${esc(p.a.name)}”</button><button data-k="b">Keep “${esc(p.b.name)}”</button><button data-k="no" class="ghost">Not the same</button></div></div>`; }).join("")
    : `<div class="empty">No duplicates found. 🎉</div>`}`;
  $("#back").onclick = () => { mode = "table"; render(); };
  $("#main").querySelectorAll(".dup").forEach(el => el.onclick = e => {
    const k = e.target.closest("[data-k]")?.dataset.k; if (!k) return;
    const p = list[+el.dataset.i];
    if (k === "no") dismiss(p.a.id, p.b.id);
    else if (!(k === "a" ? mergeInto(p.a, p.b) : mergeInto(p.b, p.a))) return;
    render(); renderDetail();
  });
}

// A small force-directed layout: fine for a few hundred nodes.
const PALETTE = ["#3a5ccc", "#2f9e44", "#e8590c", "#ae3ec9", "#1098ad", "#f08c00", "#c2255c", "#5c940d", "#7048e8", "#0b7285"];
function renderGraph() {
  const list = rows().slice(0, 300), ids = new Set(list.map(o => o.id));
  const links = onto.links().filter(l => ids.has(l.from) && ids.has(l.to));
  const types = onto.types().map(t => t.id), color = tid => PALETTE[types.indexOf(tid) % PALETTE.length];
  const W = 1000, H = 700, nodes = list.map((o, i) => ({ o, x: W / 2 + Math.cos(i) * (100 + i * 3), y: H / 2 + Math.sin(i) * (100 + i * 3), vx: 0, vy: 0 }));
  const at = new Map(nodes.map(n => [n.o.id, n]));
  for (let it = 0; it < 220; it++) {
    for (const a of nodes) for (const b of nodes) { if (a === b) continue; const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 0.01, f = 900 / d2; a.vx += dx * f; a.vy += dy * f; }
    for (const l of links) { const a = at.get(l.from), b = at.get(l.to), dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, f = (d - 90) * 0.02; a.vx += dx / d * f * d * 0.05; a.vy += dy / d * f * d * 0.05; b.vx -= dx / d * f * d * 0.05; b.vy -= dy / d * f * d * 0.05; }
    for (const n of nodes) { n.vx += (W / 2 - n.x) * 0.004; n.vy += (H / 2 - n.y) * 0.004; n.x += Math.max(-20, Math.min(20, n.vx)); n.y += Math.max(-20, Math.min(20, n.vy)); n.vx *= 0.5; n.vy *= 0.5; }
  }
  // Fit the view to the drawing (small graphs are zoomed in, but never past 2×).
  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
  const bw = Math.max(500, Math.max(...xs) - Math.min(...xs) + 220), bh = Math.max(350, Math.max(...ys) - Math.min(...ys) + 120);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2 + 40, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const box = list.length ? `${cx - bw / 2} ${cy - bh / 2} ${bw} ${bh}` : `0 0 ${W} ${H}`;
  $("#main").innerHTML = list.length ? `<svg viewBox="${box}" role="img" aria-label="Graph of ${list.length} things and ${links.length} links">
    ${links.map(l => { const a = at.get(l.from), b = at.get(l.to); return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"><title>${esc(a.o.name)} ${esc(l.rel.replace(/_/g, " "))} ${esc(b.o.name)}</title></line>`; }).join("")}
    ${nodes.map(n => `<g><circle data-id="${esc(n.o.id)}" class="${n.o.id === selected ? "on" : ""}" cx="${n.x}" cy="${n.y}" r="${7 + Math.min(8, onto.neighbours(n.o.id).length * 1.5)}" fill="${color(n.o.type)}"><title>${esc(n.o.name)}</title></circle><text x="${n.x + 11}" y="${n.y + 4}">${esc(n.o.name.slice(0, 24))}</text></g>`).join("")}
  </svg>${rows().length > 300 ? `<p class="note">Showing the first 300. Search or pick a type to narrow it down.</p>` : ""}` : `<div class="empty">Nothing to draw yet.</div>`;
  $("#main svg")?.addEventListener("click", e => { const c = e.target.closest("[data-id]"); if (c) select(c.dataset.id); });
}

function select(id) { selected = id; renderDetail(); mode === "graph" ? renderGraph() : renderTable(); }

function renderDetail() {
  const o = selected && onto.get(selected);
  if (!o) { $("#detail").innerHTML = `<div class="note">Pick something to see and edit its details and links.</div>`; return; }
  const t = onto.type(o.type), nb = onto.neighbours(o.id);
  const fields = [...new Set([...t.fields.map(f => f.name), ...Object.keys(o.props)])];
  const sameAs = dupes({ of: o.id });
  $("#detail").innerHTML = `<h2>${esc(t.icon)} ${esc(o.name)}</h2><div class="note">${esc(t.name)} · updated ${when(o.updated)}</div>
    <form id="ed"><label>Name<input name="__name" value="${esc(o.name)}" required></label>
      ${fields.map(f => `<label>${esc(f)}<input name="${esc(f)}" value="${esc(o.props[f] ?? "")}"></label>`).join("")}
      <label>Add a field<input name="__newfield" placeholder="e.g. birthday"></label>
      <div class="row"><button class="primary">Save</button><button type="button" id="del" class="danger">Delete</button></div></form>
    <h3>Links</h3>
    ${nb.length ? nb.map(n => `<div class="lk">${n.dir === "out" ? `<span class="rel">${esc(n.rel.replace(/_/g, " "))} →</span> <a data-go="${esc(n.obj.id)}">${esc(n.obj.name)}</a>` : `<a data-go="${esc(n.obj.id)}">${esc(n.obj.name)}</a> <span class="rel">${esc(n.rel.replace(/_/g, " "))} → this</span>`}<button data-unlink="${esc(n.link.id)}" title="Remove link">✕</button></div>`).join("") : `<div class="note">No links yet.</div>`}
    <form id="lf" class="row" style="margin-top:8px"><input name="rel" placeholder="works on" style="width:96px" required><input name="to" list="alln" placeholder="…another thing" style="flex:1" required><datalist id="alln">${onto.objects().filter(x => x.id !== o.id).slice(0, 400).map(x => `<option value="${esc(x.name)}">${esc(onto.type(x.type)?.name ?? "")}</option>`).join("")}</datalist><button>Link</button></form>
    ${sameAs.length ? `<h3>Might be the same as</h3>${sameAs.map(p => { const other = p.a.id === o.id ? p.b : p.a;
      return `<div class="lk"><a data-go="${esc(other.id)}">${esc(other.name)}</a><span class="rel">${esc(p.why)}</span><button data-merge="${esc(other.id)}" title="Fold it into this one">Merge in</button><button data-notdup="${esc(other.id)}" title="They're different">✕</button></div>`; }).join("")}` : ""}
    <details class="mergewith"><summary>Merge another ${esc(t.name.toLowerCase())} into this…</summary>
      <form id="mf" class="row" style="margin-top:6px"><input name="other" list="samet" placeholder="Name" style="flex:1" required><datalist id="samet">${onto.objects(o.type).filter(x => x.id !== o.id).slice(0, 400).map(x => `<option value="${esc(x.name)}">`).join("")}</datalist><button>Merge</button></form></details>
    ${o.aliases?.length ? `<h3>Also known as</h3><div class="src">${o.aliases.map(esc).join(", ")}</div>` : ""}
    <h3>Where it came from</h3><div class="src">${o.sources.length ? [...new Set(o.sources.map(srcText))].map(esc).join(", ") : "—"}</div>`;
  $("#ed").onsubmit = e => {
    e.preventDefault(); const f = new FormData(e.target), props = {};
    for (const [k, v] of f) if (!k.startsWith("__") && String(v).trim()) props[k] = isFinite(v) && String(v).trim() !== "" && !/^0\d/.test(v) ? Number(v) : String(v).trim();
    const nf = String(f.get("__newfield") || "").trim(); if (nf) props[nf] = props[nf] ?? "";
    if (nf) onto.defineType({ name: t.name, fields: [{ name: nf }] });
    onto.update(o.id, { name: f.get("__name"), props }); render(); renderDetail();
  };
  $("#del").onclick = () => { if (confirm(`Delete “${o.name}” and its links?`)) { onto.remove(o.id); selected = null; render(); renderDetail(); } };
  $("#detail").querySelectorAll("[data-go]").forEach(a => a.onclick = () => select(a.dataset.go));
  $("#detail").querySelectorAll("[data-unlink]").forEach(b => b.onclick = () => { onto.unlink(b.dataset.unlink); renderDetail(); render(); });
  $("#detail").querySelectorAll("[data-merge]").forEach(b => b.onclick = () => { if (mergeInto(o, onto.get(b.dataset.merge))) { render(); renderDetail(); } });
  $("#detail").querySelectorAll("[data-notdup]").forEach(b => b.onclick = () => { dismiss(o.id, b.dataset.notdup); renderDetail(); render(); });
  $("#mf").onsubmit = e => {
    e.preventDefault(); const name = String(new FormData(e.target).get("other")).trim();
    const other = onto.find(o.type, name);
    if (!other || other.id === o.id) return alert(`No other ${t.name.toLowerCase()} called “${name}”.`);
    if (mergeInto(o, other)) { render(); renderDetail(); }
  };
  $("#lf").onsubmit = e => {
    e.preventDefault(); const f = new FormData(e.target), name = String(f.get("to")).trim();
    const target = onto.objects().find(x => x.name.toLowerCase() === name.toLowerCase()) || onto.upsert("topic", { name }, "manual");
    onto.link(o.id, String(f.get("rel")), target.id, "manual"); renderDetail(); render();
  };
}

function render() { renderTypes(); mode === "graph" ? renderGraph() : renderTable(); $("#view").textContent = mode === "graph" ? "▦ Table" : "🕸 Graph"; }

$("#q").oninput = () => render();
$("#view").onclick = () => { mode = mode === "graph" ? "table" : "graph"; render(); };
$("#add").onclick = () => {
  const t = typeId ? onto.type(typeId) : null;
  const name = prompt(`Name of the new ${t ? t.name.toLowerCase() : "thing"}:`)?.trim(); if (!name) return;
  const tid = t ? t.id : (onto.typeNamed(prompt("What kind of thing is it? (Person, Project, Task, Place, Customer…)", "Person") || "Topic") || onto.defineType({ name: prompt("New type name:", "Thing") || "Thing" })).id;
  select(onto.upsert(tid, { name }, "manual").id); render();
};
$("#newtype").onclick = () => {
  const name = prompt("Name of the new type (singular), e.g. Customer, Book, Vehicle:")?.trim(); if (!name) return;
  const fields = (prompt(`Fields for ${name}, separated by commas (optional):`, "") || "").split(",").map(s => s.trim()).filter(Boolean).map(name => ({ name }));
  try { typeId = onto.defineType({ name, fields }).id; render(); } catch (e) { alert(e.message); }
};
$("#exp").onclick = () => {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([onto.export()], { type: "application/json" }));
  a.download = `sarvaikam-knowledge-${new Date().toISOString().slice(0, 10)}.json`; a.click();
};
$("#imp").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const text = await f.text();
    if (/\.json$/i.test(f.name) && /"objects"\s*:/.test(text)) { const r = onto.import(text); alert(`Imported ${r.objects} new things and ${r.links} links.`); }
    else {
      const tbl = parseTable(text, f.name);
      const name = prompt(`What is each row of ${f.name}? (singular, e.g. Customer, Product, Student)`, f.name.replace(/\.\w+$/, "").replace(/s$/i, ""))?.trim(); if (!name) return;
      const r = onto.importTable(tbl, name); typeId = r.type.id; alert(`Added ${r.count} ${r.type.plural.toLowerCase()}.`);
    }
    render();
  } catch (err) { alert(err.message); }
};
addEventListener("storage", e => { if (e.key === "sv.onto") { render(); renderDetail(); } });   // the chat learned something
render();
