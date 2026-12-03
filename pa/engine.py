"""Local MLX inference engine.

Optimizations:
  * model stays resident; all MLX work runs on ONE dedicated thread
  * KV prompt cache is reused across turns: only the new suffix of the chat
    is prefilled, so follow-up turns start answering almost instantly
  * thinking / tool-call markers are split out with mlx-lm's own state machine,
    so any supported model family (Gemma, Qwen, ...) works unchanged
"""

from __future__ import annotations

import gc
import json
import time
from dataclasses import dataclass, field
from typing import Iterator

import mlx.core as mx
from mlx_lm import load, stream_generate
from mlx_lm.generate import TextStateMachine, make_text_state_machine
from mlx_lm.models.cache import make_prompt_cache
from mlx_lm.sample_utils import make_sampler

from . import CURRENT_FILE


@dataclass
class Event:
    kind: str  # "text" | "reasoning" | "tool_calls" | "stats"
    text: str = ""
    data: dict | list = field(default_factory=dict)


def _ids(x) -> list[int]:
    if isinstance(x, dict) or hasattr(x, "input_ids"):
        x = x["input_ids"]
    return list(x)


class Engine:
    def __init__(self) -> None:
        self.model = None
        self.tok = None
        self.repo_id = None
        self.cache = None
        self.cache_tokens: list[int] = []
        self.snap, self.snap_tokens = None, []
        self.last_stats: dict = {}

    # ---------- lifecycle ----------
    def load_current(self) -> str:
        if not CURRENT_FILE.exists():
            raise RuntimeError("No model installed yet. Run: uv run python -m pa.updater")
        cur = json.loads(CURRENT_FILE.read_text())
        if cur["repo_id"] == self.repo_id and self.model is not None:
            return self.repo_id
        self.unload()
        t = time.time()
        self.model, self.tok = load(cur["path"])
        self.repo_id = cur["repo_id"]
        self._reset_cache()
        self.warmup()
        print(f"[engine] loaded {self.repo_id} in {time.time() - t:.1f}s", flush=True)
        return self.repo_id

    def unload(self) -> None:
        self.model = self.tok = self.cache = self.snap = None
        self.cache_tokens = []
        gc.collect()
        mx.clear_cache()

    def warmup(self) -> None:
        # Compile kernels so the first real reply isn't slow.
        for _ in stream_generate(self.model, self.tok, self.encode([{"role": "user", "content": "hi"}]), max_tokens=2):
            pass
        self._reset_cache()

    def _reset_cache(self) -> None:
        self.cache = make_prompt_cache(self.model)
        self.cache_tokens = []
        self.snap, self.snap_tokens = None, []

    # ---------- prompt handling ----------
    def _tmpl(self, messages, tools, thinking, gen, tokenize):
        return self.tok.apply_chat_template(
            messages, tools=tools or None, add_generation_prompt=gen,
            tokenize=tokenize, enable_thinking=thinking)

    def render(self, messages, tools=None, thinking=False) -> str:
        return self._tmpl(messages, tools, thinking, True, False)

    def encode(self, messages, tools=None, thinking=False, gen=True) -> list[int]:
        return _ids(self._tmpl(messages, tools, thinking, gen, True))

    def count_tokens(self, messages, tools=None) -> int:
        return len(self.encode(messages, tools))

    # ---------- KV-cache checkpointing ----------
    # Chat templates rewrite the *end* of the previous prompt (e.g. Gemma drops the
    # empty thought channel), and sliding-window caches can't be trimmed once they
    # wrap. So instead of trimming we snapshot the cache at the end of the stable
    # history (before the generation prompt) and restore it next turn.
    def _snapshot(self, cache):
        # Deep-copy arrays: caches update their buffers in place.
        snap = [tuple(mx.array(x) if isinstance(x, mx.array) else x for x in c.state) for c in cache]
        mx.eval([x for st in snap for x in st if isinstance(x, mx.array)])
        return snap

    def _restore(self, snap):
        cache = make_prompt_cache(self.model)
        for c, st in zip(cache, snap):
            c.state = tuple(mx.array(x) if isinstance(x, mx.array) else x for x in st)
        return cache

    def _prefill(self, cache, tokens: list[int], step: int = 1024) -> None:
        for i in range(0, len(tokens), step):
            self.model(mx.array(tokens[i:i + step])[None], cache=cache)
            mx.eval([c.state for c in cache])

    def _prepare(self, messages, tools, thinking, ids) -> tuple[list, list[int], int]:
        """Return (cache, tokens still to feed, tokens reused)."""
        base = self.encode(messages, tools, thinking, gen=False)
        base = base[:-1] if ids[:len(base)] == base else []  # keep >=1 token to feed
        start, cache = 0, None
        if self.snap is not None and self.snap_tokens and base[:len(self.snap_tokens)] == self.snap_tokens:
            try:
                cache, start = self._restore(self.snap), len(self.snap_tokens)
            except Exception as e:
                print(f"[engine] cache restore failed, recomputing: {e}", flush=True)
        if cache is None:
            cache, start = make_prompt_cache(self.model), 0
        reused = start
        if len(base) > start:
            self._prefill(cache, base[start:])
            start = len(base)
            self.snap, self.snap_tokens = self._snapshot(cache), base
        return cache, ids[start:], reused

    # ---------- generation ----------
    def generate(self, messages, tools=None, *, max_tokens=2048, temperature=0.7,
                 top_p=0.95, thinking=False) -> Iterator[Event]:
        tok = self.tok
        prompt_str = self.render(messages, tools, thinking)
        ids = self.encode(messages, tools, thinking)
        self.cache, suffix, reused = self._prepare(messages, tools, thinking, ids)

        state0 = "normal"
        if tok.has_thinking and tok.rfind_think_start(prompt_str) > tok.rfind_think_end(prompt_str):
            state0 = "reasoning"
        state0 = getattr(tok, "response_initial_state", None) or state0
        sm = make_text_state_machine(tok)
        st = sm.make_state(state0)

        tool_texts, tool_buf, prev = [], "", state0
        gen_tokens: list[int] = []
        last = None
        sampler = make_sampler(temp=temperature, top_p=top_p)
        for r in stream_generate(self.model, tok, suffix, max_tokens=max_tokens,
                                 sampler=sampler, prompt_cache=self.cache):
            gen_tokens.append(r.token)
            last = r
            if r.finish_reason == "stop":
                st, cur = TextStateMachine.discard(st)
                segs = [(cur, "")]
            elif r.finish_reason == "length":
                st, segs = TextStateMachine.split(st, r.text)
                st, flushed, cur = TextStateMachine.flush(st)
                segs.append((cur, flushed))
            else:
                st, segs = TextStateMachine.split(st, r.text)
            for state, text in segs:
                if state == "tool":
                    tool_buf += text
                else:
                    if prev == "tool" and tool_buf:
                        tool_texts.append(tool_buf)
                        tool_buf = ""
                    if text:
                        yield Event("reasoning" if state == "reasoning" else "text", text)
                prev = state
        if tool_buf:
            tool_texts.append(tool_buf)

        calls = []
        for t in tool_texts:
            try:
                parsed = tok.tool_parser(t, tools)
            except Exception as e:  # truncated / malformed call
                print(f"[engine] could not parse tool call {t!r}: {e}", flush=True)
                continue
            calls.extend(parsed if isinstance(parsed, list) else [parsed])
        if calls:
            yield Event("tool_calls", data=calls)

        if last is not None:
            self.last_stats = {
                "prompt_tokens": len(ids), "cached_tokens": reused,
                "prefill_tps": round(last.prompt_tps, 1),
                "gen_tokens": last.generation_tokens,
                "gen_tps": round(last.generation_tps, 1),
                "peak_mem_gb": round(last.peak_memory, 2),
                "finish": last.finish_reason,
            }
            yield Event("stats", data=self.last_stats)
