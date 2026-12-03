# Sarvaikam

**A private personal AI assistant that runs entirely on your Mac.**
No cloud, no subscription, no data leaving your machine. Sarvaikam runs an
open-weights language model on Apple Silicon with [MLX](https://github.com/ml-explore/mlx),
and a weekly job keeps it on the newest model that fits your Mac's memory.

- 🧠 **Remembers you**: preferences and facts you share carry over to every chat
- ✅ **To-dos & reminders**, 📝 **notes**, 🧮 **exact maths**
- 📂 **Reads your files** (read-only, only folders you allow; refuses credential-like files)
- 🌐 **Web search** via Wikipedia, or the full web with a free Brave Search API key
- ⚡ **Fast**: ~28 tokens/s on an M5 Pro; follow-up replies start in ~0.3 s thanks to KV-cache reuse
- 🔄 **Self-updating**: finds, downloads, verifies and switches to newer models automatically

## Try it in your browser: no install
**https://satrishabh.github.io/sarvaikam-assistant/**

The web version runs a Qwen3.5 model **inside your browser on your own GPU** (WebGPU, via
[WebLLM](https://github.com/mlc-ai/web-llm)). Nothing is sent to a server: chats, notes, tasks and memory
live in your browser's storage. The model downloads once (0.8B to 9B, chosen for your device) and is cached.
Works on **laptops and phones**: Chrome/Edge (desktop and Android 12+) and Safari on iOS/macOS 26+.
Phones get Qwen3 1.7B, laptops Qwen3.5 4B, and GPUs without 16-bit support automatically get 32-bit builds.
For small models the agent harness keeps them on track: it confirms actions itself, trims history to
recent visible turns, and only allows destructive actions (complete task, forget) when you ask for them.
Web search uses Wikipedia, and there's no file access, because browsers sandbox that.

**What's inside the web app**
- **Guardrails as hooks.** Every message passes through four hook stages, and every decision is logged:
  - `pre_input`: input limits, role-spoofing tokens, clearly harmful requests (blocked), self-harm (support resources instead of a refusal), system-prompt extraction, prompt injection, and secret/PII detection. The database only ever stores redacted text, and passwords are never saved.
  - `pre_tool`: tool allowlist, a cap on calls per turn, destructive actions only when you ask for them, and no secrets in memory or notes.
  - `post_tool`: control-token stripping, plus fencing of external (Wikipedia) content against indirect injection.
  - `post_output`: artifact cleanup, stray-script removal, system-prompt leak replacement, secret redaction, and corrections when the model claims an action it never ran.
- **SQLite history.** A real SQLite database (WASM + OPFS) on your device holds conversations, messages, feedback, guardrail events and documents. The **History & insights** page has search, transcripts, the guardrail log, hook stats and `.sqlite` export.
- **RAG.** Upload .txt/.md documents. Notes are indexed too, and so are past conversations. Retrieval uses SQLite FTS5 (BM25), so no extra model is downloaded.
- **Learns from feedback.** Answers you rate 👍 are reused as style examples for similar questions; 👎 answers are never retrieved.
- **Fast.** Qwen3 1.7B (2 GB) is the default, at ~70–85 tok/s on an M-series Mac. The model starts loading when the page opens. Guardrail answers are instant, and confirmations for actions skip a model pass.
- **Phones.** Nothing is downloaded until you tap "Download model".

It's hosted on GitHub Pages and deployed GitOps-style: every push to `main` that touches `webapp/`
runs the tests and redeploys (`.github/workflows/pages.yml`).

| | Web (GitHub Pages) | Mac app (this repo) |
|---|---|---|
| Install | none | one command |
| Model | Qwen3.5 0.8B to 9B | best that fits RAM (e.g. Gemma 4 12B) |
| Speed (M5 Pro) | ~30 tok/s (4B) | ~28 tok/s (12B) |
| Files on your Mac | no | read-only |
| Auto-updating model | no | weekly |

## Requirements (Mac app)
- Mac with Apple Silicon (M1 or newer), macOS 14+
- 16 GB RAM or more recommended (works with 8 GB using a smaller model)
- ~15 GB free disk

## Install the Mac app (one command)
```bash
git clone https://github.com/satrishabh/sarvaikam-assistant ~/sarvaikam && ~/sarvaikam/install.sh
```
The installer sets up Python dependencies with [uv](https://docs.astral.sh/uv/), downloads the best model for your Mac,
schedules weekly updates, makes Sarvaikam start at login, and opens **http://127.0.0.1:8765**.

> Clone it **outside** `Documents`, `Desktop` and `Downloads`: macOS blocks login jobs from running there.

## Use
- **Browser:** http://127.0.0.1:8765 (always running after install)
- **Terminal:** `uv run python -m pa.cli`

Try: *"I prefer short answers"*, *"Remind me to renew my car insurance next Monday"*,
*"What's 18% GST on 12,450?"*, *"What's in my Downloads folder?"*

## Configure (`config.toml`)
| Setting | Default | What |
|---|---|---|
| `assistant.name` | `Sarvaikam` | Assistant's name |
| `model.max_size_gb` | `"auto"` | Largest model to download (auto = 55% of RAM) |
| `model.pin` | `""` | Freeze a specific model, e.g. `mlx-community/gemma-4-12B-it-qat-OptiQ-4bit` |
| `generation.thinking` | `false` | Let the model reason before answering (smarter, slower) |
| `tools.web` | `true` | Allow web search / page fetch |
| `tools.brave_api_key` | `""` | Free key from [brave.com/search/api](https://brave.com/search/api/) for full web search (or `export BRAVE_API_KEY`) |
| `tools.file_roots` | Documents, Desktop, Downloads | Folders it may read |

After editing: `launchctl kickstart -k gui/$(id -u)/com.sarvaikam.server`

## How model updates work
`uv run python -m pa.updater` (`--dry-run` to preview). Runs automatically every Sunday at 03:00.
1. Searches `mlx-community` on Hugging Face for general chat models (fine-tunes, uncensored, speech and coder variants are excluded).
2. Keeps the ones within the size budget whose architecture your installed mlx-lm supports.
3. Picks the most capable (most parameters, then newest).
4. Downloads with `pa/fastdl.py`: 8 parallel HTTPS range requests, resumable, stall-retrying and SHA-256 verified.
   (We hit `hf-xet` downloads that stalled forever, and this avoids them.)
5. Checks the model loads before switching. A failed update never replaces a working model.
6. Hot-reloads the running assistant and keeps the previous model as a fallback.

New model architectures need a newer mlx-lm: `uv lock --upgrade-package mlx-lm && uv sync`.

## Privacy
Everything (chats, notes, tasks, memory) is stored as plain files in `data/` on your Mac.
The only network traffic is model downloads from Hugging Face, plus web searches if `tools.web = true`.
The server listens on `127.0.0.1` only.

## Uninstall
```bash
~/sarvaikam/scripts/install_schedule.sh --uninstall && rm -rf ~/sarvaikam
```

## Architecture
```
pa/engine.py    MLX inference, KV-cache snapshot/restore, thinking + tool-call parsing (any model family)
pa/harness.py   system prompt, memory, context window, tool-call loop, chat storage
pa/tools.py     tools (JSON schemas + implementations)
pa/server.py    FastAPI + Server-Sent Events streaming
pa/updater.py   model discovery, verification, activation
pa/fastdl.py    parallel resumable downloader
web/index.html  chat UI (no external dependencies)
webapp/         browser-only version (WebLLM + WebGPU), deployed to GitHub Pages
```

## Development
```bash
uv sync && uv run pytest      # Mac app
node --test webapp/tools.test.mjs   # web app
```
Releases: push a tag like `v0.1.0`, and GitHub Actions tests and publishes the release.

## License
MIT
