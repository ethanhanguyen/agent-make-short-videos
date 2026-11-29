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

/** UI cap on footage terms — parity with the terms route's clamp
 *  (engine accepts the array unbounded; the route clamps amount to 50). */
export const MAX_TERMS_UI = 50;

// ── Discovery (ranked bet cards) ────────────────────────────────────────────
// Every knob here is a scoring/signal tunable: change it in one place and the
// score breakdown the UI shows follows. No discovery numbers live in routes.

/** Serper news + web results per discovery run. Two billable queries total. */
export const DISCOVERY_NEWS_RESULTS = 8;
export const DISCOVERY_WEB_RESULTS = 10;
/** Serper relative time window for the news lane. */
export const DISCOVERY_NEWS_WINDOW = "7d";
/** People-also-ask questions pulled into the fact block. */
export const DISCOVERY_PAA_RESULTS = 6;
/** Ideas the discovery LLM must return. */
export const DISCOVERY_MAX_IDEAS = 6;
/** Token budget for the discovery LLM call. 6 ideas × (hook + keyword +
 *  angle + why-now + cited news titles) can exceed 1200 tokens for wordy
 *  niches — truncation severs the closing bracket and the parse fails with
 *  "no parseable ideas" (seen live on niche "learn ai cheap"). */
export const DISCOVERY_LLM_MAX_TOKENS = 2000;
/** Cap on the raw LLM-output excerpt logged when parsing fails — enough to
 *  diagnose (truncated? prose? object-wrapped?), never a context flood. */
export const LLM_RAW_EXCERPT_CHARS = 300;
/** How many times the discovery LLM is asked for a parseable reply
 *  (1 initial + retries). A corrective retry converts one-off format
 *  flakiness into a solid parse; more retries would just hide real issues. */
export const DISCOVERY_LLM_RETRIES = 1;
/** News older than this contributes zero freshness (days). */
export const DISCOVERY_FRESHNESS_MAX_AGE_DAYS = 14;
/** Age (days) at/below which freshness is a perfect 1.0. */
export const DISCOVERY_FRESHNESS_FULL_DAYS = 2;
/** News with no parsable date scores this neutral freshness (unknown ≠ fresh,
 *  but shouldn't bury an idea the LLM grounded in other signals). */
export const DISCOVERY_FRESHNESS_UNKNOWN = 0.5;
/** Matched signal queries needed for demand to saturate at 1.0. */
export const DISCOVERY_DEMAND_FULL_SCALE = 4;
/** Score weights — sum to 1 so score stays on a 0-100 scale. */
export const DISCOVERY_WEIGHTS = {
  demand: 0.4,
  freshness: 0.35,
  specificity: 0.25,
} as const;
/** UI cap on the why-now context hint appended to the script prompt. */
export const CONTEXT_HINT_MAX_CHARS = 400;

/** Footage feasibility probe: keywords checked against Pexels per idea
 *  (free API, engine's own key). per_page keeps responses tiny — only the
 *  count matters, never the clips themselves. */
export const FOOTAGE_PROBE_PER_PAGE = 1;
export const FOOTAGE_PROBE_TIMEOUT_MS = 10_000;
/** Coverr returns no total count — only a hits array capped by page_size.
 *  A handful of hits is enough to distinguish "has clips" from "empty". */
export const FOOTAGE_PROBE_COVERR_PAGE_SIZE = 6;
/** Pixabay's API has no orientation filter and rejects per_page < 3 — the
 *  probe samples this many hits (well above the floor) and counts the ones
 *  the engine could actually use (portrait rendition ≥ target res).
 *  Landscape-heavy pools (e.g. 46/50 landscape for "nail polish") must not
 *  badge as "93 clips". */
export const FOOTAGE_PROBE_PIXABAY_SAMPLE = 12;
/** Probe budget for the submit-time terms preflight (free API calls). */
export const FOOTAGE_PROBE_MAX_TERMS = 3;
/** Engine parity: VideoAspect.to_resolution (app/models/schema.py:46) —
 *  the engine only accepts renditions at or above these sizes in the
 *  matching orientation, so probes must count the same way. */
export const ASPECT_RESOLUTIONS: Record<string, { w: number; h: number }> = {
  "9:16": { w: 1080, h: 1920 },
  "16:9": { w: 1920, h: 1080 },
  "1:1": { w: 1080, h: 1080 },
};

/** Human labels for material sources (preflight + error hints). */
export const SOURCE_LABELS: Record<string, string> = {
  pexels: "Pexels",
  pixabay: "Pixabay",
  coverr: "Coverr",
  ofox: "OFox AI",
};
/** The engine reads config.toml once at startup — a freshly added key is not
 *  visible to a running engine until restart (web config route states this). */
export const ENGINE_RESTART_NOTE =
  "the engine reads its config at startup — run ./dev.sh after adding a key";
