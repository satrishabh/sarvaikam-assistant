import test from "node:test";
import assert from "node:assert/strict";
import { packApp, unpackApp, makeVersions, ago, STORAGE_SHIM } from "./preview.js";

const memLS = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; };

test("share links round-trip and compress", async () => {
  const html = `<!doctype html><h1>नमस्ते ₹ 🍵</h1>` + "<p>repeat</p>".repeat(500);
  const z = await packApp(html);
  assert.match(z, /^[A-Za-z0-9_-]+$/);
  assert.ok(z.length < html.length / 5);
  assert.equal(await unpackApp(z), html);
});

test("versions: newest first, no duplicates, capped, renamed", () => {
  const ls = memLS(), v = makeVersions(ls, { max: 3 });
  assert.equal(v.add("a.html", "one", "first"), true);
  assert.equal(v.add("a.html", "one", "same again"), false);
  v.add("a.html", "two", "x"); v.add("a.html", "three", "y"); v.add("a.html", "four", "z");
  assert.deepEqual(v.list("a.html").map(x => x.content), ["four", "three", "two"]);
  assert.equal(v.add("a.html", "", "empty"), false);
  v.rename("a.html", "b.html");
  assert.equal(v.list("a.html").length, 0); assert.equal(v.list("b.html").length, 3);
});

test("versions survive a full storage by keeping fewer", () => {
  const ls = memLS(), set = ls.setItem; ls.setItem = (k, v) => { if (v.length > 40) throw new Error("QuotaExceeded"); set(k, v); };
  const v = makeVersions(ls);
  v.add("a", "x".repeat(10), "1"); assert.equal(v.add("a", "y".repeat(10), "2"), false);
  assert.equal(ago(Date.now() - 5 * 60e3), "5 min ago");
});

test("storage shim can't be broken out of with </script>", () => {
  assert.ok(!STORAGE_SHIM({ k: "</script><script>alert(1)</script>" }).slice(8, -9).includes("</script>"));
});
