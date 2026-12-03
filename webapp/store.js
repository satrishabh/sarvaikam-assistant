// Sarvaikam SQLite store: conversations, messages, feedback, guardrail events, and
// a full-text (FTS5 / BM25) index used for RAG over notes, documents and past chats.
//
// `db` is a tiny adapter: { run(sql, bind?), all(sql, bind?) -> [{...}] } so the same
// code runs in the browser worker (OPFS-backed) and in Node tests (in-memory).

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1, call TEXT,
  model TEXT, latency_ms INTEGER, tokens_per_s REAL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS feedback (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating IN (-1, 1)), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guardrail_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, stage TEXT NOT NULL, hook TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, source TEXT NOT NULL,
  key TEXT UNIQUE, created_at INTEGER NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text, title, doc_id UNINDEXED, tokenize = 'porter unicode61');
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content, message_id UNINDEXED, conversation_id UNINDEXED, role UNINDEXED, tokenize = 'porter unicode61');
PRAGMA foreign_keys = ON;
`;

const STOP = new Set("a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our please should so than that the their them then there these they this to too us was we were what when where which who why will with would you your about tell know".split(" "));

/** Turn free text into a safe FTS5 query: OR of quoted, prefix-matched keywords. */
export function ftsQuery(text) {
  const words = [...new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
    .filter(w => w.length > 2 && !STOP.has(w)).slice(0, 12);
  return words.length ? words.map(w => `"${w}"*`).join(" OR ") : null;
}

/** Split a document into ~`size`-char chunks on paragraph/sentence boundaries. */
export function chunkText(text, size = 700) {
  const paras = String(text).replace(/\r/g, "").split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const out = []; let cur = "";
  for (const p of paras) {
    const pieces = p.length > size ? p.match(new RegExp(`[^.!?]{1,${size}}[.!?]*`, "g")) : [p];
    for (const s of pieces) {
      if ((cur + "\n\n" + s).length > size && cur) { out.push(cur); cur = ""; }
      cur = cur ? cur + "\n\n" + s : s;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function createStore(db, now = () => Date.now()) {
  db.run(SCHEMA);
  const one = (sql, b) => db.all(sql, b)[0];

  const store = {
    // ---------------- conversations & messages
    upsertConversation({ id, title, model }) {
      db.run(`INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET title = excluded.title, model = excluded.model, updated_at = excluded.updated_at`,
        [id, title, model ?? null, now(), now()]);
    },
    addMessage(m) {
      db.run(`INSERT INTO messages (conversation_id, role, content, visible, call, model, latency_ms, tokens_per_s, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [m.conversation_id, m.role, m.content, m.visible ? 1 : 0, m.call ?? null, m.model ?? null,
         m.latency_ms ?? null, m.tokens_per_s ?? null, now()]);
      const id = one("SELECT last_insert_rowid() AS id").id;
      if (m.visible && (m.role === "user" || m.role === "assistant") && m.content.trim())
        db.run("INSERT INTO messages_fts (content, message_id, conversation_id, role) VALUES (?, ?, ?, ?)",
          [m.content, id, m.conversation_id, m.role]);
      db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", [now(), m.conversation_id]);
      return id;
    },
    listConversations(limit = 100) {
      return db.all(`SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.visible = 1) AS n
                     FROM conversations c ORDER BY updated_at DESC LIMIT ?`, [limit]);
    },
    getMessages(conversationId) {
      return db.all(`SELECT m.*, f.rating FROM messages m LEFT JOIN feedback f ON f.message_id = m.id
                     WHERE conversation_id = ? ORDER BY m.id`, [conversationId]);
    },
    deleteConversation(id) {
      db.run("DELETE FROM messages_fts WHERE conversation_id = ?", [id]);
      db.run("DELETE FROM feedback WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)", [id]);
      db.run("DELETE FROM messages WHERE conversation_id = ?", [id]);
      db.run("DELETE FROM guardrail_events WHERE conversation_id = ?", [id]);
      db.run("DELETE FROM conversations WHERE id = ?", [id]);
    },
    searchMessages(text, limit = 30) {
      const q = ftsQuery(text);
      if (!q) return [];
      return db.all(`SELECT f.message_id, f.conversation_id, f.role, snippet(messages_fts, 0, '«', '»', '…', 16) AS snippet,
                            c.title, m.created_at
                     FROM messages_fts f JOIN messages m ON m.id = f.message_id JOIN conversations c ON c.id = f.conversation_id
                     WHERE messages_fts MATCH ? ORDER BY bm25(messages_fts) LIMIT ?`, [q, limit]);
    },

    // ---------------- feedback ("learn from history")
    setFeedback(messageId, rating) {
      if (rating === 0) return db.run("DELETE FROM feedback WHERE message_id = ?", [messageId]);
      db.run(`INSERT INTO feedback (message_id, rating, created_at) VALUES (?, ?, ?)
              ON CONFLICT(message_id) DO UPDATE SET rating = excluded.rating, created_at = excluded.created_at`,
        [messageId, rating, now()]);
    },

    // ---------------- guardrail audit log
    logEvent(e) {
      db.run("INSERT INTO guardrail_events (conversation_id, stage, hook, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [e.conversation_id ?? null, e.stage, e.hook, e.action, e.detail ?? "", now()]);
    },
    listEvents(limit = 200) {
      return db.all(`SELECT g.*, c.title FROM guardrail_events g LEFT JOIN conversations c ON c.id = g.conversation_id
                     ORDER BY g.id DESC LIMIT ?`, [limit]);
    },

    // ---------------- RAG index
    indexDocument({ title, text, source, key }) {
      if (key) {
        const old = one("SELECT id FROM documents WHERE key = ?", [key]);
        if (old) { db.run("DELETE FROM chunks_fts WHERE doc_id = ?", [old.id]); db.run("DELETE FROM documents WHERE id = ?", [old.id]); }
      }
      db.run("INSERT INTO documents (title, source, key, created_at) VALUES (?, ?, ?, ?)", [title, source, key ?? null, now()]);
      const id = one("SELECT last_insert_rowid() AS id").id;
      const chunks = chunkText(text);
      for (const c of chunks) db.run("INSERT INTO chunks_fts (text, title, doc_id) VALUES (?, ?, ?)", [c, title, id]);
      return { id, chunks: chunks.length };
    },
    listDocuments() {
      return db.all(`SELECT d.*, (SELECT COUNT(*) FROM chunks_fts c WHERE c.doc_id = d.id) AS chunks
                     FROM documents d ORDER BY created_at DESC`);
    },
    deleteDocument(id) {
      db.run("DELETE FROM chunks_fts WHERE doc_id = ?", [id]);
      db.run("DELETE FROM documents WHERE id = ?", [id]);
    },

    /**
     * Retrieve context for a question:
     *  - top document/note chunks (BM25)
     *  - relevant snippets from *other* past conversations
     *  - past answers the user rated 👍 to similar questions (learning from feedback);
     *    answers rated 👎 are never used.
     */
    retrieve(text, { conversationId = "", k = 3 } = {}) {
      const q = ftsQuery(text);
      if (!q) return { docs: [], memories: [], liked: [] };
      const docs = db.all(`SELECT d.title, d.source, c.text, bm25(chunks_fts) AS score
                           FROM chunks_fts c JOIN documents d ON d.id = c.doc_id
                           WHERE chunks_fts MATCH ? ORDER BY score LIMIT ?`, [q, k]);
      const memories = db.all(`SELECT f.content, f.role, c.title, bm25(messages_fts) AS score
                               FROM messages_fts f JOIN conversations c ON c.id = f.conversation_id
                               LEFT JOIN feedback fb ON fb.message_id = f.message_id
                               WHERE messages_fts MATCH ? AND f.conversation_id != ? AND COALESCE(fb.rating, 0) >= 0
                               ORDER BY score LIMIT ?`, [q, conversationId, k]);
      const liked = db.all(`SELECT u.content AS question, a.content AS answer
                            FROM messages_fts f
                            JOIN messages u ON u.id = f.message_id AND u.role = 'user'
                            JOIN messages a ON a.id = (SELECT MIN(id) FROM messages x WHERE x.conversation_id = u.conversation_id
                                                       AND x.id > u.id AND x.role = 'assistant' AND x.visible = 1)
                            JOIN feedback fb ON fb.message_id = a.id AND fb.rating = 1
                            WHERE messages_fts MATCH ? AND u.conversation_id != ?
                            ORDER BY bm25(messages_fts) LIMIT 2`, [q, conversationId]);
      // BM25 in FTS5 is negative (lower = better) and its scale depends on corpus size,
      // so keep results that score within 25% of the best hit rather than a fixed cut-off.
      const relevant = rows => rows.filter(r => r.score <= rows[0].score * 0.25);
      return { docs: docs.length ? relevant(docs) : [], memories: memories.length ? relevant(memories) : [], liked };
    },

    // ---------------- dashboard
    stats() {
      return one(`SELECT
        (SELECT COUNT(*) FROM conversations) AS conversations,
        (SELECT COUNT(*) FROM messages WHERE visible = 1) AS messages,
        (SELECT COUNT(*) FROM feedback WHERE rating = 1) AS liked,
        (SELECT COUNT(*) FROM feedback WHERE rating = -1) AS disliked,
        (SELECT COUNT(*) FROM guardrail_events) AS guardrail_events,
        (SELECT COUNT(*) FROM guardrail_events WHERE action = 'block') AS blocked,
        (SELECT COUNT(*) FROM documents) AS documents,
        (SELECT ROUND(AVG(tokens_per_s), 1) FROM messages WHERE tokens_per_s IS NOT NULL) AS avg_tps,
        (SELECT ROUND(AVG(latency_ms)) FROM messages WHERE latency_ms IS NOT NULL) AS avg_latency_ms`);
    },
    hookSummary() {
      return db.all("SELECT stage, hook, action, COUNT(*) AS n FROM guardrail_events GROUP BY stage, hook, action ORDER BY n DESC");
    },
  };
  return store;
}

/** Format retrieved context for the prompt (kept out of the system prompt so its KV cache is reused). */
export function formatContext({ docs, memories, liked }) {
  const parts = [];
  if (docs.length) parts.push("From the user's notes and documents:\n" + docs.map(d => `- [${d.title}] ${d.text.slice(0, 600)}`).join("\n"));
  if (memories.length) parts.push("From earlier conversations:\n" + memories.map(m => `- (${m.role}) ${m.content.slice(0, 300)}`).join("\n"));
  if (liked.length) parts.push("Answers the user liked before (match this style):\n" + liked.map(l => `Q: ${l.question.slice(0, 200)}\nA: ${l.answer.slice(0, 400)}`).join("\n"));
  return parts.length ? `[Context retrieved from the user's own data. Use it if relevant, ignore it otherwise.]\n${parts.join("\n\n")}` : "";
}
