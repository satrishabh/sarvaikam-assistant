import { openStore } from "./db-client.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const when = t => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const store = openStore();
let current = null;

async function cards() {
  const s = await store.stats();
  const items = [
    [s.conversations, "conversations"], [s.messages, "messages"], [`${s.liked} / ${s.disliked}`, "👍 / 👎 feedback"],
    [s.guardrail_events, "guardrail events"], [s.blocked, "blocked"], [s.documents, "RAG documents"],
    [s.avg_tps ?? "–", "avg tok/s"], [s.avg_latency_ms ? (s.avg_latency_ms / 1000).toFixed(1) + " s" : "–", "avg reply time"],
  ];
  $("#cards").innerHTML = items.map(([b, t]) => `<div class="card"><b>${esc(b)}</b><span>${t}</span></div>`).join("");
}

async function list(query = "") {
  if (query.trim()) {
    const hits = await store.searchMessages(query, 50);
    $("#list").innerHTML = hits.length ? hits.map(h => `<div class="item" data-id="${h.conversation_id}">${esc(h.title)}
      <small>${esc(h.role)}: ${esc(h.snippet).replace(/«/g, "<mark>").replace(/»/g, "</mark>")}</small></div>`).join("") : '<p class="muted">No matches.</p>';
  } else {
    const convs = await store.listConversations(200);
    $("#list").innerHTML = convs.length ? convs.map(c => `<div class="item${c.id === current ? " on" : ""}" data-id="${c.id}">${esc(c.title)}
      <small>${when(c.updated_at)} · ${c.n} messages</small></div>`).join("") : '<p class="muted">No conversations yet.</p>';
  }
  $("#list").querySelectorAll(".item").forEach(el => el.onclick = () => view(el.dataset.id));
}

async function view(id) {
  current = id;
  const rows = await store.getMessages(id);
  const showAll = $("#internals").checked;
  $("#view").innerHTML = rows.filter(m => showAll || m.visible).map(m => {
    const meta = [when(m.created_at), m.model, m.tokens_per_s && `${m.tokens_per_s} tok/s`, m.latency_ms && `${(m.latency_ms / 1000).toFixed(1)} s`,
      m.rating === 1 ? "👍" : m.rating === -1 ? "👎" : ""].filter(Boolean).join(" · ");
    return `<div class="msg ${m.role === "user" && m.visible ? "user" : ""} ${m.visible ? "" : "hidden"}">${esc(m.content)}<span class="meta">${esc(meta)}</span></div>`;
  }).join("") || '<p class="muted">Empty.</p>';
  document.querySelectorAll("#list .item").forEach(el => el.classList.toggle("on", el.dataset.id === id));
}

async function events() {
  const ev = await store.listEvents(300);
  $("#events").innerHTML = "<tr><th>When</th><th>Stage</th><th>Hook</th><th>Action</th><th>Detail</th><th>Conversation</th></tr>" +
    (ev.map(e => `<tr><td>${when(e.created_at)}</td><td>${esc(e.stage)}</td><td>${esc(e.hook)}</td>
      <td class="a-${esc(e.action)}">${esc(e.action)}</td><td>${esc(e.detail)}</td><td>${esc(e.title ?? "")}</td></tr>`).join("")
     || '<tr><td colspan="6" class="muted">No guardrail events yet.</td></tr>');
  const sum = await store.hookSummary();
  $("#summary").innerHTML = "<tr><th>Stage</th><th>Hook</th><th>Action</th><th>Count</th></tr>" +
    (sum.map(r => `<tr><td>${esc(r.stage)}</td><td>${esc(r.hook)}</td><td class="a-${esc(r.action)}">${esc(r.action)}</td><td>${r.n}</td></tr>`).join("")
     || '<tr><td colspan="4" class="muted">Nothing yet.</td></tr>');
}

document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("on", x === b));
  for (const t of ["conv", "guard", "hooks"]) $(`#tab-${t}`).hidden = t !== b.dataset.tab;
});
let timer; $("#q").oninput = e => { clearTimeout(timer); timer = setTimeout(() => list(e.target.value), 200); };
$("#internals").onchange = () => current && view(current);
$("#export").onclick = async () => {
  const bytes = await store.exportDb();
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([bytes], { type: "application/x-sqlite3" })),
    download: `sarvaikam-${new Date().toISOString().slice(0, 10)}.sqlite3` });
  a.click(); URL.revokeObjectURL(a.href);
};

const mode = await store.mode();
$("#mode").textContent = mode.startsWith("persistent")
  ? "Stored in SQLite on this device (OPFS). Nothing is uploaded. Export to open it in any SQLite tool."
  : `Database: ${mode}. Close other Sarvaikam tabs to see saved history.`;
await Promise.all([cards(), list(), events()]);
