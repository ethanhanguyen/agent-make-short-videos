# Troubleshooting

## Services

| Symptom | Diagnosis | Fix |
| --- | --- | --- |
| "Engine is not reachable" banner | `tail -f /tmp/mpt-engine.log` | engine crashed or port moved — check `listen_port` in `engine/config.toml` matches `web/.env.local:MPT_API_URL` |
| Port 8080/8081 already in use | `lsof -nP -iTCP:8081 -sTCP:LISTEN` | `setup.sh` picks a free port at seed time; if it collides later, change `listen_port` + `MPT_API_URL` together |
| `./dev.sh` exits immediately | see its stdout | one service failed to start; the engine log is at `/tmp/mpt-engine.log` |
| Settings saved but behavior unchanged | — | keys hot-reload into the running engine automatically (`POST /api/v1/config/reload`, called by the settings save). If the engine was down during the save, restart `./dev.sh` |
| "0 vertical clips found on <source>" after a task failed | the failed task's live probe verdict (all its terms, any-usable) | true-empty → the submit preflight already auto-broadens terms and fails over to the next keyed source; if it still blocks, broaden the terms or add a second source key. `live: "ok"` + failure ⇒ stale engine config — the settings save now reloads it, restart only as fallback |
| Discover / helper button does nothing | open the **Flow status** panel (right column) | inline error names the cause; "Serper key missing" → paste a serper.dev key in Settings |

## Configuration

| Symptom | Fix |
| --- | --- |
| "LLM provider needs API key + model id" badge | Settings → provider → fill key **and** (for the gateway preset) model id like `zai/glm-5.3-flash` |
| Gateway auth error mentions `AI_GATEWAY_API_KEY` | the key is invalid/expired — create one at vercel.com → AI Gateway → API keys |
| "engine returned 405/404" in a helper step | engine version drift — the proxy types mirror the pinned tag; re-check `PINNED_TAG` in `setup.sh` |
| Config file looks "short" after saving | v1.3.11 keeps settings inside `[app]` — the writer preserves layout; verify with `python3 -c "import tomllib; print(len(tomllib.load(open('engine/config.toml','rb'))))"` |

## Tasks

| Symptom | Fix |
| --- | --- |
| Task fails at `script` / `terms` stage | LLM problem — check the provider badge, then resubmit |
| Task fails at `materials` stage | footage source key missing/quota, or zero results for the terms — switch source or broaden terms (docs/QUALITY.md §2) |
| Task fails at `voiceover` | transient TTS outage — resubmit; or supply custom audio |
| Task stuck at low progress | queue behind other tasks, or long material downloads — check the engine log |
| "Engine restarted — record lost" | in-memory task state was lost; the MP4 may still exist in `engine/storage/tasks/<task_id>/` |
| Video won't seek in the player | the stream proxy forwards `Range` headers (verified `206`); if broken, check an upstream proxy isn't stripping them |

## Environment

| Symptom | Fix |
| --- | --- |
| Engine log: FFmpeg not found | install ffmpeg (`brew install ffmpeg`) — or let the engine auto-download |
| Whisper chosen and it downloads gigabytes | it's opt-in by design; switch `subtitle_provider` back to `edge` in Settings |
| macOS gatekeeper / permissions on first run | the engine only writes inside its own directory; approve if prompted |

## Clean slate

```bash
# stop services, then:
rm engine/config.toml engine/webui.json   # forgets all keys (re-run setup.sh to reseed)
rm -rf web/.next                          # force a fresh web build
./setup.sh && ./dev.sh
```
