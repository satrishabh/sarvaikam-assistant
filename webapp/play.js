// Opens an app shared as a link (#z=<compressed HTML>) in a sandboxed frame.
import { unpackApp, STORAGE_SHIM } from "./preview.js";
import { injectHead } from "./codeutil.js";

const $ = s => document.querySelector(s);
const z = new URLSearchParams(location.hash.slice(1)).get("z");
const fail = msg => { $("#main").innerHTML = `<div class="msg"></div>`; $("#main .msg").textContent = msg; };

async function main() {
  if (!z) return fail("This link has no app in it. Ask the person who sent it to share it again from Sarvaikam Code.");
  let html;
  try { html = await unpackApp(z); } catch { return fail("This link looks cut off or damaged, so the app can't be opened. Ask for the link again (or for the exported HTML file)."); }
  const title = (html.match(/<title[^>]*>([^<]{1,80})<\/title>/i)?.[1] || "Shared app").trim();
  $("#title").textContent = title; document.title = `${title} · Sarvaikam`;

  // The app's saved data stays in this browser, keyed by the link, like any installed app.
  let h = 0; for (let i = 0; i < z.length; i++) h = (h * 31 + z.charCodeAt(i)) | 0;
  const key = `sv.play:${(h >>> 0).toString(36)}`;
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch { /* fresh start */ }

  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-modals allow-forms");   // never allow-same-origin
  frame.title = title;
  $("#main").replaceChildren(frame);
  addEventListener("message", e => {
    if (e.source !== frame.contentWindow || !e.data?.sv || !e.data.store) return;
    const json = JSON.stringify(e.data.store);
    if (json.length < 2e6 && Object.values(e.data.store).every(v => typeof v === "string")) localStorage.setItem(key, json);
  });
  frame.srcdoc = injectHead(html, STORAGE_SHIM(saved));

  $("#remix").hidden = false;
  $("#remix").onclick = () => {
    const name = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "shared-app"}.html`;
    localStorage.setItem("sv.code.import", JSON.stringify({ name, content: html }));
    location.href = "./code.html#remix";
  };
}
main();
