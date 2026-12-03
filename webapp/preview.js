// Shared by the editor (code.js) and the share page (play.js): scripts injected into sandboxed
// previews, share-link packing, and saved versions of files.

/** Sends console output and errors to the parent page. */
export const CONSOLE_SHIM = `<script>(()=>{const s=(l,a)=>parent.postMessage({sv:1,level:l,text:a.map(x=>{try{return x!==null&&typeof x==="object"?JSON.stringify(x):String(x)}catch{return String(x)}}).join(" ")},"*");
for(const l of ["log","info","warn","error"]){const o=console[l];console[l]=(...a)=>{s(l==="info"?"log":l,a);o.apply(console,a)}}
addEventListener("error",e=>s("error",[e.message+" (line "+e.lineno+")"]));addEventListener("unhandledrejection",e=>s("error",["Unhandled: "+(e.reason?.message||e.reason)]));})()<\/script>`;

/**
 * Previews are sandboxed (no allow-same-origin), so they can't reach the site's storage, where the
 * user's API keys live. Apps get a localStorage stand-in instead; changes are posted to the parent,
 * which saves them under a key of its choosing.
 */
export const STORAGE_SHIM = data => `<script>(()=>{let d=${JSON.stringify(data ?? {}).replace(/</g, "\\u003c")};const save=()=>parent.postMessage({sv:1,store:d},"*");
const s={getItem:k=>Object.prototype.hasOwnProperty.call(d,k)?d[k]:null,setItem:(k,v)=>{d[k]=String(v);save()},removeItem:k=>{delete d[k];save()},clear:()=>{d={};save()},key:i=>Object.keys(d)[i]??null,get length(){return Object.keys(d).length}};
for(const n of["localStorage","sessionStorage"])try{Object.defineProperty(window,n,{value:s,configurable:true})}catch{}})()<\/script>`;

/** Point-and-edit: when the parent turns it on, hovering outlines elements and a click reports the element. */
export const PICK_SHIM = `<script>(()=>{let on=false,last=null;const st=document.createElement("style");st.textContent="[data-sv-hover]{outline:2px solid #3a5ccc!important;outline-offset:2px;cursor:crosshair!important}";
const clear=()=>{last&&last.removeAttribute("data-sv-hover");last=null};
const stop=()=>{on=false;clear();st.remove()};
addEventListener("message",e=>{if(e.source!==parent||!e.data||e.data.svPick===undefined)return;if(e.data.svPick){on=true;(document.head||document.documentElement).append(st)}else stop()});
addEventListener("mouseover",e=>{if(!on)return;clear();last=e.target;last.setAttribute("data-sv-hover","")},true);
addEventListener("keydown",e=>{if(on&&e.key==="Escape"){stop();parent.postMessage({sv:1,picked:null},"*")}},true);
const path=el=>{const p=[];for(;el&&el.nodeType===1&&el!==document.documentElement;el=el.parentElement){let s=el.tagName.toLowerCase();if(el.id){p.unshift(s+"#"+el.id);break}const c=[...el.classList].slice(0,2);if(c.length)s+="."+c.join(".");p.unshift(s)}return p.join(" > ")};
for(const t of["click","mousedown","mouseup","submit"])addEventListener(t,e=>{if(!on)return;e.preventDefault();e.stopPropagation();if(t!=="click")return;const el=e.target;stop();
const h=el.outerHTML;parent.postMessage({sv:1,picked:{tag:el.tagName.toLowerCase(),text:(el.innerText||"").trim().slice(0,80),html:h.length>800?h.slice(0,800)+"…":h,path:path(el)}},"*")},true);})()<\/script>`;

const b64url = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));

/** Compress an app into URL-safe text for a share link (#z=…). No server involved. */
export async function packApp(html) {
  const stream = new Blob([new TextEncoder().encode(html)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return b64url(new Uint8Array(await new Response(stream).arrayBuffer()));
}
export async function unpackApp(z) {
  const stream = new Blob([unb64url(z)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(stream).text();
}

/** Saved versions of a file (newest first), kept in this browser. */
export function makeVersions(ls = globalThis.localStorage, { max = 12, maxChars = 150000 } = {}) {
  const key = n => `sv.code.versions:${n}`;
  const read = n => { try { return JSON.parse(ls.getItem(key(n)) || "[]"); } catch { return []; } };
  const write = (n, v) => { for (const keep of [v.length, 4, 1]) { try { ls.setItem(key(n), JSON.stringify(v.slice(0, keep))); return true; } catch { /* storage full: keep fewer */ } } return false; };
  return {
    list: n => read(n),
    add(n, content, label) {
      if (!content.trim() || content.length > maxChars) return false;
      const v = read(n);
      if (v[0]?.content === content) return false;
      v.unshift({ t: Date.now(), label: String(label).slice(0, 100), content });
      return write(n, v.slice(0, max));
    },
    rename(a, b) { const v = ls.getItem(key(a)); if (v) { ls.setItem(key(b), v); ls.removeItem(key(a)); } },
    remove(n) { ls.removeItem(key(n)); },
  };
}

/** "3 min ago" */
export function ago(t, now = Date.now()) {
  const s = Math.round((now - t) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
}
