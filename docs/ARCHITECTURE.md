# Architecture

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Browser                                                                  │
│   / (create)                     /settings                               │
│   form · co-pilot · task cards   provider · keys · badges                │
└──────────────┬───────────────────────────────────────────────────────────┘
               │ fetch (same-origin)
┌──────────────▼───────────────────────────────────────────────────────────┐
│ Next.js server (:3000)                                                   │
│   /api/mpt/* route handlers                                              │
│   · typed client (lib/mpt.ts) · config I/O (lib/config.ts)               │
│   · LLM helper (lib/llm.ts) · Serper (lib/serper.ts)                     │
│   · injects x-api-key · streams artifacts with byte ranges               │
└──────────────┬───────────────────────────────────────────────────────────┘
               │ HTTP
┌──────────────▼───────────────────────────────────────────────────────────┐
│ MoneyPrinterTurbo engine (:8081, pinned v1.3.11, unmodified clone)       │
│   POST /api/v1/videos            task queue (in-memory)                  │
│   GET  /api/v1/tasks[/{id}]      state: -1 fail · 4 processing · 1 done  │
│   POST /api/v1/scripts|terms|social-metadata   LLM helpers               │
│   GET  /api/v1/stream|download/{task}/{file}    artifacts                 │
│   pipeline: script → terms → voiceover → subtitles → materials → render  │
│   progress:      10      20        30          40           50    → 100  │
└──────────────────────────────────────────────────────────────────────────┘
```

## Design decisions

**Thin proxy, thick engine.** MPT already implements the entire video pipeline
with per-task parameters covering ~90% of the tunables. The web app adds no
video logic; it adds product: progressive-disclosure forms, co-pilot steps,
state handling, and config management.

**Server-side proxy only.** The browser never talks to the engine directly:
no CORS configuration, optional `x-api-key` never leaves the server, and
artifacts stream through a byte-range-aware handler (verified: `206 Partial
Content` on ranged GETs).

**One LLM, two consumers.** `lib/config.ts:resolveLlmEndpoint()` reads the
provider the engine is configured with (model id + optional base URL over the
OpenAI-compatible protocol — the same pattern agent-foundation uses for the
Vercel AI Gateway). The engine generates scripts/terms with it; the app's
helper routes (`enhance`, `research`) reuse it for topic ideation and
search-grounding. No second API key anywhere.

**Discovery is a validation pipeline, not a vibe list.** `POST /api/mpt/research`
runs four Serper signal lanes (news, web related-searches, autocomplete, PAA —
each failure degrades and is reported in `degraded[]`, never swallowed), feeds
them to the LLM which must return `{subject, keyword, angle, heat, sources[]}`
per idea, then `lib/discovery.ts` scores ideas deterministically (demand =
matched signal queries, freshness = cited-news age decay, specificity = keyword
shape; weights in `constants.ts`) and drops hallucinated citations. Every idea
is footage-probed against Pexels (the engine's own key) *before* the user
commits — a 0-clip topic is visible at click time, not at the `materials`
stage. The UI (`components/DiscoverPanel.tsx`) renders ranked bet cards with
the full evidence on expand; the applied keyword becomes `video_subject` while
the hook-title rides into the script as why-now context. `video_subject` and
"title" are deliberately separate objects: one drives search/footage, the
other drives narration.

**Config ownership.** `engine/config.toml` is the single source of truth for
engine settings; the Settings page parses it (smol-toml), locates each managed
key wherever the engine version keeps it (v1.3.11 nests everything under
`[app]`, newer versions are top-level), and writes values back in place. Files:

| File | Owner | Contains |
| --- | --- | --- |
| `engine/config.toml` | engine + settings page | all API keys, providers, render options |
| `engine/webui.json` | app only | Serper key |
| `web/.env.local` | app only | engine URL, optional engine API key |

**Task lifecycle.** Submit → `task_id`; the browser polls every 2 s and renders
stage labels mapped from progress (10 script → 20 voiceover → 30 subtitles → 40
materials → 50 rendering → 100 done). Terminal states: `1` complete (stream
artifacts), `-1` failed (`failed_stage` + `error` shown). A `410` from our proxy
means the engine lost the record (restart with in-memory state) — the card
switches to a "record lost" state instead of polling forever.

**Helper flows are logged and observable.** Every helper route
(`research`, `enhance`, `script`, `terms`, `generate`) appends one JSON line
per call to `web/.activity.jsonl` (gitignored, auto-trimmed at 512 KB) via
`lib/activity.ts` — kind, trimmed input, duration, outcome, error. The UI's
"Flow status" panel (`components/ActivityPanel.tsx`) reads it back through
`GET /api/mpt/activity` (last 50, newest first) and also offers an engine-log
tab backed by `GET /api/mpt/engine-logs` (tails `/tmp/mpt-engine.log`,
last 100 lines). Errors surface inline per card with a fix action
(`Alert` + `describeHelperError`), not in a single bottom banner.

## Failure-mode matrix

| # | Failure | Detection | Behavior |
|---|---|---|---|
| 1 | Missing/invalid LLM key | preflight dry-run at submit; config badges | seconds-level failure, actionable hint, not a wasted render |
| 2 | Footage source key missing / 0 results | task fails at `materials` stage | three gates: (a) keyless stock source → 400 at submit, named fix + configured alternative; (b) the task's actual `video_terms` are probed on the selected source at submit — all-empty blocks with a source-switch suggestion (live case: coverr vertical catalog has 0 hits for nail-polish terms despite a valid key); (c) failed materials tasks are enriched by the task proxy with `{source, sourceKeyed, alternative}` so the error card distinguishes "key missing" from "0 vertical clips" — the engine uses one error string for both |
| 3 | TTS network blip | task fails at `voiceover` | retry; custom-audio upload as escape hatch (API-supported) |
| 4 | Engine restarted mid-task | poll returns 410 via proxy | "record lost" state; artifacts may still exist on disk |
| 5 | Queue full (`max_concurrent_tasks`) | proxy maps to 429 | "engine busy" message, resubmit |
| 6 | FFmpeg stall | `ffmpeg_concat_timeout_seconds` in engine config | task fails instead of hanging at 50% |
| 7 | Whisper memory/model surprise | subtitle provider setting | default `edge` (free, local); whisper opt-in with warning |
| 8 | Script in wrong language / too long | co-pilot duration estimate + edit gate | fix before render, not after |
| 9 | Cost accidents on AI-generation sources | settings gate | paid sources are never defaults; stock sources are. OFox (text-to-video) is selectable with a model-preset selector that writes model + duration bounds + resolution as one atomic patch (mismatched pairs = guaranteed-failed paid tasks); the pre-submit estimate uses measured per-second rates (pricing.json, source + date recorded) |
| 10 | Serper absent/down | graceful degradation | Discover shows a "Serper key missing" warning + Settings link; core flow unaffected |
| 11 | Engine upstream drift | engine pinned to a release tag | bump deliberately; proxy types mirror the pinned schema |
