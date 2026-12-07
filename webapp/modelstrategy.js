// Claude model strategy: pick the model and effort for each request from its context, instead of one
// fixed model. Haiku for quick, simple work; Sonnet for everyday chat; Opus for code, images, long
// context, multi-step tool use and hard reasoning. A model pinned in 🔑 API keys always wins.
//
// Each strategy is {test(ctx) → reason string | null, pick}; the first that matches decides. Add or
// reorder strategies here; nothing else needs to change.

export const CLAUDE = {
  quick:    { model: "claude-haiku-5-5",  effort: "low",    label: "Haiku · quick" },
  everyday: { model: "claude-sonnet-5-5", effort: "low",    label: "Sonnet · everyday" },
  deep:     { model: "claude-opus-5-5",   effort: "medium", label: "Opus · deep" },
  hard:     { model: "claude-opus-5-5",   effort: "high",   label: "Opus · hard" },
};

const HARD_WORDS = /\b(debug|stack ?trace|traceback|exception|segfault|race condition|deadlock|prove|proof|derive|architect(ure)?|system design|design (a|the)|refactor|optimi[sz]e|performance|complexity|security|vulnerab|threat model|migrat(e|ion)|trade-?offs?|compare|analy[sz]e|analysis|strategy|plan (for|out|my)|step[- ]by[- ]step|root cause|why (does|is|did|do|won't|doesn't)|contract|legal|tax|financial model)\b/i;
const THINK_HARD = /\b(think (hard|carefully|deeply)|be thorough|in depth|in-depth|very carefully|exhaustive)\b/i;
const CODE = /```|\b(function|const|let|class|def|import|return|public static|SELECT .* FROM)\b[\s\S]*[;{}()]/;
const SMALL_TALK = /^(hi|hello|hey|namaste|thanks|thank you|ok(ay)?|cool|great|good (morning|night|evening)|bye)[\s!.?🙏🙂😀]*$/i;

const textOf = c => typeof c === "string" ? c : Array.isArray(c) ? c.map(p => p?.text ?? "").join(" ") : "";
const hasImage = msgs => msgs.some(m => Array.isArray(m.content) && m.content.some(p => p?.type === "image_url" || p?.type === "image"));

/** What the strategies look at, derived once from a chat-completions style request. */
export function contextOf(req = {}) {
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  // Tool results come back as tool messages or user messages holding <tool_response>: those aren't the user talking.
  const isTool = m => m.role === "tool" || (m.role === "user" && /^\s*<tool_response>/.test(textOf(m.content)));
  let at = msgs.length - 1; while (at >= 0 && !(msgs[at].role === "user" && !isTool(msgs[at]))) at--;
  const last = at >= 0 ? textOf(msgs[at].content) : "";
  const total = msgs.reduce((n, m) => n + textOf(m.content).length, 0);
  const toolRounds = msgs.slice(at + 1).filter(isTool).length;   // rounds taken in this turn only
  return { task: req.task || "chat", last: last.trim(), total, images: hasImage(msgs), toolRounds };
}

export const STRATEGIES = [
  { pick: "quick",    test: c => c.task === "fast" ? "background task (title, extraction, completion)" : null },
  { pick: "hard",     test: c => THINK_HARD.test(c.last) ? "asked for careful thinking" : c.total > 150_000 ? "very long context" : null },
  { pick: "deep",     test: c => c.task === "code" ? "code" : c.task === "vision" || c.images ? "reading an image" : null },
  { pick: "deep",     test: c => CODE.test(c.last) ? "code in the message" : HARD_WORDS.test(c.last) ? "hard question" : null },
  { pick: "deep",     test: c => c.total > 40_000 ? "long context" : c.toolRounds >= 2 ? "multi-step tool use" : c.last.length > 1500 ? "long message" : null },
  { pick: "quick",    test: c => c.last.length <= 40 && SMALL_TALK.test(c.last) ? "small talk" : null },
  { pick: "everyday", test: () => "everyday chat" },
];

/** → {model, effort, tier, label, why} */
export function pickClaude(req, strategies = STRATEGIES) {
  const ctx = contextOf(req);
  for (const s of strategies) {
    const why = s.test(ctx);
    if (why) return { ...CLAUDE[s.pick], tier: s.pick, why };
  }
  return { ...CLAUDE.everyday, tier: "everyday", why: "default" };
}
