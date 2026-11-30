# Configuration

Three files, three owners. Nothing else is configurable and nothing else
carries state.

| File | Owner | Committed? |
| --- | --- | --- |
| `engine/config.toml` | engine + Settings page | **no** (gitignored) |
| `engine/webui.json` | web app only | **no** (gitignored) |
| `web/.env.local` | web app only | **no** (gitignored) |

## web/.env.local

| Variable | Default | Meaning |
| --- | --- | --- |
| `MPT_API_URL` | `http://127.0.0.1:8081` | engine base URL (setup.sh picks a free port) |
| `MPT_API_KEY` | *(empty)* | engine `[app] api_key` — required only if you protect the engine API |
| `ENGINE_DIR` | `../engine` | where config.toml / webui.json live |

## engine/config.toml — keys managed by the Settings page

The page writes **only these keys** (in place, wherever the engine version
keeps them); everything else in the file is preserved untouched.

### LLM provider

| Key | Notes |
| --- | --- |
| `llm_provider` | one of `openai`, `openrouter`, `deepseek`, `moonshot`, `gemini` |
| `openai_api_key` / `openai_base_url` / `openai_model_name` | the generic OpenAI-compatible slot — this is the **Vercel AI Gateway** preset (`https://ai-gateway.vercel.sh/v1` + `zai/glm-5.3-flash`) and also native OpenAI (empty base URL) |
| `openrouter_*`, `deepseek_*`, `moonshot_*`, `gemini_*` | per-provider key/base-url/model |

Only the **selected** provider's keys are written; the others are left as-is.

### Materials

| Key | Notes |
| --- | --- |
| `video_source` | `pixabay` · `coverr` · `pexels` (legacy — no longer issues keys) · leave **unset for auto**: the web UI resolves the best keyed stock source per task (pixabay → coverr → pexels); paid AI-generation sources (ofox etc.) exist but are never auto-selected — they bill per clip |
| `pexels_api_keys` · `pixabay_api_keys` · `coverr_api_keys` | TOML arrays; comma-separated input = key rotation |

### Render & subtitles

| Key | Notes |
| --- | --- |
| `subtitle_provider` | `edge` (default, free) · `whisper` (local, ~3 GB model download) |
| `video_codec` | `h264_videotoolbox` seeded on macOS by setup.sh; `libx264` fallback; `h264_nvenc` for NVIDIA |

### Engine ports & protection (reference)

| Key | Notes |
| --- | --- |
| `listen_host` / `listen_port` | engine bind; setup.sh seeds a free port (8080 is frequently taken) |
| `[app] api_key` | when set, clients must send `x-api-key`; put the same value in `web/.env.local:MPT_API_KEY` |

## engine/webui.json

| Key | Meaning |
| --- | --- |
| `serper_api_key` | enables the Discover panel (optional; 2,500 free queries at serper.dev) |

## Applying changes

The engine reads `config.toml` at startup, but every Settings save now also
calls `POST /api/v1/config/reload`, which re-reads the file into the running
engine — a freshly saved API key is usable by the very next task, no restart.
If the engine was unreachable during the save, the Settings page says so and
a `./dev.sh` restart remains the fallback. (Import-time snapshots — the task
manager's Redis/concurrency settings — still need a restart; everything read
lazily through `config.<section>`, i.e. all API keys and material settings,
is live after a reload.)

Engine config keys added by the co-pilot:

| Key | Meaning |
| --- | --- |
| `video_min_source_duration_s` | search floor for stock sources (default 2.0): sources shorter than a cut are still usable, so the floor must not track the clip duration |
| `pixabay_search_per_page` | Pixabay search pool size (default 50) — the web footage probe samples the same value so its verdict predicts the materials stage |

## Verify configuration

- The Settings page shows an engine badge + per-service validation badges.
- `curl http://127.0.0.1:<engine-port>/ping` → `"pong"` means the engine is up.
- `GET /api/mpt/health` on the web app returns the same badges as JSON.
