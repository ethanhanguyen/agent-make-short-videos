# Short Video Studio

**Type a topic → get a finished short video.**

A professional web UI on top of a [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo)
engine: AI narration script, real stock footage, voiceover, burned subtitles,
music, and a final MP4 in 9:16 / 16:9 / 1:1 — one click, fully automatic.

| | |
|---|---|
| 🎬 **Create** | topic enhancer, script co-pilot with live duration estimate, editable footage terms, live task progress with per-stage labels, inline player + download |
| 🔍 **Discover** *(optional)* | trending topic ideas for your niche from live Google signals (Serper) distilled by the LLM |
| ⚙️ **Settings** | LLM provider (Vercel AI Gateway preset), material API keys with rotation, subtitle & codec options, per-service validation badges |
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
[Video quality](docs/QUALITY.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)

## Quick start

Requires: Python 3.11+, [uv](https://docs.astral.sh/uv/), Node 20+, pnpm, ffmpeg (auto-detected or auto-downloaded by the engine).

```bash
./setup.sh     # clone engine @ pinned tag, install deps, seed config.toml
./dev.sh       # engine :8081 + web UI :3000, opens the browser
```

1. Open **http://localhost:3000/settings** — paste your **LLM provider** key
   (default preset: Vercel AI Gateway + `zai/glm-5.3-flash`) and a **stock-footage**
   key (free at [pexels.com/api](https://www.pexels.com/api/),
   [pixabay.com/api/docs](https://pixabay.com/api/docs/) or
   [coverr.co/developers](https://coverr.co/developers)).
   Badges turn green as each service is configured.
2. Restart `./dev.sh` (the engine reads config.toml at startup).
3. Open **http://localhost:3000** — type a topic → **Generate video**. Done.

> **Minimum viable keys**: 1× LLM key + 1× footage key. Voiceover (Edge TTS),
> subtitles and rendering are free and local.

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

- **Topic enhancer** — LLM variants of your topic + a hook line + stock-footage-friendly terms; one click to apply.
- **Script co-pilot** — generate → edit → render, with a live duration estimate. Fixing a weak script *before* the render is the single biggest quality lever (see [docs/QUALITY.md](docs/QUALITY.md)).
- **Failure-aware states** — engine-offline banner, config-gap preflight, queue-full (429), "engine restarted, record lost" detection, per-stage error cards with retry guidance.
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
