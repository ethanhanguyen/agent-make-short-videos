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

// ── Fused script generation (script + terms + titles in one LLM call) ───────
/** Title candidates requested alongside the fused script. Linted against the
 *  script's hook at generation time (lintTitleHook) — the title↔hook promise
 *  check moves from post-render to script time. */
export const TITLE_CANDIDATE_COUNT = 3;
/** Token budget for the title-regeneration call (3 titles fit easily; the
 *  budget absorbs JSON scaffolding). */
export const TITLE_REGEN_LLM_MAX_TOKENS = 500;
/** Platform title cap used to clamp fused titles (llm.py:1219 tiktok spec:
 *  100 chars — the tightest of the four platforms). */
export const FUSED_TITLE_MAX_CHARS = 100;
/** Token budget for the fused call: script beats + one term each + titles.
 *  Sized above DISCOVERY_LLM_MAX_TOKENS (3 beats × ~80 words + metadata). */
export const FUSION_LLM_MAX_TOKENS = 3500;
/** Fused generation default. A WebUiSettings `script_fusion: false` override
 *  wins; the engine script+terms path stays as the fallback either way. */
export const SCRIPT_FUSION_DEFAULT = true;
/** Rough chars→tokens divisor for ESTIMATED engine-path LLM cost records
 *  (the engine endpoints return no usage; estimate ≈ 4 chars/token). */
export const ESTIMATED_CHARS_PER_TOKEN = 4;

// ── Social metadata ─────────────────────────────────────────────────────────
/** Default platform for social metadata when the request doesn't name one.
 *  Engine parity: app/services/llm.py:1219 PLATFORM_SPECS keys. */
export const SOCIAL_PLATFORM_DEFAULT = "tiktok";
export const SOCIAL_PLATFORMS = [
  "tiktok",
  "youtube_shorts",
  "instagram_reels",
  "facebook_reels",
] as const;

// ── Channel visual-repetition guard ─────────────────────────────────────────
/** Warn when more than this % of the submitted footage terms already appear
 *  in the recent task window's terms — the visual half of the template-farm
 *  tell (script similarity can't see it). */
export const DEFAULT_VISUAL_REPEAT_PCT = 60;

/** UI cap on footage terms — parity with the terms route's clamp
 *  (engine accepts the array unbounded; the route clamps amount to 50). */
export const MAX_TERMS_UI = 50;

// ── Script prompt budget (script route composition) ────────────────────────
/** Engine silently truncates overlong prompts at ENGINE_MAX_SCRIPT_PROMPT_CHARS
 *  (app/services/llm.py:860) — the route composes blocks itself and must keep
 *  the joined total under the cap. Per-block caps below sum worst-case above
 *  the cap, so the route drops lowest-priority blocks and logs the drop. */
/** Per-block cap for the live-web grounding block (researchContext). */
export const GROUNDING_BLOCK_MAX_CHARS = 700;
/** Separator between composed prompt blocks ("\n\n" ×2 chars). */
export const PROMPT_BLOCK_SEPARATOR = "\n\n";
/** Topic-variant subjects the enhancer must return. */
export const ENHANCE_SUBJECT_COUNT = 8;
/** Token budget for the enhancer call: 8 subjects + terms + hook fits well
 *  under this; the old inline 1000 was sized for 5 subjects. */
export const ENHANCE_LLM_MAX_TOKENS = 1600;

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
export const DISCOVERY_MAX_IDEAS = 10;
/** Token budget for the discovery LLM call. 10 ideas × (hook + keyword +
 *  angle + why-now + cited news titles) exceed 2000 tokens for wordy
 *  niches — truncation severs the closing bracket and the parse fails with
 *  "no parseable ideas" (seen live on niche "learn ai cheap"). */
export const DISCOVERY_LLM_MAX_TOKENS = 3000;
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
/** UI cap on the why-now context hint appended to the script prompt. Room for
 *  the hook/angle/heat summary plus up to DISCOVERY_EVIDENCE_MAX_TITLES news
 *  titles (the factual grounding the idea was ranked on). */
export const CONTEXT_HINT_MAX_CHARS = 600;
/** News titles carried from an applied discovery idea into the script's
 *  why-now context — the evidence the script LLM never otherwise sees. */
export const DISCOVERY_EVIDENCE_MAX_TITLES = 3;
/** Char cap for the evidence portion of the context hint. */
export const DISCOVERY_EVIDENCE_MAX_CHARS = 300;

// ── Monetization-safety preflight ───────────────────────────────────────────
/** Word-shingle size for channel-similarity — 4-grams imply real reuse, not
 *  common phrasing. */
export const SHINGLE_N = 4;
/** Channel-similarity cap: warn when more than this % of the new script's
 *  shingles appear in one prior script (containment). */
export const DEFAULT_MAX_OVERLAP_PCT = 35;
/** Number of recent scripts the similarity window compares against. */
export const DEFAULT_WINDOW_SIZE = 20;
/** Hook-containment threshold: above this, two videos open the same way. */
export const DEFAULT_HOOK_OVERLAP_PCT = 70;
/** Applied-idea card: past this age (hours since the discovery run that
 *  produced it) the card suggests re-running Discover — a "2-day-old story"
 *  ages out of its own why-now framing. */
export const DISCOVERY_CARD_STALE_HOURS = 24;

// ── Create-page layout ──────────────────────────────────────────────────────
/** Left/right grid split. While a task renders, the form shrinks to a 420px
 *  sidebar so the task canvas dominates; otherwise the form takes ~60% so the
 *  co-pilot and discovery evidence have room to breathe. */
export const CREATE_GRID_RENDERING = "lg:grid-cols-[420px_1fr]";
export const CREATE_GRID_IDLE = "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]";
/** Scrollable discovery idea list height — ranked cards beyond ~5 stay
 *  reachable without pushing the topic form below the fold. */
export const DISCOVERY_LIST_MAX_HEIGHT = "28rem";

/** Footage feasibility probe: keywords checked against the selected stock
 *  source per idea (free API, engine's own key). Page sizes mirror the
 *  engine's own searches (material.py) — the probe must read the same pool
 *  the engine will, or its verdict diverges from the materials stage. */
export const FOOTAGE_PROBE_PEXELS_PAGE_SIZE = 20;
export const FOOTAGE_PROBE_TIMEOUT_MS = 10_000;
/** Coverr: the engine fetches page_size hits and duration-filters them
 *  (material.py search_videos_coverr) — same page size here. */
export const FOOTAGE_PROBE_COVERR_PAGE_SIZE = 20;
/** Pixabay's API has no orientation filter and rejects per_page < 3 — the
 *  probe samples this many hits and counts the ones the engine could
 *  actually use (portrait rendition ≥ target res AND source duration ≥ the
 *  clip duration in use — the engine's search applies the same duration
 *  prefilter, so a probe that ignores it disagrees with the engine: the
 *  "probe said 1/3 ok, engine found 0" live case).
 *  Landscape-heavy pools (e.g. 46/50 landscape for "nail polish") must not
 *  badge as "93 clips". */
export const FOOTAGE_PROBE_PIXABAY_SAMPLE = 50;
/** Submit-time terms preflight probes EVERY submitted term up to this cap
 *  (free API calls; MAX_TERMS_UI is the UI's own terms cap, so the two
 *  ceilings are one value by construction). The old 3-term cap left terms
 *  4..N silently unprobed — a keyed-but-empty term could still reach the
 *  materials stage, which is the exact failure the preflight exists to
 *  catch. */
export const FOOTAGE_PROBE_TERMS_CAP = MAX_TERMS_UI;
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
/** Stock sources gated on an API key (ofox is paid AI generation, not stock). */
export const STOCK_SOURCES = ["pexels", "pixabay", "coverr"] as const;
/** Auto-resolution preference order. Pexels is LAST: it no longer issues API
 *  keys (deprecated for new users) while existing keys keep working, and
 *  docs/QUALITY.md ranks pixabay > coverr on general footage quality. */
export const STOCK_SOURCE_PREFERENCE = ["pixabay", "coverr", "pexels"] as const;
/** Last-ditch label when nothing at all is keyed — the badge and preflight
 *  must still name a concrete source rather than an empty string. */
export const DEFAULT_VIDEO_SOURCE = "pexels";
/** The engine reads config.toml once at startup — a freshly added key is not
 *  visible to a running engine until restart (web config route states this). */
export const ENGINE_RESTART_NOTE =
  "the engine reads its config at startup — run ./dev.sh after adding a key";

// ── Adaptive clip duration (first principles) ───────────────────────────────
// The narration audio is the master timeline; the engine fills it with cuts
// of at most `video_clip_duration` seconds (video.py slices sources into
// segments of that length). The setting therefore does two jobs at once:
// (a) PACING — cut rhythm = narration_seconds / clip_duration;
// (b) SUPPLY — the engine's stock search discards sources shorter than the
//     clip duration (material.py minimum_duration), so a bigger clip duration
//     shrinks the usable catalog. The constants below let the app derive the
//     value from the script + the live probe instead of a fixed number.

/** Default clip duration (seconds) when nothing better is known — the
 *  long-standing manual default, kept as the fallback when no script or no
 *  probe data exists to derive from. */
export const DEFAULT_CLIP_DURATION_S = 4;
/** Cut-rhythm target for Shorts/Reels pacing: narration_seconds / this value
 *  is the ideal cut length before supply constraints are applied. */
export const TARGET_CUT_COUNT = 15;
/** Pacing floor/ceiling for a single cut. Below ~2.5s a cut reads as a flash
 *  frame; above ~6s static stock footage feels slideshow-like. */
export const CLIP_DURATION_MIN_S = 2.5;
export const CLIP_DURATION_MAX_S = 6;
/** Footage seconds the probe must find beyond the narration length before a
 *  candidate clip duration counts as covered (frame-rounding margin — the
 *  engine itself adds a safety margin, video.py _VIDEO_DURATION_SAFETY_MARGIN). */
export const COVERAGE_MARGIN_S = 1;
/** Step size when walking the candidate clip duration down from the pacing
 *  ideal to the floor while hunting for a supply-covered value (seconds). */
export const CLIP_DURATION_STEP_S = 0.5;
/** Engine parity: app/services/material.py search floor — sources shorter
 *  than this are discarded even with the relaxed prefilter (config key
 *  `video_min_source_duration_s`). Probes must filter identically or their
 *  verdict diverges from the engine's. */
export const VIDEO_MIN_SOURCE_DURATION_S = 2;

// ── Subtitle defaults (per aspect, Advanced-overridable) ────────────────────
/** 9:16 is the co-pilot's default aspect; the values mirror the engine's
 *  defaults (schema.py) so an untouched form renders exactly as the engine
 *  would render it without the app. */
export const DEFAULT_FONT_SIZE = 64;
export const DEFAULT_SUBTITLE_POSITION = "two_thirds_bottom";
