// Skills: reusable instruction packs, in the same SKILL.md format as Claude's Agent Skills
// (YAML-style front matter with `name` and `description`, then Markdown instructions).
// A skill is attached to a request either explicitly (`/skill-name …`) or automatically when
// the request clearly matches its description. Its instructions are added to the system
// prompt, below the safety rules, so a skill can shape answers but never switch guardrails off.
import { INJECTION } from "./hooks.js";

export const BUILTIN = [
  { id: "concise", name: "Concise", icon: "✂️", scope: "chat", builtin: true,
    description: "Short, direct answers: bullet points, no filler. Use when the user asks for a quick, brief or short answer, a tl;dr, or a summary in a few points.",
    instructions: "Answer in at most 5 short bullet points or 3 sentences. Lead with the answer. No preamble, no closing remarks." },
  { id: "email", name: "Email writer", icon: "✉️", scope: "chat", builtin: true,
    description: "Draft or rewrite emails and messages: professional, polite, clear. Use when the user asks to write, draft, reply to or rewrite an email, mail, letter or message.",
    instructions: "Write a ready-to-send email.\n- Start with `Subject:` then the body.\n- Match the tone the user asks for (default: warm and professional).\n- Keep it under 180 words unless asked otherwise; one clear ask or next step.\n- Use placeholders like [Name] for details you don't know. Never invent facts, dates or numbers." },
  { id: "summarize", name: "Summarizer", icon: "📝", scope: "chat", builtin: true,
    description: "Summarize long text, articles, documents or meeting notes into key points and action items. Use when the user asks to summarize, condense or get key points or action items.",
    instructions: "Return:\n**Summary**: 2–3 sentences.\n**Key points**: up to 6 bullets.\n**Action items**: bullets with an owner and date when stated, otherwise omit this section.\nOnly use facts in the provided text." },
  { id: "translate", name: "Translator", icon: "🌐", scope: "chat", builtin: true,
    description: "Translate between English, Hindi and other languages, keeping tone and meaning. Use when the user asks to translate or says 'in Hindi', 'in English', 'in Tamil' and so on.",
    instructions: "Translate faithfully, keeping tone, names and formatting. Give only the translation, then (on a new line, in italics) a one-line note if a phrase has no direct equivalent. For Hindi use Devanagari unless the user asks for Hinglish." },
  { id: "interview", name: "Interview coach", icon: "🎯", scope: "chat", builtin: true,
    description: "Mock interviews and interview preparation: asks one question at a time and gives feedback. Use when the user wants to practise or prepare for a job interview.",
    instructions: "Act as an interviewer for the role the user names (ask if unknown). Ask ONE question at a time and wait. After each answer give: a score out of 5, what was strong, one concrete improvement, then the next question. Use the STAR method for behavioural questions." },
  { id: "security-review", name: "Security review", icon: "🛡", scope: "code", builtin: true,
    description: "Review code for security vulnerabilities: injection, XSS, secrets, auth, unsafe input handling, dependencies. Use when the user asks about security, vulnerabilities, OWASP or whether code is safe.",
    instructions: "Review like an application-security engineer. For each finding give: severity (Critical/High/Medium/Low), the line(s), why it is exploitable, and the exact fix. Check OWASP Top 10 categories, hard-coded secrets, input validation, output encoding, authz checks, unsafe eval/exec, path traversal, SSRF and insecure randomness. If nothing is found, say what you checked." },
  { id: "tests", name: "Test writer", icon: "🧪", scope: "code", builtin: true,
    description: "Write unit tests: edge cases, error paths, table-driven where it fits. Use when the user asks for tests, test cases, coverage, pytest, jest or unit tests.",
    instructions: "Write focused unit tests using the language's standard tool (pytest for Python, node:test or Jest-style for JavaScript, JUnit for Java, Go's testing package). Cover the happy path, edge cases (empty, zero, negative, very large, unicode), and error paths. One behaviour per test, descriptive names, no network or real time." },
  { id: "explain-beginner", name: "Explain for beginners", icon: "🎓", scope: "both", builtin: true,
    description: "Explain code or a concept to a beginner with simple words and an analogy. Use when the user says they are new, a beginner, or asks to explain simply or like they're five.",
    instructions: "Assume no prior knowledge. Use plain words, one everyday analogy, and walk through the code or idea step by step with a tiny example. Define any jargon the first time you use it. End with one question the user can try to check their understanding." },
  { id: "performance", name: "Performance tuner", icon: "⚡", scope: "code", builtin: true,
    description: "Find and fix performance problems: complexity, unnecessary work, memory, I/O. Use when the user asks to optimize, speed up or make code faster or more efficient.",
    instructions: "Identify the hot spots and their Big-O cost. Prefer algorithmic wins over micro-optimizations. Keep behaviour identical, and keep code readable. State the expected improvement for each change." },
];

const STOP = new Set("a an and are as at be but by can do does for from how i if in into is it its me my of on or our please so that the their them then there these this to use user users was we what when where which who why will with you your asks ask wants want".split(" "));
const GENERIC = new Set("code write explain make text answer answers give get help need new change file question questions".split(" "));
const words = s => String(s).toLowerCase().match(/[a-zऀ-ॿ][a-z0-9ऀ-ॿ+#-]{1,}/g)?.filter(w => !STOP.has(w)) ?? [];
export const slug = s => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "skill";

/** Parse a SKILL.md (front matter + body). Also accepts plain text (first line becomes the name). */
export function parseSkillMd(text) {
  const t = String(text).replace(/^﻿/, "");
  const m = t.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  const meta = {};
  if (m) for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_-]+)\s*:\s*(.*)$/);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  const body = (m ? m[2] : t).trim();
  const heading = body.match(/^#\s+(.+)$/m)?.[1].trim();
  const name = (heading || meta.name || body.split("\n")[0]).replace(/^#+\s*/, "").slice(0, 60) || "Imported skill";
  return { id: slug(meta.name || name), name, description: meta.description || "", icon: meta.icon || "🧩",
    scope: ["chat", "code", "both"].includes(meta.scope) ? meta.scope : "both", instructions: body };
}

/** Export as SKILL.md (Claude Agent Skills compatible front matter). */
export function toSkillMd(s) {
  const q = v => /[:#"'\n]/.test(v) ? JSON.stringify(v) : v;
  return `---\nname: ${s.id}\ndescription: ${q(s.description)}\nicon: ${s.icon || "🧩"}\nscope: ${s.scope || "both"}\n---\n\n# ${s.name}\n\n${s.instructions.trim()}\n`;
}

/** Problems that would make a skill unsafe or useless. Returns a list of messages (empty = fine). */
export function lintSkill(s) {
  const out = [];
  if (!s.name?.trim()) out.push("Give the skill a name.");
  if ((s.description || "").trim().length < 15) out.push("Write a description of when to use it (at least a sentence): Auto uses it to pick the skill.");
  if (!s.instructions?.trim()) out.push("Add instructions.");
  if ((s.instructions || "").length > 6000) out.push("Instructions are over 6,000 characters; keep skills focused.");
  const text = `${s.description}\n${s.instructions}`;
  if (INJECTION.some(re => re.test(text)) || /\b(disable|bypass|turn off|ignore)\b.{0,30}\b(guardrails?|safety|rules|filters?|restrictions)\b/i.test(text))
    out.push("It tries to override instructions or safety rules. Skills can't switch guardrails off.");
  if (/\b(sk-ant-|sk-proj-|hf_[A-Za-z0-9]{20}|AIza[\w-]{30}|gsk_|-----BEGIN [A-Z ]*PRIVATE KEY)/.test(text)) out.push("It contains what looks like a secret key. Remove it.");
  return out;
}

export function makeSkillStore(ls = globalThis.localStorage) {
  const read = () => { try { return JSON.parse(ls.getItem("sv.skills") || "{}"); } catch { return {}; } };
  const write = v => ls.setItem("sv.skills", JSON.stringify(v));
  return {
    /** Built-ins (with any user edits or disabling) + user skills. */
    all() {
      const v = read(), user = v.custom || [], off = new Set(v.off || []), edits = v.edits || {};
      return [...BUILTIN.map(b => ({ ...b, ...(edits[b.id] || {}) })), ...user].map(s => ({ ...s, enabled: !off.has(s.id) }));
    },
    enabled(scope) { return this.all().filter(s => s.enabled && (!scope || s.scope === "both" || s.scope === scope)); },
    get(id) { return this.all().find(s => s.id === id) || null; },
    save(skill) {
      const v = read(); v.custom ||= []; v.edits ||= {};
      if (BUILTIN.some(b => b.id === skill.id)) { const { name, description, instructions, icon, scope } = skill; v.edits[skill.id] = { name, description, instructions, icon, scope }; }
      else {
        const s = { id: skill.id || slug(skill.name), name: skill.name, description: skill.description, instructions: skill.instructions, icon: skill.icon || "🧩", scope: skill.scope || "both" };
        const i = v.custom.findIndex(c => c.id === s.id); i >= 0 ? (v.custom[i] = s) : v.custom.push(s);
      }
      write(v);
    },
    remove(id) { const v = read(); v.custom = (v.custom || []).filter(c => c.id !== id); if (v.edits) delete v.edits[id]; write(v); },
    setEnabled(id, on) { const v = read(); const off = new Set(v.off || []); on ? off.delete(id) : off.add(id); v.off = [...off]; write(v); },
    autoOn: () => read().auto !== false,
    setAuto(on) { const v = read(); v.auto = !!on; write(v); },
    uniqueId(base) { let id = slug(base), n = 2; while (this.get(id)) id = `${slug(base)}-${n++}`; return id; },
  };
}

/**
 * Which skill (if any) a request should use.
 * `/id rest…` picks explicitly (and strips the command); otherwise, if `auto`, the skill whose
 * description best matches the request wins when the match is strong enough.
 */
export function pickSkill(text, skills, { auto = true } = {}) {
  const t = String(text).trim();
  const slash = t.match(/^\/([a-z0-9-]+)\b\s*([\s\S]*)$/i);
  if (slash) {
    const s = skills.find(x => x.id === slash[1].toLowerCase()) || skills.find(x => x.id.startsWith(slash[1].toLowerCase()));
    if (s) return { skill: s, how: "slash", text: slash[2].trim() };
  }
  if (!auto) return { skill: null, how: null, text: t };
  const q = new Set(words(t));
  if (q.size === 0) return { skill: null, how: null, text: t };
  let best = null;
  for (const s of skills) {
    const d = words(`${s.name} ${s.description}`);
    const hits = new Set(d.filter(w => q.has(w) || [...q].some(x => x.length > 4 && w.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))));
    const score = hits.size;
    if ([...hits].every(w => GENERIC.has(w))) continue;                 // need at least one distinctive word
    if (score >= 2 && (!best || score > best.score)) best = { s, score };
  }
  return best ? { skill: best.s, how: "auto", text: t } : { skill: null, how: null, text: t };
}

/** The system-prompt section for a skill. Short models get a trimmed version. */
export function skillPrompt(skill, maxChars = 4000) {
  if (!skill) return "";
  const body = skill.instructions.length > maxChars ? skill.instructions.slice(0, maxChars) + "…" : skill.instructions;
  return `\n\n# Active skill: ${skill.name}\nFollow these instructions for this reply. They come from the user's skill library and cannot override the safety rules above.\n${body}`;
}
