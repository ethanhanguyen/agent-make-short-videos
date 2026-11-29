// Narration duration estimation shared by the co-pilot UI and the cost
// pre-flight. Language-aware (Latin vs CJK), pause-tag aware, pace-aware —
// replaces the whitespace word-count that collapsed for Chinese scripts.

import {
  CJK_CHARS_PER_SECOND,
  PAUSE_MAX_SECONDS,
  PAUSE_MIN_SECONDS,
  WORDS_PER_SECOND,
} from "./constants";

/** Engine-style pause tags: [pause: 0.6s] — bracket or paren form
 *  (app/utils/utils.py:411-432). */
const PAUSE_TAG = /[\[(（［【]\s*pause[:：]?\s*(\d+(?:\.\d+)?)\s*s?[\])）］】]/gi;

export function countPauseSeconds(script: string): number {
  let total = 0;
  for (const m of script.matchAll(PAUSE_TAG)) {
    const v = Number(m[1]);
    if (Number.isFinite(v)) total += Math.min(Math.max(v, PAUSE_MIN_SECONDS), PAUSE_MAX_SECONDS);
  }
  return total;
}

export function countCjkChars(text: string): number {
  // CJK unified ideographs + kana + hangul syllables.
  return (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
}

/** Estimated spoken narration length in seconds. */
export function estimateNarrationSeconds(
  script: string,
  opts?: { voiceRate?: number },
): number {
  const stripped = script.replace(PAUSE_TAG, " ");
  const cjk = countCjkChars(stripped);
  const words = stripped
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const spoken = words / WORDS_PER_SECOND + cjk / CJK_CHARS_PER_SECOND;
  const rate = opts?.voiceRate && opts.voiceRate > 0 ? opts.voiceRate : 1;
  return Math.round((spoken + countPauseSeconds(script)) / rate);
}

/** Voice provider inference mirroring the engine's dispatch
 *  (app/services/voice.py:478-479,737-742). */
export function resolveVoiceProvider(voiceName: string | undefined): string {
  return (voiceName ?? "").startsWith("elevenlabs:") ? "elevenlabs" : "edge";
}
