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
| `video_source` | `pexels` · `pixabay` · `coverr` · `aigei` (stock), `local` (uploaded clips / footage-pick results), AI-generation sources: `wavespeed` · `volcengine_seedance` · `openai_image` · `muapi` · `ofox` · `metaso_minimax` · `useapi` · `infistar` · `jalapeno` (billed per second; never a default). `codex_image` / `loomloom` require an interactive OAuth flow and are not exposed. |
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

The engine reads `config.toml` **once at startup**. After saving in Settings,
restart `./dev.sh`. The Settings page says so explicitly after a successful save.

## Verify configuration

- The Settings page shows an engine badge + per-service validation badges.
- `curl http://127.0.0.1:<engine-port>/ping` → `"pong"` means the engine is up.
- `GET /api/mpt/health` on the web app returns the same badges as JSON.
