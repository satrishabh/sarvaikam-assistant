import re

from pa import load_config, updater as U


def test_auto_budget_is_reasonable():
    b = U.size_budget_gb({"model": {"max_size_gb": "auto"}})
    assert 2 < b < 400
    assert U.size_budget_gb({"model": {"max_size_gb": 9}}) == 9.0


def test_filters_pick_general_chat_models():
    m = load_config()["model"]
    inc = [re.compile(p) for p in m["include"]]
    exc = re.compile(m["exclude"])
    ok = lambda n: any(p.search(n) for p in inc) and not exc.search(n)
    assert ok("gemma-4-12B-it-qat-OptiQ-4bit")
    assert ok("Qwen3.8-27B-4bit")
    assert not ok("Qwen3.8-27B-Uncensored-OptiQ-4bit")
    assert not ok("gemma-4-12b-coder-fable5-composer2.5-4bit")
    assert not ok("whisper-large-v3-turbo-4bit")
