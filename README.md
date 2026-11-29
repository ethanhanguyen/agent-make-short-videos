# Short Video Studio

**Type a topic → get a finished short video.**

A professional web UI on top of a [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo)
engine: AI narration script, real stock footage, voiceover, burned subtitles,
music, and a final MP4 in 9:16 / 16:9 / 1:1 — one click, fully automatic.

| | |
|---|---|
| 🎬 **Create** | topic enhancer, script co-pilot with live duration estimate, editable footage terms, **footage picker** (preview stock candidates per term, pick the best clip), **my-clips panel** (upload your own footage / render picked clips), live task progress with per-stage labels, inline player + download |
| 🔍 **Discover** *(optional)* | trending topic ideas for your niche from live Google signals (Serper) distilled by the LLM |
| ⚙️ **Settings** | LLM provider (Vercel AI Gateway preset), material API keys with rotation **incl. AI-generation sources (WaveSpeed, Seedance, …)**, subtitle & codec options, per-service validation badges |
| 🌗 **Themes** | interchangeable light/dark UI, persisted, respects system preference |

## Architecture

```
┌────────────────────────────────┐        ┌────────────────────────────────┐
│ web/  Next.js 15 · :3000       │  HTTP  │ engine/  MoneyPrinterTurbo     │
│  create page · settings page   │ ─────► │ (pinned v1.3.11) FastAPI :8081 │
│  /api/mpt/* server proxy       │        │  script → terms → materials →  │
│   · no CORS, injects x-api-key │        │  voiceover → subtitles → MP4   │
│   · byte-range video streaming │        │  config.toml holds all keys    │
└────────────────────────────────┘        └────────────────────────────────┘
```

- The engine is an **unmodified pinned clone** (`v1.3.11`) — all product logic lives in the web app.
- The Next.js server is the only thing that talks to the engine: no CORS pain, optional API-key
  auth injected server-side, and video artifacts stream through with `Range` support so
  `<video>` seeking works.
- Config lives in `engine/config.toml` (engine-owned, written by the Settings page) plus a tiny
  `engine/webui.json` for app-only settings (Serper key).

Docs: [Architecture](docs/ARCHITECTURE.md) · [Configuration](docs/CONFIGURATION.md) ·
[Video quality](docs/QUALITY.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) ·
[Agent install](docs/AGENT_INSTALL.md)

## Quick start

**Platform:** macOS & Linux (bash). Windows: use WSL. Fresh clone → first video in ~5 minutes.

### 0. Prerequisites

| Need | Check | Install |
| --- | --- | --- |
| Python 3.11+ | `python3 --version` | `brew install python@3.11` |
| [uv](https://docs.astral.sh/uv/) | `uv --version` | `curl -LsSf https://astral.sh/uv/install.sh \| sh` |
| Node 20+ | `node --version` | `brew install node@20` |
| pnpm | `pnpm --version` | `corepack enable && corepack prepare pnpm@latest --activate` (or `npm i -g pnpm`) |
| ffmpeg *(soft)* | `ffmpeg -version` | `brew install ffmpeg` — or let the engine auto-download |

### 1. Clone & set up

```bash
git clone https://github.com/ethanhanguyen/agent-make-short-videos.git
cd agent-make-short-videos
./setup.sh
```

`setup.sh` clones the pinned MoneyPrinterTurbo engine (v1.3.11), installs its
Python deps with uv, seeds `engine/config.toml` with quality defaults on a
free port (8081 by default), creates `web/.env.local`, and installs web deps.
First run takes 2–5 minutes.

**✅ Verify:** the script ends with `✅ Setup complete … engine on :<PORT>` and `engine/config.toml` + `web/node_modules` exist.

### 2. Run

```bash
./dev.sh
```

Starts the engine and the web UI together (engine log: `/tmp/mpt-engine.log`)
and opens the browser.

**✅ Verify:** `curl http://127.0.0.1:8081/ping` prints `"pong"`, and http://localhost:3000 loads (adjust the port to what setup.sh printed).

### 3. Configure (once)

Open **http://localhost:3000/settings** and fill in exactly two things:

1. **LLM provider** — default preset: **Vercel AI Gateway** (`AI_GATEWAY_API_KEY` + model `zai/glm-5.3-flash`), or any OpenAI-compatible provider
2. **Stock footage key** — free at [pexels.com/api](https://www.pexels.com/api/), [pixabay.com/api/docs](https://pixabay.com/api/docs/) or [coverr.co/developers](https://coverr.co/developers)

Click **Save**, then **restart `./dev.sh`** (the engine reads config.toml at
startup only). Everything else — voiceover, subtitles, rendering — is free and local.

**✅ Verify:** all status badges on the Settings page are green.

### 4. Create your first video

Open **http://localhost:3000** → type a topic → **Generate video**.

**✅ Verify:** the task card runs through *Script → Voiceover → Subtitles →
Materials → Rendering* and ends with an inline player + download button.
First render takes 1–4 minutes; later ones are faster (warm caches).

Stuck? → [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

### Install with a coding agent

Let Claude Code / OpenCode / Cursor do all of the above. Paste this into your agent:

```text
Read https://raw.githubusercontent.com/ethanhanguyen/agent-make-short-videos/main/docs/AGENT_INSTALL.md
and follow it to set up, configure, and verify this repo (~/agent-make-short-videos).
Only ask me for the API keys that are missing (LLM + one stock-footage source).
```

The agent checks prerequisites, runs setup, starts both services, asks you
only for missing keys, applies them, and finishes with a rendered test video
as proof. Full procedure: [docs/AGENT_INSTALL.md](docs/AGENT_INSTALL.md).

## LLM configuration (Vercel AI Gateway + GLM)

Settings → Provider → **OpenAI / Vercel AI Gateway**:

| Field | Value |
| --- | --- |
| API key | your `AI_GATEWAY_API_KEY` |
| Base URL | `https://ai-gateway.vercel.sh/v1` |
| Model id | `zai/glm-5.3-flash` (verify against the gateway's `/v1/models`) |

One provider serves both the engine (scripts, terms) and the app's helper layer
(topic enhancement, discovery) — a single key, a single code path over the
OpenAI-compatible protocol. Any other OpenAI-compatible provider works the same
way; leave Base URL empty for native OpenAI.

## What the UI adds over the raw engine

- **Topic enhancer** — LLM variants of your topic + a hook line (one click inserts it into the script) + stock-footage-friendly terms; one click to apply.
- **Script co-pilot** — generate → edit → render, with a live duration estimate (language-, pause- and pace-aware). Optional grounding in live web context (Serper). Fixing a weak script *before* the render is the single biggest quality lever (see [docs/QUALITY.md](docs/QUALITY.md)).
- **Story ordering** — "Match visuals to script order" (default on): terms follow the narration chronologically and clips stay in story order.
- **Footage picker** — batch-search stock candidates for every term (Pexels/Pixabay/Coverr), preview each clip inline, pick the best match per beat, and render from your selection. Unpicked terms are skipped; picked clips repeat to cover the narration.
- **My clips** — upload your own footage (mp4/webm/mov or images with slow-zoom motion) and render from it, ordered the way you arrange it.
- **AI material sources** — WaveSpeed, Volcengine Seedance, OpenAI image→clip, MuAPI, OFox, Metaso MiniMax, useapi, infistar, Jalapeno — configured in Settings, billed per second, never a default; the engine generates only what the narration needs.
- **Failure-aware states** — engine-offline banner, config-gap preflight, queue-full (429), "engine restarted, record lost" detection, per-stage error cards with retry guidance, engine warning surfacing (e.g. music generation fallback), live AI-generation sub-phases.
- **Durable history** — task subjects are persisted locally, so finished and failed tasks survive page reloads and engine restarts.
- **Everything tunable** — language, aspect, voice, video count, script paragraphs, prompt override, material source, clip duration, concat/transition mode, subtitle styling and position, BGM volume — grouped from 2-click simple to full power.

## Security notes

- Secrets live only in gitignored files: `engine/config.toml`, `engine/webui.json`, `web/.env.local`. The engine directory is ignored in its entirety.
- The Settings page masks key fields (write-only display) and the API key never reaches the browser.
- The engine binds `127.0.0.1` by default and runs unauthenticated locally; if you expose it, set `api_key` in config.toml — the proxy picks it up from `web/.env.local` (`MPT_API_KEY`).
- Nothing user-generated (videos, uploads) is committed; they live under `engine/storage/`.

## Known limitations

- The engine keeps task state **in memory** — restarting `dev.sh` loses the task
  list (finished videos remain on disk in `engine/storage/tasks/`). Redis-backed
  state is available in the engine config (`enable_redis`) if you need durability.
- Engine is pinned to `v1.3.11`; the proxy types mirror that version's schema. Bump the tag in `setup.sh` deliberately.
- Writing settings drops comments from `config.toml` (values are preserved).

## Repository layout

| Path | Purpose |
| --- | --- |
| `setup.sh` | one-time install + config seed with quality defaults |
| `dev.sh` | run engine + web UI together |
| `web/src/lib/mpt.ts` | typed engine client (schema-mirrored) |
| `web/src/lib/config.ts` | config.toml / webui.json read-write + validation |
| `web/src/lib/serper.ts` | discovery + research grounding |
| `web/src/lib/llm.ts` | OpenAI-compatible helper call (gateway mode) |
| `web/src/app/api/mpt/*` | server-side proxy routes |
| `web/src/app/page.tsx` | create page |
| `web/src/app/settings/page.tsx` | settings page |
| `docs/` | architecture, configuration, quality, troubleshooting |

## License

MIT.
