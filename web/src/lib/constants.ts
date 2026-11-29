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
