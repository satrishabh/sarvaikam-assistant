// "Your data" in Settings (DPDP Act 2023): the privacy notice, download everything, product-email consent,
// and erase the copy on AIO. Clearing this browser is the existing "Clear my data".
import { auth } from "./authui.js";
import { makeWorkspaceClient, makeMailClient, exportBundle, eraseAio, setConsent } from "./workspace.js";

const MAIL_NOTICE = "Get product emails from Sarvaikam?\n\nShared: your account's email address.\nWhere: the AIO platform and its email provider.\nWhy: to tell you when you've used most or all of your daily Sarvaikam AI allowance (at most once a day each).\nKept: only while this is on. Every email has a one-click unsubscribe.\n\nDetails: Privacy notice.";

/** Mount into `el`. `chats` (optional) is the chat page's chats document, so the download includes them. */
export function mountYourData(el, { chats = null } = {}) {
  const token = () => auth.accessToken();
  const client = makeWorkspaceClient({ token }), mail = makeMailClient({ token });
  let msg = "", mailState = null;
  const render = () => {
    const signed = !!auth.user();
    el.innerHTML = `<a href="./privacy.html">Privacy notice</a> · <button class="link" data-dl>Download my data</button>
      ${signed ? ` · <button class="link" data-erase>Delete my data on AIO</button>` : ""}
      ${signed && mailState?.available ? `<div style="margin-top:6px"><label><input type="checkbox" data-mail ${mailState.productMails ? "checked" : ""}> ✉️ Email me when my Sarvaikam AI allowance is nearly or fully used</label></div>` : ""}
      ${msg ? `<div style="color:var(--muted);font-size:12px;margin-top:4px">${msg.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))}</div>` : ""}`;
    el.querySelector("[data-dl]").onclick = download;
    el.querySelector("[data-erase]")?.addEventListener("click", erase);
    el.querySelector("[data-mail]")?.addEventListener("change", e => toggleMail(e.target));
  };
  const say = t => { msg = t; render(); };

  async function download() {
    say("Preparing…");
    try {
      const signed = !!auth.user();
      const bundle = await exportBundle({ chats, client: signed ? client : null, mail: signed ? mail : null });
      const a = Object.assign(document.createElement("a"), {
        href: URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" })),
        download: `sarvaikam-my-data-${new Date().toISOString().slice(0, 10)}.json` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      say("Downloaded. API keys and sign-in tokens are left out.");
    } catch (e) { say(`Download didn't finish: ${e.message}`); }
  }

  async function erase() {
    if (!confirm("Delete everything Sarvaikam keeps for you on AIO: your synced copy and your email choice? Sync turns off. This browser keeps its own data (use Clear my data for that).")) return;
    say("Deleting…");
    try {
      const gone = await eraseAio(client, { mail: mailState?.available ? mail : null });
      mailState = mailState && { ...mailState, productMails: false };
      say(gone.length ? `Deleted on AIO: ${gone.join(", ")}. Sync is off.` : "Nothing was stored on AIO. Sync is off.");
    } catch (e) { say(`Deleting didn't finish: ${e.message}`); }
  }

  async function toggleMail(box) {
    const on = box.checked;
    if (on && !confirm(MAIL_NOTICE)) { box.checked = false; return; }
    try {
      mailState = await mail.set(on);
      setConsent("productMail", on);
      say(on ? `Emails on (to ${mailState.email}).` : "Emails off; the address kept for them is deleted.");
    } catch (e) { box.checked = !on; say(e.message); }
  }

  render();
  if (auth.user()) mail.get().then(s => { mailState = s; render(); }).catch(() => {});
}
