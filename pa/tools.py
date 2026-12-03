"""Tools the assistant can call. Each tool = JSON schema + Python function.

All data lives in ./data as plain JSON / Markdown, so it's easy to inspect.
"""

from __future__ import annotations

import ast
import datetime as dt
import html
import json
import math
import operator
import os
import re
import urllib.parse
import urllib.request
from pathlib import Path

from . import DATA_DIR, load_config

NOTES = DATA_DIR / "notes"
TASKS = DATA_DIR / "tasks.json"
MEMORY = DATA_DIR / "memory.json"
UA = "sarvaikam/0.1 (local MLX assistant; python-urllib)"


def _load(p: Path, default):
    return json.loads(p.read_text()) if p.exists() else default


def _save(p: Path, obj) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False))
    tmp.replace(p)


# ---------------- memory (always injected into the system prompt) ----------------
def memories() -> list[str]:
    return _load(MEMORY, [])


def remember(fact: str) -> str:
    m = memories()
    if fact not in m:
        m.append(fact)
        _save(MEMORY, m)
    return f"Saved to long-term memory (#{m.index(fact) + 1})."


def forget(number: int) -> str:
    m = memories()
    if not 1 <= number <= len(m):
        return "No memory with that number."
    gone = m.pop(number - 1)
    _save(MEMORY, m)
    return f"Forgot: {gone}"


# ---------------- tasks ----------------
def add_task(text: str, due: str = "") -> str:
    t = _load(TASKS, [])
    tid = max([x["id"] for x in t], default=0) + 1
    t.append({"id": tid, "text": text, "due": due, "done": False,
              "created": dt.datetime.now().isoformat(timespec="minutes")})
    _save(TASKS, t)
    return f"Task #{tid} added."


def list_tasks(include_done: bool = False) -> str:
    t = [x for x in _load(TASKS, []) if include_done or not x["done"]]
    if not t:
        return "No tasks."
    return "\n".join(f"#{x['id']} [{'x' if x['done'] else ' '}] {x['text']}"
                     + (f" (due {x['due']})" if x.get("due") else "") for x in t)


def complete_task(id: int) -> str:
    t = _load(TASKS, [])
    for x in t:
        if x["id"] == id:
            x["done"] = True
            _save(TASKS, t)
            return f"Task #{id} marked done."
    return f"No task #{id}."


# ---------------- notes ----------------
def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60] or "note"


def save_note(title: str, content: str) -> str:
    NOTES.mkdir(parents=True, exist_ok=True)
    p = NOTES / f"{_slug(title)}.md"
    p.write_text(f"# {title}\n\n{content}\n")
    return f"Note saved: {p.name}"


def search_notes(query: str) -> str:
    words = [w for w in query.lower().split() if w]
    hits = []
    for p in sorted(NOTES.glob("*.md")):
        txt = p.read_text()
        score = sum(txt.lower().count(w) for w in words)
        if score or not words:
            hits.append((score, p.stem, txt[:300]))
    hits.sort(reverse=True)
    return "\n\n".join(f"[{s}] {txt}" for _, s, txt in hits[:5]) or "No matching notes."


def read_note(name: str) -> str:
    p = NOTES / f"{_slug(name)}.md"
    return p.read_text() if p.exists() else "Note not found. Use search_notes first."


# ---------------- utilities ----------------
def get_datetime() -> str:
    return dt.datetime.now().astimezone().strftime("%A, %d %B %Y, %H:%M %Z")


_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
        ast.Div: operator.truediv, ast.Pow: operator.pow, ast.Mod: operator.mod,
        ast.FloorDiv: operator.floordiv, ast.USub: operator.neg, ast.UAdd: operator.pos}
_FUNCS = {k: getattr(math, k) for k in ("sqrt", "log", "log10", "exp", "sin", "cos", "tan", "floor", "ceil")}
_FUNCS.update(abs=abs, round=round, min=min, max=max)


def calculate(expression: str) -> str:
    def ev(n):
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return n.value
        if isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.left), ev(n.right))
        if isinstance(n, ast.UnaryOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.operand))
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in _FUNCS:
            return _FUNCS[n.func.id](*[ev(a) for a in n.args])
        if isinstance(n, ast.Name) and n.id in ("pi", "e"):
            return getattr(math, n.id)
        raise ValueError("unsupported expression")
    return str(ev(ast.parse(expression, mode="eval").body))


# ---------------- files (read-only, inside allowed folders) ----------------
# Never hand credential-like files to the model (it could be steered by a web page).
_SENSITIVE = re.compile(r"(?i)(^\.env|secret|password|passwd|login|credential|token|apikey|api_key|"
                        r"\.pem$|\.key$|\.p12$|id_rsa|id_ed25519|keychain|\.kdbx$)")


def _allowed(path: str) -> Path:
    p = Path(path).expanduser()
    if not p.is_absolute():  # "Downloads/x.txt" means ~/Downloads/x.txt
        p = Path.home() / p
    p = p.resolve()
    if any(_SENSITIVE.search(part) for part in p.parts):
        raise PermissionError("This file looks like it holds credentials; not opening it.")
    roots = [Path(r).expanduser().resolve() for r in load_config().get("tools", {}).get("file_roots", [])]
    if not any(p == r or r in p.parents for r in roots):
        raise PermissionError(f"Outside allowed folders: {[str(r) for r in roots]}")
    return p


def list_files(folder: str) -> str:
    p = _allowed(folder)
    items = sorted(p.iterdir(), key=lambda x: (x.is_file(), x.name.lower()))[:200]
    return "\n".join(("📄 " if i.is_file() else "📁 ") + i.name for i in items
                     if not i.name.startswith(".") and not _SENSITIVE.search(i.name))


def read_file(path: str) -> str:
    p = _allowed(path)
    if p.stat().st_size > 2_000_000:
        return "File too large (>2 MB)."
    return p.read_text(errors="replace")[:12000]


# ---------------- web (only when enabled in config) ----------------
def _get(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read(3_000_000).decode("utf-8", "replace")


def _strip(h: str) -> str:
    h = re.sub(r"(?is)<(script|style|noscript|svg).*?</\1>", " ", h)
    h = re.sub(r"(?s)<[^>]+>", " ", h)
    return re.sub(r"\s+", " ", html.unescape(h)).strip()


def web_search(query: str) -> str:
    """Brave Search API if BRAVE_API_KEY is set (free tier available), else Wikipedia."""
    key = os.environ.get("BRAVE_API_KEY") or load_config().get("tools", {}).get("brave_api_key", "")
    if key:
        req = urllib.request.Request(
            "https://api.search.brave.com/res/v1/web/search?count=6&q=" + urllib.parse.quote(query),
            headers={"Accept": "application/json", "X-Subscription-Token": key, "User-Agent": UA})
        with urllib.request.urlopen(req, timeout=15) as r:
            res = json.load(r).get("web", {}).get("results", [])
        return "\n".join(f"- {_strip(x['title'])}\n  {x['url']}\n  {_strip(x.get('description', ''))}"
                         for x in res) or "No results."
    data = json.loads(_get("https://en.wikipedia.org/w/api.php?action=query&list=search&format=json"
                           "&srlimit=5&srsearch=" + urllib.parse.quote(query)))
    hits = data.get("query", {}).get("search", [])
    return ("(Wikipedia results; set BRAVE_API_KEY for full web search)\n" + "\n".join(
        f"- {h['title']}\n  https://en.wikipedia.org/wiki/{urllib.parse.quote(h['title'].replace(' ', '_'))}\n  {_strip(h['snippet'])}"
        for h in hits)) if hits else "No results."


def fetch_url(url: str) -> str:
    if not url.startswith(("http://", "https://")):
        return "Only http(s) URLs."
    return _strip(_get(url))[:8000]


# ---------------- registry ----------------
def _fn(name, desc, props=None, required=None):
    return {"type": "function", "function": {
        "name": name, "description": desc,
        "parameters": {"type": "object", "properties": props or {}, "required": required or []}}}


S = {"type": "string"}
I = {"type": "integer"}

REGISTRY = {
    "get_datetime": (get_datetime, _fn("get_datetime", "Current local date and time.")),
    "remember": (remember, _fn("remember", "Save a lasting fact or preference about the user to long-term memory.",
                               {"fact": S}, ["fact"])),
    "forget": (forget, _fn("forget", "Delete a long-term memory by its number.", {"number": I}, ["number"])),
    "add_task": (add_task, _fn("add_task", "Add a to-do / reminder. `due` is free text like '2026-12-05 10:00' or 'Friday'.",
                               {"text": S, "due": S}, ["text"])),
    "list_tasks": (list_tasks, _fn("list_tasks", "List to-dos.", {"include_done": {"type": "boolean"}})),
    "complete_task": (complete_task, _fn("complete_task", "Mark a to-do done by id.", {"id": I}, ["id"])),
    "save_note": (save_note, _fn("save_note", "Create or overwrite a markdown note.", {"title": S, "content": S}, ["title", "content"])),
    "search_notes": (search_notes, _fn("search_notes", "Keyword search over saved notes.", {"query": S}, ["query"])),
    "read_note": (read_note, _fn("read_note", "Read a full note by name.", {"name": S}, ["name"])),
    "calculate": (calculate, _fn("calculate", "Evaluate arithmetic exactly, e.g. '1250*0.18' or 'sqrt(2)'.", {"expression": S}, ["expression"])),
    "list_files": (list_files, _fn("list_files", "List a folder on this Mac (read-only, allowed folders only).", {"folder": S}, ["folder"])),
    "read_file": (read_file, _fn("read_file", "Read a text file on this Mac (read-only, allowed folders only).", {"path": S}, ["path"])),
    "web_search": (web_search, _fn("web_search", "Search the web for current information.", {"query": S}, ["query"])),
    "fetch_url": (fetch_url, _fn("fetch_url", "Fetch a web page and return its text.", {"url": S}, ["url"])),
}
WEB_TOOLS = {"web_search", "fetch_url"}


def enabled_tools() -> dict:
    web = load_config().get("tools", {}).get("web", True)
    return {k: v for k, v in REGISTRY.items() if web or k not in WEB_TOOLS}


def schemas() -> list[dict]:
    return [s for _, s in enabled_tools().values()]


def run_tool(name: str, args: dict) -> str:
    tools = enabled_tools()
    if name not in tools:
        return f"Error: unknown tool {name}"
    try:
        return str(tools[name][0](**(args or {})))
    except Exception as e:
        return f"Error: {type(e).__name__}: {e}"
