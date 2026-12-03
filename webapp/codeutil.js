// Pure helpers for the code editor (tested in codeutil.test.mjs).

export const LANGS = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
  py: "python", html: "html", htm: "html", css: "css", json: "json", md: "markdown", sql: "sql",
  java: "java", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", rs: "rust", php: "php", go: "go",
  sh: "bash", rb: "ruby", kt: "kotlin", swift: "swift", yaml: "yaml", yml: "yaml", txt: "text",
};
export const langFor = name => LANGS[(name.split(".").pop() || "").toLowerCase()] || "text";

/** Questions get an answer; everything else is treated as a change request. */
export function intentOf(text) {
  const t = text.trim().toLowerCase();
  if (/\?\s*$/.test(t)) return "ask";
  if (/^(what|why|how|when|where|which|who|explain|describe|summari[sz]e|review|does|do|is|are|can|could|should|would|tell me|walk me)\b/.test(t)) return "ask";
  return "edit";
}

/** The code the model returned: the longest fenced block (models often add small usage snippets). */
export function extractCode(text) {
  const blocks = [...String(text).matchAll(/```[^\n`]*\n([\s\S]*?)```/g)].map(m => m[1]);
  if (!blocks.length) {
    const open = String(text).match(/```[^\n`]*\n([\s\S]*)$/);          // unterminated final block
    return open ? open[1].replace(/\n$/, "") : null;
  }
  return blocks.sort((a, b) => b.length - a.length)[0].replace(/\n$/, "");
}

/** While streaming, show prose and collapse code to a progress line. */
export function streamingView(text) {
  let out = "", rest = String(text), inCode = false;
  for (const part of rest.split(/(```[^\n`]*\n?)/)) {
    if (/^```/.test(part)) { inCode = !inCode; continue; }
    if (inCode) { const n = part.split("\n").length; out += `\n\n⌨️ _writing code… ${n} line${n > 1 ? "s" : ""}_\n\n`; }
    else out += part;
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** Tidy a completion: no fences, no echoed prefix or suffix, at most `maxLines`. */
export function cleanCompletion(raw, prefix, suffix, maxLines = 16) {
  let t = String(raw).replace(/<think>[\s\S]*?(<\/think>|$)/g, "");
  const fenced = t.match(/```[^\n]*\n([\s\S]*?)(```|$)/);
  if (fenced) t = fenced[1];
  t = t.replace(/<\/?CURSOR>|<CURSOR\/?>/g, "");
  const lastLine = prefix.slice(prefix.lastIndexOf("\n") + 1);
  if (lastLine.trim() && t.startsWith(lastLine)) t = t.slice(lastLine.length);   // model repeated the current line
  const sufHead = suffix.split("\n")[0];
  if (sufHead.trim() && t.endsWith(sufHead)) t = t.slice(0, -sufHead.length);
  const nextLines = suffix.replace(/^[^\n]*\n/, "").split("\n").map(s => s.trim()).filter(Boolean);
  let lines = t.split("\n");
  if (nextLines.length) {                                                       // stop where it rejoins existing code
    const at = lines.findIndex((l, i) => i > 0 && l.trim() && l.trim() === nextLines[0]);
    if (at > 0) lines = lines.slice(0, at);
  }
  t = lines.slice(0, maxLines).join("\n").replace(/\s+$/, "");
  if (!t.trim()) return "";
  if (t.includes("\n") && /^\s*[)\]}]/.test(sufHead)) t += "\n";           // keep an auto-closed bracket on its own line
  return t;
}

/** Line diff (LCS). Returns [{op: " " | "+" | "-", line}]. */
export function diffLines(a, b) {
  const A = a.split("\n"), B = b.split("\n");
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let e = 0; while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
  const a2 = A.slice(s, A.length - e), b2 = B.slice(s, B.length - e);
  const head = A.slice(0, s).map(line => ({ op: " ", line })), tail = A.slice(A.length - e).map(line => ({ op: " ", line }));
  if (a2.length * b2.length > 4e6) return [...head, ...a2.map(line => ({ op: "-", line })), ...b2.map(line => ({ op: "+", line })), ...tail];
  const n = a2.length, m = b2.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const mid = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (a2[i] === b2[j]) { mid.push({ op: " ", line: a2[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ op: "-", line: a2[i++] });
    else mid.push({ op: "+", line: b2[j++] });
  }
  while (i < n) mid.push({ op: "-", line: a2[i++] });
  while (j < m) mid.push({ op: "+", line: b2[j++] });
  return [...head, ...mid, ...tail];
}

/** Keep only changed lines plus `ctx` lines of context; gaps become {op: "…"}. */
export function hunks(diff, ctx = 3) {
  const keep = diff.map((d, i) => d.op !== " " ? i : -1).filter(i => i >= 0);
  if (!keep.length) return [];
  const show = new Set(); for (const k of keep) for (let i = k - ctx; i <= k + ctx; i++) show.add(i);
  const out = []; let gap = false;
  diff.forEach((d, i) => { if (show.has(i)) { out.push(d); gap = false; } else if (!gap) { out.push({ op: "…", line: "" }); gap = true; } });
  return out;
}

export const diffStats = diff => ({ added: diff.filter(d => d.op === "+").length, removed: diff.filter(d => d.op === "-").length });
