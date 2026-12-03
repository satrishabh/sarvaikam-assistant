"""Robust model downloader (workaround for stalled hf-xet downloads).

* plain HTTPS from the Hugging Face CDN (xet transport bypassed)
* big files split into chunks fetched over parallel connections
* every chunk is resumable; stalled connections time out and retry
* finished files are checked against their SHA-256 from the Hub
"""

from __future__ import annotations

import hashlib
import os
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from huggingface_hub import HfApi

CHUNK = 64 * 1024 * 1024       # 64 MB per range request
CONNECTIONS = 8                # parallel connections
STALL_TIMEOUT = 30             # seconds without data -> retry
RETRIES = 8
BASE = "https://huggingface.co/{repo}/resolve/{rev}/{name}"


class Progress:
    def __init__(self, total: int):
        self.total, self.done, self.t0 = total, 0, time.time()
        self.lock = threading.Lock()
        self.last = 0.0

    def add(self, n: int) -> None:
        with self.lock:
            self.done += n
            now = time.time()
            if now - self.last > 2 or self.done >= self.total:
                self.last = now
                rate = self.done / max(now - self.t0, 1e-6)
                eta = (self.total - self.done) / rate if rate else 0
                print(f"  {self.done / 1e9:6.2f}/{self.total / 1e9:.2f} GB  "
                      f"{rate / 1e6:5.1f} MB/s  ETA {eta / 60:4.1f} min", flush=True)


def _fetch_range(url: str, dest: Path, start: int, end: int, prog: Progress) -> None:
    """Download bytes [start, end] into dest, resuming whatever is already there."""
    want = end - start + 1
    for attempt in range(RETRIES):
        have = dest.stat().st_size if dest.exists() else 0
        if have >= want:
            return
        req = urllib.request.Request(url, headers={"Range": f"bytes={start + have}-{end}",
                                                   "User-Agent": "sarvaikam-dl"})
        try:
            with urllib.request.urlopen(req, timeout=STALL_TIMEOUT) as r, open(dest, "ab") as f:
                if r.status != 206 and start + have > 0:
                    raise RuntimeError("server ignored Range request")
                while blk := r.read(1 << 20):
                    f.write(blk)
                    prog.add(len(blk))
        except Exception as e:
            print(f"  retry {attempt + 1}/{RETRIES} for bytes {start}-{end}: {e}", flush=True)
            time.sleep(min(2 ** attempt, 30))
    if (dest.stat().st_size if dest.exists() else 0) < want:
        raise RuntimeError(f"chunk {start}-{end} failed after {RETRIES} retries")


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while b := f.read(8 << 20):
            h.update(b)
    return h.hexdigest()


def download_repo(repo_id: str, dest: Path, revision: str = "main") -> Path:
    info = HfApi().model_info(repo_id, revision=revision, files_metadata=True)
    rev = info.sha or revision
    dest.mkdir(parents=True, exist_ok=True)
    files = [s for s in info.siblings if s.rfilename != ".gitattributes"]
    todo = []
    for s in files:
        out = dest / s.rfilename
        if out.exists() and out.stat().st_size == s.size:
            continue
        todo.append(s)
    total = sum(s.size or 0 for s in todo)
    print(f"  {len(files) - len(todo)}/{len(files)} files already present; {total / 1e9:.2f} GB to fetch", flush=True)
    prog = Progress(total)
    parts_dir = dest / ".parts"

    with ThreadPoolExecutor(CONNECTIONS) as pool:
        for s in sorted(todo, key=lambda s: s.size or 0):
            url = BASE.format(repo=repo_id, rev=rev, name=s.rfilename)
            out = dest / s.rfilename
            out.parent.mkdir(parents=True, exist_ok=True)
            size = s.size or 0
            ranges = [(a, min(a + CHUNK, size) - 1) for a in range(0, size, CHUNK)] or [(0, -1)]
            pdir = parts_dir / s.rfilename.replace("/", "__")
            pdir.mkdir(parents=True, exist_ok=True)
            # count bytes already on disk from a previous run
            for i, (a, b) in enumerate(ranges):
                p = pdir / f"{i:05d}"
                if p.exists():
                    prog.add(min(p.stat().st_size, b - a + 1))
            futs = [pool.submit(_fetch_range, url, pdir / f"{i:05d}", a, b, prog)
                    for i, (a, b) in enumerate(ranges) if size]
            for fu in as_completed(futs):
                fu.result()
            tmp = out.with_suffix(out.suffix + ".tmp")
            with open(tmp, "wb") as f:
                for i in range(len(ranges)):
                    p = pdir / f"{i:05d}"
                    if p.exists():
                        with open(p, "rb") as src:
                            while b := src.read(8 << 20):
                                f.write(b)
            if tmp.stat().st_size != size:
                raise RuntimeError(f"{s.rfilename}: size mismatch")
            if s.lfs and s.lfs.sha256 and _sha256(tmp) != s.lfs.sha256:
                for p in pdir.iterdir():
                    p.unlink()
                tmp.unlink()
                raise RuntimeError(f"{s.rfilename}: checksum mismatch (parts discarded, rerun to retry)")
            os.replace(tmp, out)
            for p in pdir.iterdir():
                p.unlink()
            pdir.rmdir()
            print(f"  ✓ {s.rfilename}", flush=True)
    if parts_dir.exists() and not any(parts_dir.iterdir()):
        parts_dir.rmdir()
    return dest


if __name__ == "__main__":
    download_repo(sys.argv[1], Path(sys.argv[2]))
