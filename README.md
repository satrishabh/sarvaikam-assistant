# Sarvaikam

**Your AI assistant and coding copilot, in the browser. Bring a key from any provider, or run fully on-device.**

**💬 Assistant:** https://ai.sarvaikam.com/ ·
**⌨️ Code editor:** https://ai.sarvaikam.com/code.html

No install, no sign-up, no server of ours: the page talks straight to the AI provider you choose, and
your chats, notes, tasks, memory and code stay in your browser.

## 🎨 Look and feel
An Apple-style design system ([`webapp/design.css`](webapp/design.css)): system fonts, Apple's system colours, translucent sidebars, rounded sheets and soft depth, with the same token approach as the AIO portal. Choose **System / Light / Dark** and an accent colour (Blue, Indigo, Purple, Pink, Red, Orange, Green, Graphite) in ⚙ Settings → Appearance, or with the switch in the editor and Knowledge headers. The choice applies to every page and every open tab, including the code editor. Reduced motion and increased contrast are respected.

## 🧠 Knowledge graph: one ontology for the assistant and your apps
Sarvaikam keeps a typed model of your world: **object types** with fields (Person, Organization, Project, Task, Place, Event, Topic, plus your own, like Customer or Product), **objects**, and **links** between them ("Ravi manages Website revamp").
- **The assistant fills it from your chats** (cloud models). After a reply, a quick extraction step saves durable facts you stated. API keys, card, Aadhaar and PAN numbers are stripped out. A note under the reply shows what was learned. Switch it off in ⚙ Settings → Knowledge graph.
- **…and uses it to answer:** when you mention someone or something it knows, the facts and links go into the context ("🧠 2 known").
- **Ask it precise questions:** the assistant has tools over the graph: `knowledge_query` (filters such as City = Pune or Spend > 5000, counts and totals), `knowledge_get`, `knowledge_save` and `knowledge_link`. So "how much did my Pune customers spend?", "who works on the website?" and "Asha now leads the revamp" all work. To-dos you add in chat also appear as Tasks in the graph. Guardrails stop it saving secrets or card numbers.
- **🧠 Knowledge page** (`knowledge.html`): browse by type, search, sort, edit fields, add or remove links, see a graph view, import a spreadsheet as a new type, and import or export everything as JSON.
- **🔀 Duplicates:** chats sometimes add one person twice ("Asha" and "Asha Rao"). The Knowledge page lists likely duplicates (same name apart from spacing, one name starting the other, or a one-letter typo in a longer name). **Merge** keeps one record with every detail and link, and remembers the other name, so later chats land on the right record. **Not the same** hides a pair for good.
- **Apps share the same data model:** in ✨ Build, pick **🧠 From my knowledge**, or press **Build an app from Customers** on the Knowledge page. You can also tick **Keep it in my knowledge graph** when attaching a spreadsheet. The app then reads and writes live records with `await sarvaikam.data.list("customer")`, `.save(type, {id?, name, …})`, `.remove(type, id)` and `.types()`. Several apps, and the assistant, see the same records.
- **Safety:** an app asks once per type before it can use your data, because a sandboxed app can still reach the internet. Apps you build for a type are allowed automatically. Shared links never get access, and exported files have it switched off. Everything stays in your browser.

## 🧭 Claude model strategy
Anthropic is the primary provider for every kind of task. Instead of one fixed model, each Claude request gets the model that suits its context ([`webapp/modelstrategy.js`](webapp/modelstrategy.js)):

| Context | Model · effort |
| --- | --- |
| Background work (chat titles, knowledge extraction, inline completions), small talk | **Haiku 5.5** · low |
| Everyday questions | **Sonnet 5.5** · low |
| Code, images, hard questions (debugging, design, comparisons, "why does…"), long context, several tool steps | **Opus 5.5** · medium |
| "Think carefully…", very long context | **Opus 5.5** · high |

The reply's footer shows which model answered and why, for example `via Anthropic · claude-haiku-5-5 (Haiku · quick: small talk)`. To pin one model, choose it for that task in 🔑 API keys. Strategies are a small ordered list, so it's easy to add or reorder them.

## 🚀 AIO platform in the chat
Signed in with your AIO account, you can ask the assistant about your apps on the AIO platform (`app.sarvaikam.com`): "what are my projects?", "why did the shop build fail?", "show the last failed runs". It uses `aio_projects`, `aio_runs` and `aio_run`, which reads the run's steps and the end of the failing step's log, then explains the cause and the fix. Calls use your own AIO login, so you only see what the AIO portal shows you. It is read-only for now, and secrets in logs are redacted before the model sees them. The AIO side has to be switched on once by its admin: see `docs/architecture/API-TOKENS.md` in `aio-gitops`.

## 🎟️ Sarvaikam AI: Claude without a key
Signed in with your AIO account, **Sarvaikam AI (via AIO)** shows up as a ready provider in 🔑 API keys, with no key to paste. Requests go to the AIO AI gateway (`POST /api/ai/messages`), which holds the platform's Anthropic key on the server, picks Haiku, Sonnet or Opus per request (the same strategy as above), and gives each person a daily token allowance. **Check allowance** in its card shows how much is left; it resets at midnight UTC. In Auto it comes right after your own Claude key, so your key is used first when you have one. When the allowance runs out it pauses until the reset and Auto moves on to your other keys. Only token counts are stored on AIO, never prompts or replies. The AIO admin turns it on once: see `docs/architecture/AI-GATEWAY.md` in `aio-gitops`.

## 🌐 Where it runs
The main address is **https://ai.sarvaikam.com**, served from the AIO Oracle core. The same `webapp/` is also published to GitHub Pages. Each push to `main` runs the tests, then:
- publishes to GitHub Pages;
- builds the image `ghcr.io/satrishabh/sarvaikam-assistant` with nginx, non-root, for amd64 and arm64. It checks the image (headers, MIME types, no test files) before pushing it. The job summary prints the digest line for `aio-gitops` `ops/oracle/images.lock`.

The cluster setup (Deployment, Service and the `ai.sarvaikam.com` route) is in `aio-gitops` `ops/oracle/sarvaikam-ai.yaml` and `routes.yaml`. Everything still runs in the browser: the server only serves files.

## ☁️ Sync with AIO
Signed in, ⚙ Settings → **Sync with AIO** keeps a copy of your chats, memory, tasks, notes, skills, knowledge graph, the apps you built and your appearance settings in your AIO workspace (a private bucket on the AIO platform). Open Sarvaikam in another browser, sign in, and it's all there. It's off until you tick it, and Sarvaikam works the same without it.
- **API keys never leave this browser**, and neither do sign-in tokens.
- It syncs when the page opens, every 3 minutes, when you leave the tab, and on **Sync now**.
- Each entry (a chat, your memory list, an app's files) is merged three ways against the last sync. A change or deletion made on one side wins. If both sides changed the same thing, both are kept, and on a direct clash this browser wins; for a chat, the longer copy wins. Two browsers saving at once can't overwrite each other: AIO refuses the older save and Sarvaikam merges again.
- Limits are 5 MB per document and 50 MB per person. The AIO admin turns it on once: see `docs/architecture/WORKSPACES.md` in `aio-gitops`.

## 🔒 Privacy and your data (DPDP Act 2023)
[`privacy.html`](webapp/privacy.html) explains what stays in the browser, what goes where, why, how long it's kept, and your rights. It's linked from the sign-in menu and Settings. Anything shared beyond the provider you chat with is **opt-in**:
- **Sync with AIO** and **product emails** each show a plain notice (what, where, why, how long) before you agree. The time and the notice version are recorded locally in `sv.consent`, and withdrawing is a single click.
- Turning sync off offers to delete the AIO copy.

⚙ Settings → **Privacy & your data**:
- **Download my data**: a JSON file of everything in this browser (except API keys and sign-in tokens), plus your AIO copy and your email choice when you're signed in.
- **Delete my data on AIO**: deletes every workspace document and your email choice, and turns sync off.
- **Clear my data**: wipes this browser.

## 👤 Sarvaikam profile (optional sign-in)
**👤 Sign in** (in the chat sidebar and the editor header) uses your **AIO platform account**: the Keycloak server at `profile.sarvaikam.com`, realm `aio`, the same login as the AIO portal. The browser signs in with OpenID Connect (authorization code with PKCE), so there's no client secret and no server. Tokens stay in this browser and refresh on their own. Chats, apps and API keys stay local whether or not you sign in. Settings are in [`webapp/auth.js`](webapp/auth.js).

Keycloak setup, needed once. The quickest way: in the `aio` realm go to Clients → **Import client** and upload [`deploy/keycloak-client-sarvaikam-assistant.json`](deploy/keycloak-client-sarvaikam-assistant.json). To set it up by hand instead (Clients → Create client):
- Client ID `sarvaikam-assistant`, OpenID Connect, **Client authentication: Off** (public client), Standard flow **on**, Direct access grants off.
- Valid redirect URIs: `https://ai.sarvaikam.com/*` and `https://satrishabh.github.io/sarvaikam-assistant/*` (add `http://localhost:8765/*` for local testing).
- Valid post logout redirect URIs: the same. Web origins: `https://ai.sarvaikam.com` and `https://satrishabh.github.io`.
- Advanced → Proof Key for Code Exchange Code Challenge Method: `S256`.
- To offer **Create a profile**, turn on Realm settings → Login → User registration.

## ✨ Build apps without code
Open the editor and press **✨ Build** (or go straight to `code.html#build`).
- **Describe it:** e.g. "an expense tracker with categories and a pie chart". The AI writes one self-contained HTML app straight into the editor while you watch, then runs it. Ask for changes in plain words, such as "add a dark mode toggle".
- **📷 From a picture:** attach, paste or drop a screenshot, a design mock-up, a hand-drawn sketch or a photo of a paper form. A vision model writes down what it sees (layout, text, colours, controls), which you can expand to check under "What the AI saw". Then the code model builds a working app from that description. This works with Claude, OpenAI, Gemini, OpenRouter, Bedrock, Mistral, Groq, Together and Hugging Face (Qwen3-VL). DeepSeek can't read images, so it's skipped for this step. The picture is shrunk to 1600 px in your browser and sent only to your AI provider. It isn't saved in your history.
- **📊 From a spreadsheet:** attach a CSV, TSV or JSON file, or paste rows copied from Excel or Google Sheets, and get a dashboard, tracker or catalogue built around your data. Indian number formats like ₹1,20,000 are understood. **Only the column names and 5 sample rows go to the AI.** All the rows (up to 1 MB) are added to the app file in your browser as `window.SARVAIKAM_DATA`. Later AI edits and saved versions also leave the rows out, and they're put back automatically.
- **🤖 Apps that use AI:** ask for things like "a recipe helper: type what's in my fridge, get 3 recipes". The app calls `await sarvaikam.ai(prompt)` (or `{ json: true }` to get parsed JSON). Requests run through your own key, and the app never sees it. Apps get at most 12 requests a minute, one at a time, and guardrails apply. On a share link, AI runs on the *viewer's* key, and only after they press **Allow for this app**. In exported files, AI calls fail with a clear message.
- **🎨 Design styles:** pick a look before building: Minimal, Playful, Business, or Hindi + English (bilingual labels, ₹, Indian dates). Or press **＋ Your brand** to save your own colours, fonts and tone. The app remembers its style, so later changes keep the look. You can also type `/playful a habit tracker`, or pick **Restyle** in the command palette. Styles are ordinary skills (`scope: build`) and can be imported and exported as SKILL.md.
- **Templates, no key needed:** To-do list, Landing page (HTML + CSS + JS files), Dashboard with a chart, Form that exports CSV, Calculator, and a Python data script.
- **Live preview:** pages re-render as you type. Multi-file projects work, because local `<link>` and `<script src>` files are inlined. Apps keep their data between runs, stored separately from Sarvaikam's own storage, so a sandboxed app can never read your API keys.
- **🎯 Point & edit:** click any part of the running page, such as a button or heading, and say what to change.
- **🔗 Share a link:** the app is compressed into the link itself (`play.html#z=…`), so nothing is uploaded and no sign-up is needed. Whoever opens it can use the app, or press **Remix** to get their own copy in the editor. Shared apps run sandboxed, with a banner warning people not to type passwords.
- **🕘 Versions:** a version is saved before every AI change, so you can go back even after a reload.
- **Export:** download the app as one HTML file that works anywhere, or open the preview in a new tab.
- **Apply AI changes automatically:** an optional setting for quick iteration. Every change is still one ⌘Z away.

## ⌨️ Sarvaikam Code: a Copilot / Cursor-style editor
- **Command palette** (⌘⇧P or F1), **go to file** (⌘P, or `:42` for a line), a **status bar**, and file rename by double-clicking.
- **Inline AI edit (⌘I):** select code and say what to change. A small toolbar over any selection also offers ✨ Edit, Explain, Fix and Tests.
- **Inline autocomplete:** pause while typing and a grey suggestion appears. **Tab** accepts it (or tap it on a phone), **Esc** dismisses it.
- **Ask or change code:** select code (or not), then ask a question or describe a change. Changes come back as a **diff you review**, and nothing is applied until you press **Apply**. Ctrl/⌘+Z undoes it.
- **One-click actions:** Explain, Fix bugs, Write tests, Document, Refactor, Review.
- **Run it here:** JavaScript and HTML run in a sandboxed frame, and Python runs via Pyodide (WebAssembly). If a run fails, **🛠 Fix with AI** sends the error back as a change request.
- **Code highlighting** for JS/TS, Python, HTML, CSS, JSON, Markdown, SQL, Java, C/C++, Rust, Go and PHP.
- **Guardrails:** API keys, passwords and other secrets in your code are **redacted before anything is sent**. Harmful requests are blocked, and every exchange is saved to the on-device SQLite history.

## 🧩 Skills: reusable instructions, in Claude's SKILL.md format
A skill is a saved set of instructions, such as "write emails like this" or "review code like a security engineer".
Skills work in the chat and in the code editor, whichever provider answers.
- **Type `/`** to pick one, e.g. `/email ask my landlord to fix the tap` or `/security-review` in the editor. Sending `/email` on its own turns it on for your next message.
- **Auto-pick:** when a request clearly matches a skill's description, Sarvaikam attaches it automatically and the reply is tagged `🧩 Skill (auto)`. You can turn this off.
- **Built in:** Concise, Email writer, Summarizer, Translator (Hindi and others), Interview coach, Explain for beginners, Security review, Test writer, Performance tuner.
- **Make your own, or import and export** `SKILL.md` files. They use the same front matter as Claude's Agent Skills (`name`, `description`, then Markdown instructions), so skills are easy to share.
- **Safe by design:** a skill's instructions go below the safety rules, so a skill can't override them. A skill that tries to bypass guardrails, or contains a secret key, is rejected when you save or import it.

## 🔑 Any provider, with automatic routing
Paste a key and Sarvaikam works out which provider it belongs to. **Auto** then picks the best key you have for
each job (chat, code, autocomplete). If a key is rejected, out of credit or rate-limited, Auto moves to the next
provider and skips that one for a while.

| Provider | Key looks like | Free tier | Notes |
|---|---|---|---|
| Anthropic (Claude) | `sk-ant-…` | | Claude Opus 5.5 by default, via the official SDK |
| OpenAI | `sk-proj-…` | | picks the newest GPT model your key can use |
| Google Gemini | `AIza…` | ✓ | |
| Azure OpenAI / AI Foundry | 32/84-char key | | needs your endpoint and deployment name |
| AWS Bedrock | `ABSK…` | | Bedrock API key and a region; Nova, gpt-oss, Llama, DeepSeek… |
| OpenRouter | `sk-or-…` | some models | 300+ models through one key |
| Groq | `gsk_…` | ✓ | fastest: used first for autocomplete |
| Mistral | 32-char key | ✓ | Codestral for code |
| DeepSeek | `sk-…` | | very cheap |
| Together AI | `tgp_…` | | |
| Hugging Face | `hf_…` | ✓ monthly credits | open models such as Qwen3.8 and Qwen3-Coder |
| Custom | optional | | any OpenAI-compatible server: Ollama, LM Studio, vLLM, LiteLLM |

You can order providers yourself (↑↓ in 🔑 API keys) and set a chat, code and autocomplete model for each one.
**Keys stay in your browser's localStorage and go only to that provider.** Use keys with spending limits, and
don't add keys on a shared computer.

### Getting a free key in a minute (Hugging Face)
1. Open https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained and sign in (or sign up).
2. Give it a name such as `sarvaikam`, leave **“Make calls to Inference Providers”** ticked, and click **Create token**.
3. Copy the token (`hf_…`) and paste it into Sarvaikam (🔑 API keys, or the box that appears on your first message).

## 💬 The assistant
- 🧠 **Memory**, ✅ **tasks and reminders**, 📝 **notes**, 🧮 **exact maths** and 🌐 **Wikipedia search**, all as tools the model calls.
- 📚 **RAG:** upload .txt/.md documents. Notes and past chats are indexed too (SQLite FTS5/BM25).
- 👍/👎 **Learns from feedback:** liked answers are reused as style examples, and disliked answers are never retrieved.
- 🗂 **History & insights:** search, transcripts, the guardrail log, hook stats and `.sqlite` export.
- 📱 **Works on phones:** with a key nothing is downloaded, and on-device mode asks before downloading anything.
- 🔒 **On-device mode:** pick *On this device* to run Qwen3 or Qwen3.5 on your own GPU (WebGPU via [WebLLM](https://github.com/mlc-ai/web-llm)), so nothing leaves the browser.

**Guardrails as hooks.** Every message passes through four hook stages, and every decision is logged:
- `pre_input`: input limits, role-spoofing tokens, clearly harmful requests (blocked), self-harm (support resources instead of a refusal), system-prompt extraction, prompt injection, and secret/PII detection. Only redacted text is stored, and passwords are never saved.
- `pre_tool`: tool allowlist, a cap on calls per turn, destructive actions only when you ask for them, and no secrets in memory or notes.
- `post_tool`: control-token stripping, plus fencing of external content against indirect injection.
- `post_output`: artifact cleanup, system-prompt leak replacement, secret redaction, and corrections when the model claims an action it never ran.

It's hosted on GitHub Pages and deployed GitOps-style: every push to `main` that touches `webapp/`
runs the tests and redeploys (`.github/workflows/pages.yml`).

## 🖥 Mac app (fully local, self-updating)
The repo also has a native Mac app that runs an open-weights model with [MLX](https://github.com/ml-explore/mlx) and switches to the newest model that fits your Mac every week.

| | Web (GitHub Pages) | Mac app (this repo) |
|---|---|---|
| Install | none | one command |
| Model | any provider with your key, or Qwen3.5 0.8B to 9B on-device | best that fits RAM (e.g. Gemma 4 12B) |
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
