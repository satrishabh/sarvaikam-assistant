"""Terminal chat (no browser): uv run python -m pa.cli"""

from . import harness as H
from .engine import Engine


def main():
    eng = Engine()
    print("loading model ...")
    print("model:", eng.load_current())
    a, chat = H.Assistant(eng), H.new_chat()
    while True:
        try:
            q = input("\nyou › ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not q:
            continue
        print("bot › ", end="", flush=True)
        for ev in a.run(chat, q):
            t = ev["type"]
            if t == "token":
                print(ev["text"], end="", flush=True)
            elif t == "tool_call":
                print(f"\n  🔧 {ev['name']}({ev['arguments']})", flush=True)
            elif t == "tool_result":
                print(f"  ↳ {ev['result'][:200]}", flush=True)
            elif t == "stats":
                print(f"\n  [{ev['gen_tps']} tok/s, {ev['cached_tokens']}/{ev['prompt_tokens']} prompt tokens cached]", end="")
        print()


if __name__ == "__main__":
    main()
