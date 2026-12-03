// SQLite in a worker, persisted to the Origin Private File System (OPFS SAH-pool VFS:
// needs no COOP/COEP headers, so it works on GitHub Pages).
import sqlite3InitModule from "./vendor/sqlite/index.mjs";
import { createStore } from "./store.js";

let store, raw, pool, mode = "starting";
const ready = (async () => {
  const sqlite3 = await sqlite3InitModule();
  try {
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: "sarvaikam" });
    raw = new pool.OpfsSAHPoolDb("/sarvaikam.sqlite3");
    mode = "persistent";
  } catch (e) {
    // e.g. OPFS unsupported, or the DB is already open in another tab
    raw = new sqlite3.oo1.DB(":memory:");
    mode = `memory-only (${String(e?.message ?? e).slice(0, 80)})`;
  }
  store = createStore({
    run: (sql, bind) => raw.exec({ sql, bind }),
    all: (sql, bind) => raw.exec({ sql, bind, rowMode: "object", returnValue: "resultRows" }),
  });
  store.mode = () => mode;
  store.exportDb = () => pool && mode === "persistent"
    ? pool.exportFile("/sarvaikam.sqlite3")
    : sqlite3.capi.sqlite3_js_db_export(raw.pointer);
  store.wipe = () => {
    for (const t of ["messages_fts", "chunks_fts", "feedback", "guardrail_events", "messages", "documents", "conversations"])
      raw.exec(`DELETE FROM ${t}`);
    raw.exec("VACUUM");
  };
})();

self.onmessage = async ({ data: { id, method, args } }) => {
  try {
    await ready;
    if (typeof store[method] !== "function") throw new Error(`no such store method: ${method}`);
    postMessage({ id, result: await store[method](...(args ?? [])) });
  } catch (e) {
    postMessage({ id, error: String(e?.message ?? e) });
  }
};
