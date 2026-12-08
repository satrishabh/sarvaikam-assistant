import test from "node:test";
import assert from "node:assert/strict";
import { merge3, mergeValue, entryHashes, collect, apply, makeWorkspaceClient, syncAll, syncDoc, chatsDoc, hash, WorkspaceError, exportBundle, eraseAio, consents, setConsent, makeMailClient, syncOn, setSyncOn } from "./workspace.js";

const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i] ?? null, get length() { return m.size; }, m }; };

/** A fake AIO workspace with content-hash versions and If-Match / If-None-Match, like the real one. */
function fakeAio() {
  const docs = new Map(); let n = 0; const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    const name = url.split("/api/workspace")[1].slice(1), h = init.headers || {};
    const res = (status, body, etag) => ({ ok: status < 400, status, json: async () => body, headers: { get: k => k === "ETag" && etag ? `"${etag}"` : null } });
    if (!name) return res(200, { enabled: true, usedBytes: 10, limitBytes: 100, items: [...docs.keys()].map(n => ({ name: n })) });
    if (init.method === "DELETE") { docs.delete(name); return res(204, {}); }
    const cur = docs.get(name);
    if (init.method === "PUT") {
      if (h["If-None-Match"] === "*" && cur) return res(412, { message: "exists", current: cur.v });
      if (h["If-Match"] && h["If-Match"].replace(/"/g, "") !== cur?.v) return res(412, { message: "changed", current: cur?.v });
      const v = "v" + ++n; docs.set(name, { v, body: JSON.parse(init.body) }); return res(200, { version: v }, v);
    }
    return cur ? res(200, structuredClone(cur.body), cur.v) : res(404, { message: "No such document." });
  };
  return { docs, calls, fetchFn, client: makeWorkspaceClient({ token: async () => "tok", fetchFn }) };
}

test("merge3: one-sided changes and deletions win; two-sided edits keep both", () => {
  const base = entryHashes({ a: 1, b: [1], c: "x", gone: 1 });
  const { merged, localChanged, remoteChanged } = merge3({ a: 2, b: [1, 2], c: "x" }, { a: 1, b: [1, 3], c: "y", gone: 1, fresh: true }, base);
  assert.deepEqual(merged, { a: 2, b: [1, 2, 3], c: "y", fresh: true });    // 'gone' deleted here, untouched there: stays deleted
  assert.ok(localChanged && remoteChanged);
  assert.deepEqual(mergeValue({ x: { p: 1 }, files: [{ name: "a", v: 1 }] }, { x: { q: 2 }, files: [{ name: "a", v: 0 }, { name: "b" }] }),
    { x: { p: 1, q: 2 }, files: [{ name: "a", v: 1 }, { name: "b" }] });     // same file name: this browser wins
  assert.equal(hash({ a: 1, b: 2 }), hash({ b: 2, a: 1 }));
});

test("API keys, sign-in tokens and cooldowns are never collected or written", () => {
  const ls = mem({ "sv.keys": '{"anthropic":{"key":"sk-ant-secret"}}', "sv.auth": "{}", "sv.cooldown": "{}", "sv.memory": '["likes tea"]', "sv.appearance": '{"mode":"dark"}', "sv.priority": '["anthropic"]' });
  const all = ["assistant", "knowledge", "apps", "settings"].map(n => collect(ls, n));
  assert.ok(!JSON.stringify(all).includes("sk-ant"));
  assert.deepEqual(all[0], { "sv.memory": ["likes tea"] });
  apply(ls, "settings", { "sv.keys": { evil: 1 }, "sv.appearance": { mode: "light" }, "sv.priority": ["anthropic"] });
  assert.equal(ls.getItem("sv.keys"), '{"anthropic":{"key":"sk-ant-secret"}}');
  assert.equal(ls.getItem("sv.appearance"), '{"mode":"light"}');
});

test("two browsers: first sync combines, later edits and deletions travel both ways", async () => {
  const aio = fakeAio();
  const A = mem({ "sv.memory": '["likes tea"]', "sv.code.active": "index.html" }), B = mem({ "sv.memory": '["lives in Pune"]' });
  await syncAll(aio.client, { ls: A });
  const r = await syncAll(aio.client, { ls: B });
  assert.deepEqual(JSON.parse(B.getItem("sv.memory")), ["lives in Pune", "likes tea"]);
  assert.equal(B.getItem("sv.code.active"), "index.html");
  assert.deepEqual(r.assistant.pulled, ["sv.memory"]);
  await syncAll(aio.client, { ls: A });
  assert.deepEqual(JSON.parse(A.getItem("sv.memory")), ["lives in Pune", "likes tea"]);
  A.setItem("sv.memory", '["lives in Pune"]');                               // A forgets one
  await syncAll(aio.client, { ls: A }); await syncAll(aio.client, { ls: B });
  assert.deepEqual(JSON.parse(B.getItem("sv.memory")), ["lives in Pune"]);  // and it stays forgotten
  assert.ok(!aio.calls.some(c => String(c.init.body || "").includes("sv.keys")));
});

test("a save from another browser in between is retried, never overwritten", async () => {
  const aio = fakeAio(), ls = mem({ "sv.notes": '{"a":"1"}' });
  await syncAll(aio.client, { ls });
  let sneaky = true;
  const client = { ...aio.client, async get(n) { const g = await aio.client.get(n);
    if (sneaky && n === "assistant") { sneaky = false; await aio.client.put(n, { v: 1, entries: { "sv.notes": { a: "1", b: "2" } } }, g.version); } return g; } };
  ls.setItem("sv.notes", '{"a":"1","c":"3"}');
  await syncDoc(client, "assistant", { ls, read: () => collect(ls, "assistant"), write: e => apply(ls, "assistant", e) });
  assert.deepEqual(JSON.parse(ls.getItem("sv.notes")), { a: "1", c: "3", b: "2" });
  assert.deepEqual(aio.docs.get("assistant").body.entries["sv.notes"], { a: "1", c: "3", b: "2" });
});

test("client errors are clear", async () => {
  const signedOut = makeWorkspaceClient({ token: async () => null, fetchFn: async () => { throw new Error("no"); } });
  await assert.rejects(signedOut.get("chats"), /Sign in/);
  const full = makeWorkspaceClient({ token: async () => "t", fetchFn: async () => ({ ok: false, status: 413, json: async () => ({ message: "Your workspace is full (50 MB)." }) }) });
  await assert.rejects(full.put("chats", {}, null), e => e instanceof WorkspaceError && e.status === 413 && /full/.test(e.message));
});

test("chats: conversations sync through the store, the longer copy of a chat wins", async () => {
  const fakeStore = convs => ({
    convs,
    listConversations: async () => Object.entries(convs).map(([id, c]) => ({ id, title: c.title, model: null })),
    getMessages: async id => convs[id].messages.map(m => ({ ...m, visible: m.visible ? 1 : 0 })),
    deleteConversation: async id => { delete convs[id]; },
    upsertConversation: async ({ id, title }) => { convs[id] = { title, messages: [] }; },
    addMessage: async m => { convs[m.conversation_id].messages.push({ role: m.role, content: m.content, visible: m.visible }); },
  });
  const aio = fakeAio(), ls = mem(), ls2 = mem();
  const a = fakeStore({ c1: { title: "Trip", messages: [{ role: "user", content: "plan Goa", visible: true }] } });
  const b = fakeStore({ c2: { title: "Recipe", messages: [{ role: "user", content: "dal", visible: true }] } });
  await syncDoc(aio.client, "chats", { ls, ...chatsDoc(a) });
  await syncDoc(aio.client, "chats", { ls: ls2, ...chatsDoc(b) });
  assert.deepEqual(Object.keys(b.convs).sort(), ["c1", "c2"]);
  b.convs.c1.messages.push({ role: "assistant", content: "Day 1: beaches", visible: true });
  a.convs.c1.messages.push({ role: "assistant", content: "Day 1", visible: true }, { role: "user", content: "more", visible: true });
  await syncDoc(aio.client, "chats", { ls: ls2, ...chatsDoc(b) });
  await syncDoc(aio.client, "chats", { ls, ...chatsDoc(a) });
  assert.equal(a.convs.c1.messages.length, 3);                               // both changed: the longer one
  assert.ok(a.convs.c2);
});

test("your data: export has everything but keys and tokens; erase deletes the AIO copy and stops sync", async () => {
  const aio = fakeAio();
  const ls = mem({ "sv.memory": '["likes tea"]', "sv.keys": '{"openai":{"key":"sk-proj-secret"}}', "sv.auth": '{"access":"tok"}', "sv.appearance": '{"mode":"dark"}' });
  setSyncOn(true, ls); setConsent("sync", true, ls, Date.parse("2026-12-08T10:00:00Z"));
  await syncAll(aio.client, { ls });
  let mailForgotten = false;
  const mail = { get: async () => ({ productMails: true, email: "a@b.in" }), forget: async () => { mailForgotten = true; } };
  const chats = { read: async () => ({ c1: { title: "Trip", messages: [] } }) };
  const bundle = await exportBundle({ ls, chats, client: aio.client, mail });
  const text = JSON.stringify(bundle);
  assert.ok(!text.includes("sk-proj-secret") && !text.includes('"access"'));
  assert.deepEqual(bundle.browser.settingsAndData["sv.memory"], ["likes tea"]);
  assert.equal(bundle.browser.chats.c1.title, "Trip");
  assert.deepEqual(bundle.aio.workspace.assistant.entries["sv.memory"], ["likes tea"]);
  assert.equal(bundle.aio.mail.email, "a@b.in");
  assert.equal(consents(ls).sync.given, "2026-12-08T10:00:00.000Z");

  const deleted = await eraseAio(aio.client, { ls, mail });
  assert.deepEqual(deleted.sort(), ["apps", "assistant", "knowledge", "mail preferences", "settings"]);
  assert.equal(aio.docs.size, 0);
  assert.ok(mailForgotten);
  assert.equal(syncOn(ls), false);
  assert.ok(consents(ls).sync.withdrawn);
  assert.equal(ls.getItem("sv.memory"), '["likes tea"]');                   // this browser's data stays
});

test("mail client: consent on and off, clear errors", async () => {
  const calls = [];
  const fetchFn = async (url, init = {}) => { calls.push({ url, init });
    if (init.method === "DELETE") return { ok: true, status: 204 };
    return { ok: true, status: 200, json: async () => ({ available: true, productMails: init.method === "PUT" ? JSON.parse(init.body).productMails : false }) }; };
  const m = makeMailClient({ token: async () => "t", fetchFn });
  assert.equal((await m.set(true)).productMails, true);
  assert.equal(calls[0].url, "https://app.sarvaikam.com/api/mail/preferences");
  assert.equal(calls[0].init.headers.Authorization, "Bearer t");
  assert.equal(await m.forget(), null);
  const off = makeMailClient({ token: async () => "t", fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  await assert.rejects(off.get(), /isn't set up/);
});
