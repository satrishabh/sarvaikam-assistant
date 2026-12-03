"""Find, download, verify and activate the latest local model that fits this Mac.

Run:  uv run python -m pa.updater            # check + update
      uv run python -m pa.updater --dry-run  # only show what would be picked
      uv run python -m pa.updater --force    # re-verify/activate even if unchanged
"""

from __future__ import annotations

import argparse
import datetime as dt
import importlib.util
import json
import re
import shutil
import sys
import urllib.request

from huggingface_hub import HfApi

from .fastdl import download_repo

from . import CURRENT_FILE, MODELS_DIR, STATE_DIR, load_config

API = HfApi()


def log(msg: str) -> None:
    print(f"[{dt.datetime.now():%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


def _supported(model_type: str | None) -> bool:
    if not model_type:
        return False
    from mlx_lm.utils import MODEL_REMAPPING

    mt = MODEL_REMAPPING.get(model_type, model_type)
    return importlib.util.find_spec(f"mlx_lm.models.{mt}") is not None


def size_budget_gb(cfg: dict) -> float:
    v = cfg["model"]["max_size_gb"]
    if v == "auto":
        import subprocess
        ram = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"]).strip())
        return round(ram * 0.55 / 1e9, 1)
    return float(v)


def find_candidates(cfg: dict) -> list[dict]:
    m = cfg["model"]
    inc = [re.compile(p) for p in m["include"]]
    exc = re.compile(m["exclude"])
    out = []
    for info in API.list_models(author=m["author"], sort="createdAt", limit=4000,
                                expand=["createdAt", "downloads"]):
        name = info.id.split("/", 1)[1]
        if exc.search(name) or not any(p.search(name) for p in inc):
            continue
        if (info.downloads or 0) < m["min_downloads"]:
            continue
        out.append({"id": info.id, "created": info.created_at, "downloads": info.downloads})
    return out


def enrich(c: dict) -> dict:
    info = API.model_info(c["id"], files_metadata=True)
    c["size_gb"] = sum((s.size or 0) for s in info.siblings) / 1e9
    conf = info.config or {}
    c["model_type"] = conf.get("model_type")
    c["supported"] = _supported(c["model_type"])
    return c


def choose(cfg: dict) -> tuple[dict | None, list[dict]]:
    m = cfg["model"]
    if m.get("pin"):
        c = enrich({"id": m["pin"], "created": None, "downloads": None})
        return c, [c]
    cands = find_candidates(cfg)
    if not cands:
        return None, []
    newest = max(c["created"] for c in cands)
    window = dt.timedelta(days=m["recency_window_days"])
    recent = [enrich(c) for c in cands if newest - c["created"] <= window]
    fits = [c for c in recent if c["supported"] and 0 < c["size_gb"] <= size_budget_gb(cfg)]
    # Rank by parameter count (from the name, e.g. "12B"), then newest upload.
    # Same model in two quantizations -> the newer conversion wins.
    def params(c):
        mm = re.search(r"-(\d+(?:\.\d+)?)[Bb](?:-|$)", c["id"])
        return float(mm.group(1)) if mm else c["size_gb"]
    fits.sort(key=lambda c: (params(c), c["created"]), reverse=True)
    return (fits[0] if fits else None), recent


def local_dir(repo_id: str):
    return MODELS_DIR / repo_id.replace("/", "--")


def verify(path) -> None:
    """Build the model and bind weights lazily: catches unsupported archs and
    missing/mismatched weights without allocating ~10 GB of memory."""
    from mlx_lm import load

    model, tok = load(str(path), lazy=True)
    ids = tok.apply_chat_template([{"role": "user", "content": "hi"}], add_generation_prompt=True)
    assert len(ids) > 0
    log(f"verified: arch ok, tokenizer ok, tool parser={getattr(tok, 'tool_parser', None) is not None}")


def read_current() -> dict:
    if CURRENT_FILE.exists():
        return json.loads(CURRENT_FILE.read_text())
    return {}


def activate(repo_id: str, path) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    cur = read_current()
    history = [h for h in cur.get("history", []) if h != repo_id]
    if cur.get("repo_id") and cur["repo_id"] != repo_id:
        history.insert(0, cur["repo_id"])
    state = {"repo_id": repo_id, "path": str(path),
             "activated_at": dt.datetime.now().isoformat(timespec="seconds"),
             "history": history[:10]}
    tmp = CURRENT_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2))
    tmp.replace(CURRENT_FILE)
    log(f"active model -> {repo_id}")


def prune(cfg: dict) -> None:
    cur = read_current()
    keep = {cur.get("repo_id")} | set(cur.get("history", [])[: cfg["model"]["keep_previous"]])
    keep_dirs = {local_dir(r).name for r in keep if r}
    for d in MODELS_DIR.glob("*--*"):
        if d.is_dir() and d.name not in keep_dirs:
            log(f"pruning old model {d.name}")
            shutil.rmtree(d, ignore_errors=True)


def notify_server(cfg: dict) -> None:
    url = f"http://{cfg['server']['host']}:{cfg['server']['port']}/api/reload"
    try:
        urllib.request.urlopen(urllib.request.Request(url, method="POST"), timeout=600)
        log("running assistant reloaded the new model")
    except Exception:
        log("assistant not running; it will use the new model on next start")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    cfg = load_config()

    log(f"checking Hugging Face for newer models (budget {size_budget_gb(cfg)} GB) ...")
    best, considered = choose(cfg)
    for c in sorted(considered, key=lambda c: c["created"] or dt.datetime.min, reverse=True):
        flag = "*" if best and c["id"] == best["id"] else " "
        print(f"  {flag} {c['id']:55} {c.get('size_gb', 0):5.1f} GB  "
              f"{str(c['created'])[:10]}  dl={c['downloads']}  "
              f"{'ok' if c.get('supported') else 'unsupported arch'}")
    if not best:
        log("no eligible model fits the size budget; nothing to do")
        return 1

    cur = read_current()
    if cur.get("repo_id") == best["id"] and not args.force:
        log(f"already on the best model ({best['id']}); nothing to do")
        return 0
    if args.dry_run:
        log(f"would switch to {best['id']}")
        return 0

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    path = local_dir(best["id"])
    log(f"downloading {best['id']} ({best['size_gb']:.1f} GB) -> {path}")
    shutil.rmtree(path / ".cache", ignore_errors=True)  # leftovers from hf-xet
    download_repo(best["id"], path)  # parallel + resumable + sha256-checked
    try:
        verify(path)
    except Exception as e:  # keep the old model active
        log(f"verification FAILED, keeping current model: {e!r}")
        return 2
    activate(best["id"], path)
    prune(cfg)
    notify_server(cfg)
    return 0


if __name__ == "__main__":
    sys.exit(main())
