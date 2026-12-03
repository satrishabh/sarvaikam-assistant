// Main-thread proxy to the SQLite worker: `await store.addMessage({...})` etc.
export function openStore() {
  const worker = new Worker(new URL("./db-worker.js", import.meta.url), { type: "module" });
  const pending = new Map(); let n = 0;
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id); if (!p) return;
    pending.delete(data.id);
    data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
  };
  worker.onerror = e => { for (const p of pending.values()) p.reject(new Error(e.message || "database worker failed")); pending.clear(); };
  return new Proxy({}, {
    get: (_, method) => method === "then" ? undefined : (...args) => new Promise((resolve, reject) => {
      const id = ++n; pending.set(id, { resolve, reject }); worker.postMessage({ id, method, args });
    }),
  });
}
