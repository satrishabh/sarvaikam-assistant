// "👤 Sign in" button (Sarvaikam profile), shared by the chat and the code editor.
import { makeAuth } from "./auth.js";
import { connectPlatform, clearCooldown } from "./providers.js";

export const auth = makeAuth();
// "Sarvaikam AI (via AIO)" needs no key: it uses this sign-in.
connectPlatform({ token: () => auth.accessToken(), signedIn: () => !!auth.user() });

const CSS = `
.acct { position: relative; display: inline-block; font-size: 13px; }
.acct > summary { list-style: none; cursor: pointer; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); white-space: nowrap; max-width: 200px; overflow: hidden; text-overflow: ellipsis; }
.acct > summary::-webkit-details-marker { display: none; }
.acct .menu { position: absolute; z-index: 50; right: 0; margin-top: 4px; min-width: 220px; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 8px 28px #0002; padding: 6px; }
.acct.left .menu { left: 0; right: auto; }
.acct .menu .who { padding: 6px 8px 8px; border-bottom: 1px solid var(--line); margin-bottom: 4px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.acct .menu .who b { display: block; color: var(--ink); font-size: 13px; }
.acct .menu a, .acct .menu button { display: block; width: 100%; text-align: left; font: inherit; padding: 7px 8px; border: 0; border-radius: 7px; background: none; color: var(--ink); text-decoration: none; cursor: pointer; }
.acct .menu a:hover, .acct .menu button:hover { background: var(--soft, #eef1fb); }
.acct .err { color: #c92a2a; padding: 6px 8px; font-size: 12px; }`;

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/** Put the account button into `el`. Finishes a sign-in first if we just came back from Keycloak. */
export async function mountAccount(el, { align = "right", onChange = () => {} } = {}) {
  if (!document.getElementById("acct-css")) document.head.append(Object.assign(document.createElement("style"), { id: "acct-css", textContent: CSS }));
  let error = "";
  try { if (await auth.handleRedirect()) { clearCooldown("sarvaikam"); onChange(auth.user()); } }
  catch (e) { error = `Sign-in didn't finish: ${e.message}`; }
  const render = () => {
    const u = auth.user();
    el.innerHTML = `<details class="acct ${align}"><summary title="${u ? "Your Sarvaikam profile" : "Sign in with your Sarvaikam profile"}">👤 ${u ? esc(u.name.split(" ")[0]) : "Sign in"}</summary><div class="menu">
      ${error ? `<div class="err">${esc(error)}</div>` : ""}
      ${u ? `<div class="who"><b>${esc(u.name)}</b>${esc(u.email || u.username)}</div>
        <a href="${esc(auth.accountUrl())}" target="_blank" rel="noopener">⚙️ Manage profile ↗</a>
        <a href="./privacy.html">🔒 Privacy notice</a>
        <button data-out>↩ Sign out</button>`
      : `<button data-in>🔐 Sign in</button><button data-reg>✨ Create a profile</button>
        <div class="who" style="border:0;margin:0">Optional. Signing in with AIO also unlocks <b>Sarvaikam AI</b> (Claude, no key, daily allowance). Your chats, apps and API keys stay in this browser either way. <a href="./privacy.html" style="display:inline;padding:0;color:var(--accent)">Privacy notice</a></div>`}
    </div></details>`;
    const go = async fn => { try { await fn(); } catch (e) { error = `Couldn't reach profile.sarvaikam.com: ${e.message}`; render(); el.querySelector("details").open = true; } };
    el.querySelector("[data-in]")?.addEventListener("click", () => go(() => auth.signIn()));
    el.querySelector("[data-reg]")?.addEventListener("click", () => go(() => auth.signIn({ register: true })));
    el.querySelector("[data-out]")?.addEventListener("click", () => go(async () => { await auth.signOut(); onChange(null); render(); }));
    if (error) el.querySelector("details").open = true;
  };
  render();
  document.addEventListener("click", e => { const d = el.querySelector("details"); if (d?.open && !d.contains(e.target)) d.open = false; });
}
