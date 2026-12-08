// Sync with AIO: keeps a copy of this browser's Sarvaikam data in the user's AIO workspace (a bucket on the
// AIO platform), so it follows them to other browsers. Optional: without sign-in everything stays local.
//
// Each document is a map of entries (localStorage keys, or chats by id). A sync is a three-way merge per entry
// against hashes remembered from the last sync: an entry changed on one side only takes that side (deletions
// included); changed on both, the two are merged (objects key by key, lists by id or name, this browser winning
// on a direct clash), so nothing is lost.
//
// Never synced: API keys, sign-in tokens, provider cooldowns. They stay in this browser.

export const NEVER = [/^sv\.keys$/, /^sv\.hf-token$/, /^sv\.auth/, /^sv\.cooldown$/, /^sv\.sync/, /^sv\.engine$/, /^sv\.model$/];
export const DOCS = {
  assistant: { label: "Memory, tasks, notes and skills", keys: [/^sv\.memory$/, /^sv\.tasks$/, /^sv\.notes$/, /^sv\.skills$/] },
  knowledge: { label: "Knowledge graph", keys: [/^sv\.onto$/, /^sv\.onto\.notdup$/, /^sv\.know\.learn$/] },
  apps: { label: "Apps you built", keys: [/^sv\.code\.files$/, /^sv\.code\.active$/, /^sv\.code\.styles?$/, /^sv\.code\.appdata:/, /^sv\.code\.(autoapply|copilot|dataperm|live)$/] },
  settings: { label: "Appearance and provider order", keys: [/^sv\.appearance$/, /^sv\.priority$/] },
};
const META = "sv.sync";

// ---------------- hashing and merging ----------------
const stable = v => String(JSON.stringify(v, (k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
/** A short content hash (FNV-1a, 2 × 32 bit): only for "did this change?", not security. */
export function hash(v) {
  const s = stable(v); let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

const plain = v => v && typeof v === "object" && !Array.isArray(v);
const itemKey = x => plain(x) ? (x.id != null ? "id:" + x.id : x.name != null ? "name:" + x.name : null) : null;
/** Both sides changed one entry: keep everything, this browser winning where they clash. */
export function mergeValue(mine, theirs) {
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const seen = new Set(mine.map(x => itemKey(x) ?? stable(x)));
    return [...mine, ...theirs.filter(x => !seen.has(itemKey(x) ?? stable(x)))];
  }
  if (plain(mine) && plain(theirs)) {
    const out = { ...theirs };
    for (const [k, v] of Object.entries(mine)) out[k] = k in theirs ? mergeValue(v, theirs[k]) : v;
    return out;
  }
  return mine === undefined ? theirs : mine;
}

/**
 * Three-way merge of two entry maps. `base` maps entry -> hash at the last sync (empty on the first sync,
 * where both sides are simply combined). Returns the merged map and whether each side needs updating.
 */
export function merge3(local, remote, base = {}, mergeEntry = mergeValue) {
  const out = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)])) {
    const l = local[k], r = remote[k], b = base[k];
    const lh = l === undefined ? undefined : hash(l), rh = r === undefined ? undefined : hash(r);
    const lChanged = lh !== b, rChanged = rh !== b;
    let v;
    if (lh === rh) v = l;
    else if (!rChanged) v = l;                    // only this browser changed it (or deleted it)
    else if (!lChanged) v = r;                    // only the other side did
    else if (l === undefined || r === undefined) v = l ?? r;   // deleted on one side, edited on the other: keep the edit
    else v = mergeEntry(l, r);
    if (v !== undefined) out[k] = v;
  }
  return { merged: out, localChanged: hash(out) !== hash(local), remoteChanged: hash(out) !== hash(remote) };
}

export const entryHashes = map => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, hash(v)]));

// ---------------- localStorage documents ----------------
const parse = s => { try { return JSON.parse(s); } catch { return s; } };
/** The entries of one document from localStorage. */
export function collect(ls, name) {
  const out = {};
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (!NEVER.some(re => re.test(k)) && DOCS[name].keys.some(re => re.test(k))) out[k] = parse(ls.getItem(k));
  }
  return out;
}
/** Write merged entries back (only keys this document owns; never the excluded ones). Returns changed keys. */
export function apply(ls, name, entries) {
  const before = collect(ls, name), changed = [];
  for (const [k, v] of Object.entries(entries)) {
    if (NEVER.some(re => re.test(k)) || !DOCS[name].keys.some(re => re.test(k))) continue;
    if (hash(before[k]) !== hash(v)) { ls.setItem(k, typeof v === "string" ? v : JSON.stringify(v)); changed.push(k); }
  }
  for (const k of Object.keys(before)) if (!(k in entries)) { ls.removeItem(k); changed.push(k); }
  return changed;
}

// ---------------- AIO workspace API ----------------
export class WorkspaceError extends Error {
  constructor(status, message, current) { super(message); this.status = status; this.current = current; }
}
export function makeWorkspaceClient({ token, base = "https://app.sarvaikam.com", fetchFn = globalThis.fetch?.bind(globalThis) }) {
  const call = async (path, init = {}) => {
    const t = await token();
    if (!t) throw new WorkspaceError(401, "Sign in (👤) to sync with AIO.");
    let r;
    try { r = await fetchFn(`${base}/api/workspace${path}`, { ...init, headers: { Authorization: `Bearer ${t}`, ...(init.headers || {}) } }); }
    catch (e) { throw new WorkspaceError(0, `Couldn't reach AIO (${e.message}).`); }
    if (r.ok || r.status === 404 && init.method !== "PUT" && path) return r;   // a missing document is not an error
    const j = await r.json().catch(() => ({}));
    throw new WorkspaceError(r.status, r.status === 401 ? "Your sign-in has expired. Sign in again (👤)." : j.message || `AIO error ${r.status}`, j.current);
  };
  return {
    async summary() { return (await call("")).json(); },
    async get(name) {
      const r = await call(`/${name}`);
      if (r.status === 404) return null;
      return { data: await r.json(), version: (r.headers.get("ETag") || "").replace(/^W\//, "").replace(/"/g, "") };
    },
    async remove(name) { await call(`/${name}`, { method: "DELETE" }); },
    async put(name, data, version) {
      const r = await call(`/${name}`, { method: "PUT", body: JSON.stringify(data),
        headers: { "Content-Type": "application/json", ...(version ? { "If-Match": `"${version}"` } : { "If-None-Match": "*" }) } });
      return (await r.json()).version;
    },
  };
}

/**
 * Sync one document. `read()` gives this browser's entries, `write(entries)` stores merged ones (returns what
 * changed). Remembers per-entry hashes in localStorage so the next sync knows who changed what.
 * Retries once when another browser saved in between (412).
 */
export async function syncDoc(client, name, { read, write, ls, mergeEntry }) {
  const metaAll = (() => { try { return JSON.parse(ls.getItem(META) || "{}"); } catch { return {}; } })();
  for (let attempt = 0; ; attempt++) {
    const local = await read();
    const remote = await client.get(name);
    const { merged, localChanged, remoteChanged } = merge3(local, remote?.data?.entries || {}, metaAll[name]?.base || {}, mergeEntry);
    let version = remote?.version || null;
    try {
      if (remoteChanged || !remote) version = await client.put(name, { v: 1, entries: merged }, remote?.version);
    } catch (e) {
      if (e.status === 412 && attempt === 0) continue;
      throw e;
    }
    const changed = localChanged ? await write(merged) : [];
    metaAll[name] = { version, base: entryHashes(merged), at: Date.now() };
    ls.setItem(META, JSON.stringify(metaAll));
    return { pushed: remoteChanged || !remote, pulled: changed };
  }
}

export const lastSync = (ls = globalThis.localStorage) => { try { const m = JSON.parse(ls.getItem(META) || "{}"); return Math.max(0, ...Object.values(m).map(x => x.at || 0)) || null; } catch { return null; } };
export const syncOn = (ls = globalThis.localStorage) => ls.getItem("sv.syncon") === "1";
export const setSyncOn = (on, ls = globalThis.localStorage) => on ? ls.setItem("sv.syncon", "1") : ls.removeItem("sv.syncon");

/** Sync every localStorage document, plus extra documents such as chats (`extra: {name: {read, write, mergeEntry}}`). */
export async function syncAll(client, { ls = globalThis.localStorage, extra = {} } = {}) {
  const results = {};
  for (const name of Object.keys(DOCS))
    results[name] = await syncDoc(client, name, { ls, read: () => collect(ls, name), write: e => apply(ls, name, e) });
  for (const [name, d] of Object.entries(extra)) results[name] = await syncDoc(client, name, { ls, ...d });
  return results;
}

/** Chats from the on-device SQLite store as a document: conversation id -> {title, model, messages}. */
export function chatsDoc(store, { limit = 500 } = {}) {
  const pack = async c => ({ title: c.title, model: c.model ?? null,
    messages: (await store.getMessages(c.id)).map(m => ({ role: m.role, content: m.content, visible: !!m.visible, ...(m.call ? { call: m.call } : {}), ...(m.model ? { model: m.model } : {}) })) });
  const read = async () => {
    const out = {};
    for (const c of await store.listConversations(limit)) out[c.id] = await pack(c);
    return out;
  };
  return {
    read,
    async write(merged) {
      const local = await read(), changed = [];
      for (const [id, c] of Object.entries(merged)) {
        if (local[id] && hash(local[id]) === hash(c)) continue;
        if (local[id]) await store.deleteConversation(id);
        await store.upsertConversation({ id, title: c.title, model: c.model });
        for (const m of c.messages || []) await store.addMessage({ conversation_id: id, role: m.role, content: m.content, visible: m.visible, call: m.call, model: m.model });
        changed.push(id);
      }
      for (const id of Object.keys(local)) if (!(id in merged)) { await store.deleteConversation(id); changed.push(id); }
      return changed;
    },
    // Both browsers added to one chat: keep the longer one (messages are append-only).
    mergeEntry: (mine, theirs) => (theirs.messages?.length || 0) > (mine.messages?.length || 0) ? theirs : mine,
  };
}

// ---------------- your data (DPDP Act 2023: access, erasure, withdrawal) ----------------
const CONSENT = "sv.consent";
export const consents = (ls = globalThis.localStorage) => { try { return JSON.parse(ls.getItem(CONSENT) || "{}"); } catch { return {}; } };
/** Record (or with `false`, withdraw) consent for a purpose, with the time and the notice version shown. */
export function setConsent(purpose, given, ls = globalThis.localStorage, now = Date.now()) {
  const c = consents(ls);
  c[purpose] = given ? { given: new Date(now).toISOString(), notice: NOTICE_VERSION } : { withdrawn: new Date(now).toISOString() };
  ls.setItem(CONSENT, JSON.stringify(c));
}
export const NOTICE_VERSION = "2026-12-08";

/** Everything Sarvaikam keeps about you in this browser (minus API keys and sign-in tokens), plus your AIO copy. */
export async function exportBundle({ ls = globalThis.localStorage, chats = null, client = null, mail = null, now = Date.now() } = {}) {
  const local = {};
  for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k.startsWith("sv.") && !NEVER.some(re => re.test(k))) local[k] = parse(ls.getItem(k)); }
  const out = { exported: new Date(now).toISOString(), notice: NOTICE_VERSION, browser: { settingsAndData: local, ...(chats ? { chats: await chats.read() } : {}) } };
  if (client) {
    const aio = { workspace: {}, usage: null, mail: null };
    try {
      const s = await client.summary();
      aio.usage = { usedBytes: s.usedBytes, limitBytes: s.limitBytes };
      for (const it of s.items || []) aio.workspace[it.name] = (await client.get(it.name))?.data ?? null;
    } catch (e) { aio.error = e.message; }
    if (mail) aio.mail = await mail.get().catch(e => ({ error: e.message }));
    out.aio = aio;
  }
  return out;
}

/** Delete your copy on AIO (every workspace document and your mail choice) and stop syncing. Returns what was deleted. */
export async function eraseAio(client, { ls = globalThis.localStorage, mail = null } = {}) {
  const deleted = [];
  const s = await client.summary();
  for (const it of s.items || []) { await client.remove(it.name); deleted.push(it.name); }
  if (mail) { await mail.forget(); deleted.push("mail preferences"); }
  setSyncOn(false, ls); ls.removeItem(META);
  setConsent("sync", false, ls); if (mail) setConsent("productMail", false, ls);
  return deleted;
}

/** The signed-in user's product-mail choice on AIO (/api/mail/preferences). */
export function makeMailClient({ token, base = "https://app.sarvaikam.com", fetchFn = globalThis.fetch?.bind(globalThis) }) {
  const call = async (init = {}) => {
    const t = await token();
    if (!t) throw new WorkspaceError(401, "Sign in (👤) first.");
    const r = await fetchFn(`${base}/api/mail/preferences`, { ...init, headers: { Authorization: `Bearer ${t}`, ...(init.headers || {}) } })
      .catch(e => { throw new WorkspaceError(0, `Couldn't reach AIO (${e.message}).`); });
    if (r.status === 204) return null;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new WorkspaceError(r.status, j.message || (r.status === 404 ? "Email isn't set up on AIO yet." : `AIO error ${r.status}`));
    return j;
  };
  return {
    get: () => call(),
    set: productMails => call({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ productMails }) }),
    forget: () => call({ method: "DELETE" }),
  };
}
