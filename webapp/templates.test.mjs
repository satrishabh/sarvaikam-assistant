import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { TEMPLATES, loadTemplate } from "./templates.js";

const fsFetch = async url => { try { const t = await readFile(new URL(url, import.meta.url), "utf8"); return { ok: true, text: async () => t }; } catch { return { ok: false }; } };

test("every template's files exist and are non-trivial", async () => {
  for (const t of TEMPLATES) {
    const files = await loadTemplate(t, n => n, fsFetch);
    assert.equal(files.length, t.files.length, t.id);
    for (const f of files) assert.ok(f.content.length > 200, `${t.id}/${f.name}`);
  }
});

test("multi-file templates get renamed files and rewritten links", async () => {
  const t = TEMPLATES.find(x => x.id === "landing");
  const taken = new Set(["landing.css"]);
  const files = await loadTemplate(t, n => taken.has(n) ? n.replace(".", "-2.") : n, fsFetch);
  const html = files.find(f => f.name === "landing.html").content;
  assert.match(html, /href="landing-2.css"/);
  assert.match(html, /src="landing.js"/);
  assert.ok(!/style\.css|app\.js/.test(html));
});
