// Shared constants for the web layer. Every value that mirrors engine behavior
// carries a source citation so bumps of the pinned engine tag get re-checked.

/** Stock-footage terms requested from the terms LLM.
 *  Engine parity: app/services/task.py:402 — `amount=8 if
 *  params.match_materials_to_script else 5`. */
export const TERMS_AMOUNT_DEFAULT = 5;
export const TERMS_AMOUNT_MATCH_SCRIPT = 8;

/** Story videos should follow the script narration by default.
 *  Engine: app/models/schema.py:128 defaults the API field to False, so the
 *  wrapper must send it explicitly — config.toml seeding does not apply to
 *  /v1 API tasks. */
export const DEFAULT_MATCH_MATERIALS_TO_SCRIPT = true;

/** Narration pace assumptions for duration/cost estimates (English prose). */
export const WORDS_PER_SECOND = 2.6; // ≈156 wpm
/** CJK narration pace: Mandarin/Cantonese ≈ 4–5 chars/sec spoken. */
export const CJK_CHARS_PER_SECOND = 4.5;
/** Engine pause-tag bounds: app/utils/utils.py:431-432. */
export const PAUSE_MIN_SECONDS = 0.1;
export const PAUSE_MAX_SECONDS = 10.0;

/** Voice provider inference. Engine parity: app/services/voice.py:478-479 —
 *  `is_elevenlabs_voice()` matches the `elevenlabs:` voice-name prefix. */
export const ELEVENLABS_VOICE_PREFIX = "elevenlabs:";

/** Human labels for engine task warnings (app/services/task.py). */
export const WARNING_LABELS: Record<string, string> = {
  sonilo_bgm_failed: "AI music (Sonilo) failed — video rendered without music",
  elevenlabs_bgm_failed: "AI music (ElevenLabs) failed — video rendered without music",
  batch_materials_reused: "Some footage clips repeat across the generated variants (source pool exhausted)",
};

/** Breath pause the app inserts between script paragraphs.
 *  The engine strips ALL bracketed text from LLM-generated scripts
 *  (app/services/llm.py:979), so pause tags cannot survive generation — the
 *  app inserts them deterministically after the script comes back. Value must
 *  sit inside the engine's accepted bounds (PAUSE_MIN/MAX_SECONDS above). */
export const PARAGRAPH_PAUSE_SECONDS = 0.6;

/** Narrative length window for Shorts/Reels/TikTok (spoken seconds). */
export const TARGET_DURATION_MIN_S = 40;
export const TARGET_DURATION_MAX_S = 90;

/** A hook longer than this reads as setup, not a hook. Advisory gate. */
export const HOOK_MAX_CHARS = 140;

/** Beat structure the narrative prompt asks for (Hook → Setup → Rising →
 *  Climax → Payoff). Engine accepts up to 10 paragraphs
 *  (app/services/llm.py:24 MAX_SCRIPT_PARAGRAPH_NUMBER = 10); the UI offers
 *  the story-useful subrange. */
export const MIN_PARAGRAPH_OPTION = 1;
export const MAX_PARAGRAPH_OPTION = 6;

/** Engine prompt caps the wrapper must stay under.
 *  app/services/llm.py:25 MAX_SCRIPT_PROMPT_LENGTH / MAX_SCRIPT_SYSTEM_PROMPT_LENGTH. */
export const ENGINE_MAX_SCRIPT_PROMPT_CHARS = 2000;
export const ENGINE_MAX_SYSTEM_PROMPT_CHARS = 8000;
/** Budget for user prompt + app-appended blocks inside the 2000-char cap. */
export const USER_PROMPT_BUDGET_CHARS = 1600;

/** Spoken words per narrative paragraph (≈15–30s at WORDS_PER_SECOND). */
export const PARAGRAPH_MIN_WORDS = 40;
export const PARAGRAPH_MAX_WORDS = 80;

/** Voice pace bounds — the UI slider range and every server-side clamp
 *  (voice preview) must share one definition. Engine parity:
 *  app/services/voice.py:1219-1231 converts rate to a signed percentage, so
 *  any positive finite value is accepted; 0.8–1.2 is the product window
 *  (docs/QUALITY.md: 0.9–1.05 recommended). */
export const VOICE_RATE_MIN = 0.8;
export const VOICE_RATE_MAX = 1.2;
export const DEFAULT_VOICE_RATE = 0.95;

/** Voice preview sample. The client sends the script's first sentence when a
 *  script exists; otherwise the per-language fallback below is used. */
export const VOICE_PREVIEW_MAX_CHARS = 200;
export const VOICE_PREVIEW_TIMEOUT_MS = 20_000;
/** Server-side cache of rendered preview clips (web/.cache/voice-previews). */
export const PREVIEW_CACHE_MAX_FILES = 24;
/** Fallback path: engine audio-only task poll cadence and budget
 *  (POST /v1/audio, stop_at="audio" — app/controllers/v1/video.py:228).
 *  Edge TTS typically completes in 1–3s; the budget covers provider lag. */
export const PREVIEW_AUDIO_TASK_POLL_MS = 2_000;
export const PREVIEW_AUDIO_TASK_MAX_POLLS = 10;

/** Fallback preview sentence per supported language (voices.ts keys). */
export const PREVIEW_SAMPLE_TEXT: Record<string, string> = {
  en: "This is how your narration will sound in the final video.",
  zh: "这就是你的旁白在成片中的声音效果。",
  ja: "これが完成した動画で聞こえるナレーションの声です。",
  ko: "이것이 완성된 영상에서 들리는 내레이션 목소리입니다.",
  es: "Así sonará tu narración en el vídeo final.",
  fr: "Voici comment votre narration sonnera dans la vidéo finale.",
  de: "So klingt deine Erzählung im fertigen Video.",
};

/** Length cap for a variant angle hint appended to the script prompt. */
export const VARIANT_HINT_MAX_CHARS = 400;

// ── Footage search & pick (stock preview before render) ─────────────────────

/** Candidates returned per footage term in the picker. Four previews fit one
 *  row and cover the "first result is often not the best shot" case without
 *  flooding the API quota (each provider call requests 20+ raw results). */
export const FOOTAGE_CANDIDATES_PER_TERM = 4;

/** Raw per_page requested from the stock APIs — must exceed the candidate
 *  count because aspect/duration filtering drops most results
 *  (engine parity: pexels per_page=20, material.py:433). */
export const FOOTAGE_SEARCH_RAW_PAGE = 20;

/** Stock search HTTP budget — the engine allows (30, 60)s connect/read
 *  (material.py:437); the picker is interactive, so a tighter server cap
 *  fails fast into a visible retry hint instead of a long spinner. */
export const FOOTAGE_SEARCH_TIMEOUT_MS = 20_000;

/** In-memory TTL cache for stock searches (per provider+term+aspect). Stock
 *  libraries change slowly; the engine's own cache keeps results 24h
 *  (app/services/cache_manager.py) — a short TTL avoids duplicate API calls
 *  while iterating terms without ever serving stale misses after edits. */
export const FOOTAGE_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

/** Terms cap for one pick submission. Mirrors MAX_TERMS_UI; the engine's
 *  local-materials path accepts any list but every entry becomes a rendered
 *  clip, so the cap doubles as a runaway-cost guard. */
export const PICK_MAX_TERMS = 50;

/** Upload caps — engine parity: app/services/material_upload.py:17-18. */
export const PICK_VIDEO_UPLOAD_MAX_BYTES = 200 * 1024 * 1024;
export const PICK_IMAGE_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** Server-side download budget for one picked clip (stock CDNs serve a
 *  1080p mp4 in seconds; the budget covers slow links without hanging the
 *  request forever). */
export const PICK_DOWNLOAD_TIMEOUT_MS = 120_000;

// ── Subtitles (docs/QUALITY.md §4: bold + legible by default) ───────────────

/** Stroke width the app sends for every task — legibility over bright
 *  footage; the engine default is 1.5 (app/models/schema.py). */
export const DEFAULT_STROKE_WIDTH = 2;

/** Font size for the one-click "Bold subtitles" preset (1080×1920 window is
 *  60–70 per docs/QUALITY.md). */
export const SUBTITLE_BOLD_FONT_SIZE = 66;

/** UI cap on footage terms — parity with the terms route's clamp
 *  (engine accepts the array unbounded; the route clamps amount to 50). */
export const MAX_TERMS_UI = 50;
