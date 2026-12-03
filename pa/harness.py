"""Agent harness: system prompt + memory, context trimming, tool-call loop, chat storage."""

from __future__ import annotations

import datetime as dt
import json
import time
import uuid
from typing import Iterator

from . import DATA_DIR, load_config
from . import tools as T
from .engine import Engine

CHATS = DATA_DIR / "chats"


def system_prompt(cfg: dict) -> str:
    name = cfg.get("assistant", {}).get("name", "Sarvaikam")
    # Day-level date only: keeps the prompt prefix stable so the KV cache is reused.
    today = dt.date.today().strftime("%A, %d %B %Y")
    mem = T.memories()
    mem_txt = "\n".join(f"{i}. {m}" for i, m in enumerate(mem, 1)) or "(nothing yet)"
    web = cfg.get("tools", {}).get("web", True)
    return f"""You are {name}, a private personal assistant running fully offline on the user's Mac.
Today is {today}. Use get_datetime for the exact time.

What you remember about the user:
{mem_txt}

How to work:
- Be concise, warm and practical. Use Markdown when it helps.
- When the user shares a lasting preference or fact about themselves, call `remember`.
- For to-dos and reminders use the task tools; for anything worth keeping use notes.
- When asked about the user's plans, lists or saved info, check BOTH search_notes and list_tasks before saying nothing is there.
- Use `calculate` for arithmetic instead of guessing.
- {"Use web_search / fetch_url for current events or facts you are unsure about, and cite the links." if web else "You have no internet access; say so if asked about current events."}
- Never invent tool results. If a tool fails, say what happened."""


# ---------------- chat persistence ----------------
def new_chat() -> dict:
    return {"id": uuid.uuid4().hex[:12], "title": "New chat",
            "created": time.time(), "updated": time.time(), "messages": []}


def load_chat(cid: str) -> dict | None:
    p = CHATS / f"{cid}.json"
    return json.loads(p.read_text()) if p.exists() else None


def save_chat(chat: dict) -> None:
    CHATS.mkdir(parents=True, exist_ok=True)
    chat["updated"] = time.time()
    (CHATS / f"{chat['id']}.json").write_text(json.dumps(chat, ensure_ascii=False, indent=1))


def list_chats() -> list[dict]:
    out = []
    for p in CHATS.glob("*.json"):
        c = json.loads(p.read_text())
        out.append({"id": c["id"], "title": c["title"], "updated": c["updated"]})
    return sorted(out, key=lambda c: c["updated"], reverse=True)


def delete_chat(cid: str) -> None:
    (CHATS / f"{cid}.json").unlink(missing_ok=True)


# ---------------- the loop ----------------
class Assistant:
    def __init__(self, engine: Engine):
        self.engine = engine

    def _window(self, sys_msg: dict, history: list[dict], tools, budget: int) -> list[dict]:
        """Drop the oldest turns until the prompt fits the token budget."""
        msgs = list(history)
        while len(msgs) > 1 and self.engine.count_tokens([sys_msg] + msgs, tools) > budget:
            msgs.pop(0)
            while msgs and msgs[0]["role"] != "user":  # never start mid-turn
                msgs.pop(0)
        return [sys_msg] + msgs

    def run(self, chat: dict, user_text: str) -> Iterator[dict]:
        cfg = load_config()
        g = cfg["generation"]
        tools = T.schemas()
        chat["messages"].append({"role": "user", "content": user_text})
        if chat["title"] == "New chat":
            chat["title"] = user_text.strip().splitlines()[0][:60]

        for _ in range(g["max_tool_rounds"] + 1):
            sys_msg = {"role": "system", "content": system_prompt(cfg)}
            msgs = self._window(sys_msg, chat["messages"], tools, g["context_tokens"])
            text, calls = "", []
            for ev in self.engine.generate(msgs, tools, max_tokens=g["max_tokens"],
                                           temperature=g["temperature"], top_p=g["top_p"],
                                           thinking=g.get("thinking", False)):
                if ev.kind == "text":
                    text += ev.text
                    yield {"type": "token", "text": ev.text}
                elif ev.kind == "reasoning":
                    yield {"type": "reasoning", "text": ev.text}
                elif ev.kind == "tool_calls":
                    calls = ev.data
                elif ev.kind == "stats":
                    yield {"type": "stats", **ev.data}

            msg = {"role": "assistant", "content": text.strip()}
            if calls:
                msg["tool_calls"] = [{"id": f"call_{uuid.uuid4().hex[:8]}", "type": "function",
                                      "function": {"name": c["name"], "arguments": c.get("arguments") or {}}}
                                     for c in calls]
            chat["messages"].append(msg)
            if not calls:
                break
            for tc in msg["tool_calls"]:
                f = tc["function"]
                yield {"type": "tool_call", "name": f["name"], "arguments": f["arguments"]}
                result = T.run_tool(f["name"], f["arguments"])
                yield {"type": "tool_result", "name": f["name"], "result": result[:2000]}
                chat["messages"].append({"role": "tool", "tool_call_id": tc["id"],
                                         "name": f["name"], "content": result})
        save_chat(chat)
        yield {"type": "done", "chat_id": chat["id"], "title": chat["title"]}
