"""Web app: uv run python -m pa.server  ->  http://127.0.0.1:8765"""

from __future__ import annotations

import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from . import ROOT, load_config
from . import harness as H
from . import tools as T
from .engine import Engine

# MLX work must stay on one thread: a single-worker executor serializes it.
MLX = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx")
engine = Engine()
assistant = H.Assistant(engine)
busy = threading.Lock()


@asynccontextmanager
async def lifespan(app):
    loop = asyncio.get_running_loop()
    try:
        await loop.run_in_executor(MLX, engine.load_current)
    except Exception as e:
        print(f"[server] model not loaded: {e}", flush=True)
    yield


app = FastAPI(lifespan=lifespan)


class ChatIn(BaseModel):
    message: str
    chat_id: str | None = None


@app.get("/")
def index():
    return FileResponse(ROOT / "web" / "index.html")


@app.get("/api/status")
def status():
    import json as _j
    from . import CURRENT_FILE
    cur = _j.loads(CURRENT_FILE.read_text()) if CURRENT_FILE.exists() else {}
    return {"model": engine.repo_id, "loaded": engine.model is not None, "busy": busy.locked(),
            "activated_at": cur.get("activated_at"), "last": engine.last_stats,
            "name": load_config().get("assistant", {}).get("name", "Sarvaikam")}


@app.post("/api/reload")
async def reload():
    if not busy.acquire(timeout=0):
        raise HTTPException(409, "busy")
    try:
        repo = await asyncio.get_running_loop().run_in_executor(MLX, engine.load_current)
        return {"model": repo}
    finally:
        busy.release()


@app.get("/api/chats")
def chats():
    return H.list_chats()


@app.get("/api/chats/{cid}")
def chat(cid: str):
    c = H.load_chat(cid)
    if not c:
        raise HTTPException(404)
    return c


@app.delete("/api/chats/{cid}")
def delete(cid: str):
    H.delete_chat(cid)
    return {"ok": True}


@app.get("/api/sidebar")
def sidebar():
    return {"memory": T.memories(), "tasks": T.list_tasks()}


@app.post("/api/chat")
async def chat_stream(body: ChatIn):
    if engine.model is None:
        raise HTTPException(503, "Model not loaded. Run the updater first.")
    if not busy.acquire(timeout=0):
        raise HTTPException(409, "Assistant is busy with another reply.")
    c = (H.load_chat(body.chat_id) if body.chat_id else None) or H.new_chat()
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue()

    def work():
        try:
            for ev in assistant.run(c, body.message):
                loop.call_soon_threadsafe(q.put_nowait, ev)
        except Exception as e:
            loop.call_soon_threadsafe(q.put_nowait, {"type": "error", "message": f"{type(e).__name__}: {e}"})
        finally:
            busy.release()
            loop.call_soon_threadsafe(q.put_nowait, None)

    loop.run_in_executor(MLX, work)

    async def sse():
        yield f"data: {json.dumps({'type': 'start', 'chat_id': c['id']})}\n\n"
        while (ev := await q.get()) is not None:
            yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"

    return StreamingResponse(sse(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache"})


def main():
    s = load_config()["server"]
    uvicorn.run(app, host=s["host"], port=s["port"], log_level="warning")


if __name__ == "__main__":
    main()
