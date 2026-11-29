# AGENT_INSTALL.md — procedure for AI coding agents

You (a coding agent) are setting up and running **Short Video Studio** on this
machine. Follow the steps in order, verify after each one, and stop to ask the
user **only** when a step requires a secret you don't have. Do not skip
verification. Do not modify anything under `engine/` except `config.toml` /
`webui.json` as described in step 4.

## What this project is

A Next.js 15 web UI (`web/`, port 3000) driving an unmodified, pinned
[MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) `v1.3.11`
FastAPI engine (`engine/`, port auto-selected at setup, default 8081).
`setup.sh` installs everything; `dev.sh` runs both. Full context:
`README.md`, `docs/ARCHITECTURE.md`, `docs/CONFIGURATION.md`.

## Step 0 — Prerequisites

Check, in order; install what's missing:

| Need | Check | Install (macOS) | Install (Linux) |
| --- | --- | --- | --- |
| Python 3.11+ | `python3 --version` | `brew install python@3.11` | distro package / pyenv |
| uv | `uv --version` | `curl -LsSf https://astral.sh/uv/install.sh \| sh` | same |
| Node 20+ | `node --version` | `brew install node@20` | distro package / nvm |
| pnpm | `pnpm --version` | `corepack enable` then `corepack prepare pnpm@latest --activate`, else `npm i -g pnpm` | same |
| ffmpeg | `ffmpeg -version` | `brew install ffmpeg` | `apt install ffmpeg` etc. |

ffmpeg is a soft requirement (the engine can fetch it), the rest are hard.
If a hard prerequisite cannot be installed, stop and report.

## Step 1 — Setup

```bash
./setup.sh
```

Expected ending: `✅ Setup complete` plus the chosen engine port (e.g.
`engine on :8081`). The script: clones the pinned engine, runs `uv sync`,
seeds `engine/config.toml` (quality defaults, free port), creates
`web/.env.local`, installs web deps. Takes 2–5 minutes on first run.

Verify: `test -f engine/config.toml && test -d web/node_modules && echo OK`

## Step 2 — Start

```bash
./dev.sh            # blocking; run it in a background shell/tmux
```

Verify (engine port = `grep MPT_API_URL web/.env.local`):

```bash
curl -s "http://127.0.0.1:$(...port...)/ping"        # expect: "pong"
curl -s -o /dev/null -w '%{http_code}' http://localhost:3000   # expect: 200
```

## Step 3 — Configuration

Read `web/.env.local` for the engine URL/port. Check current config:

```bash
curl -s http://localhost:3000/api/mpt/health | python3 -m json.tool
```

Each `config` entry with `"ok": false` is a gap. Exactly two things are
required for a full run:

1. **LLM provider** — ask the user for one of:
   - a Vercel AI Gateway key (`AI_GATEWAY_API_KEY`, model `zai/glm-5.3-flash`), or
   - any OpenAI-compatible key (OpenAI / DeepSeek / Moonshot / OpenRouter / Gemini).
2. **Stock-footage key** — Pixabay / Coverr (free tiers; ask the user, or point them to the URLs in `docs/CONFIGURATION.md`). Pexels is legacy (no longer issues keys) — only use it if the user already has a key.

Optional: Serper key (trending-topic Discover panel).

**Apply config via the API (preferred)** — safe TOML round-trip handled server-side:

```bash
curl -s -X PUT http://localhost:3000/api/mpt/config \
  -H 'Content-Type: application/json' \
  -d '{"llm_provider":"openai","providerValues":{"openai_api_key":"<KEY>","openai_base_url":"https://ai-gateway.vercel.sh/v1","openai_model_name":"zai/glm-5.3-flash"},"pixabay_api_keys":"<KEY>"}'
```

(Pexels no longer issues API keys — use `pixabay_api_keys` or `coverr_api_keys`.)

(Adjust provider fields to what the user gave. Direct `config.toml` editing is
allowed as fallback, but note v1.3.11 keeps these keys inside the `[app]`
section — see `docs/CONFIGURATION.md`.)

**Then restart** `./dev.sh` — the engine reads config.toml only at startup.
Verify the health check again: all badges `"ok": true`.

## Step 4 — End-to-end smoke test

Submit through the web proxy (topic only — the engine's LLM writes script and terms):

```bash
TASK=$(curl -s -X POST http://localhost:3000/api/mpt/generate \
  -H 'Content-Type: application/json' \
  -d '{"video_subject":"Why the ocean matters","video_language":"en","video_source":"<configured source>","video_aspect":"9:16","video_clip_duration":4,"voice_name":"en-US-AvaMultilingualNeural-Female","subtitle_enabled":true,"n_threads":4}' \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["data"]["task_id"])')
```

Poll every 10 s until terminal state (`GET /api/mpt/tasks/$TASK`):
`state 1, progress 100` = success; `state -1` with `failed_stage`/`error` =
failure (diagnose via `docs/TROUBLESHOOTING.md`, fix, resubmit).
Typical duration: 1–4 minutes.

On success, verify the artifact and report its path to the user:

```bash
curl -s -o /tmp/test-video.mp4 \
  "http://localhost:3000/api/mpt/download/$TASK/final-1.mp4"
```

Expected: an h264+aac MP4, 1080×1920, dozens of seconds. Also open
http://localhost:3000 — the task card shows the inline player.

## Hard rules

- Secrets go only into gitignored files (`engine/config.toml`,
  `engine/webui.json`, `web/.env.local`). Never print full keys back to the
  user; mask them. Never commit them.
- The engine directory is a pinned, unmodified clone: do not refactor,
  upgrade, or patch it. Bumping `PINNED_TAG` in `setup.sh` is a deliberate act.
- Engine task state is in-memory: restarting loses the task list (files remain
  under `engine/storage/tasks/`).
- Engine logs: `/tmp/mpt-engine.log`. Web UI logs: the `dev.sh` terminal.
