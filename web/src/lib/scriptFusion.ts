// Fused script generation: ONE LLM call returns the narration beats, one
// stock-footage term per beat, and title candidates — instead of the engine's
// two sequential calls (scripts → terms). Why web-side: the engine's
// format_response strips ALL bracketed/parenthesized text from scripts
// (app/services/llm.py:977-982), so a JSON payload cannot ride the engine
// /api/v1/scripts endpoint. The web `chat()` helper already resolves the same
// provider from engine config and records measured cost.
//
// The engine script+terms path stays alive as the fallback: any parse/validation
// failure here degrades to exactly the pre-fusion behavior, logged — never
// silent.

import { parseJsonObject } from "./llm";
import {
  FUSED_TITLE_MAX_CHARS,
  MAX_TERMS_UI,
  PARAGRAPH_MAX_WORDS,
  PARAGRAPH_MIN_WORDS,
  TITLE_CANDIDATE_COUNT,
} from "./constants";

/** Output contract appended to the SYSTEM prompt for the fused call. Kept out
 *  of the user block so the engine-cap budget discipline stays untouched. */
export const FUSED_OUTPUT_CONTRACT =
  `

## Output format (mandatory):
Reply ONLY as JSON: {"beats":[{"text":"...","term":"..."}],"titles":["..."]}.
1. "beats": the narration paragraphs in order — every "text" is one spoken beat (plain prose, no markdown, no brackets), every "term" is ONE concrete visual stock-footage search phrase for that beat (2-6 words, scenes/objects/actions, e.g. "city skyline timelapse" — it must exist as vertical stock clips).
2. "titles": ${TITLE_CANDIDATE_COUNT} candidate platform titles for this video — specific, curiosity-driven, at most ${FUSED_TITLE_MAX_CHARS} characters, each consistent with what the script actually delivers.
3. no text outside the JSON.`;

export interface FusedBeat {
  text: string;
  term: string;
}

export type FusedParseResult =
  | { ok: true; beats: FusedBeat[]; terms: string[]; titles: string[] }
  | { ok: false; reason: string };

/** Strip prose/markdown residue the model may have wrapped around beat text —
 *  same goal as the engine's format_response, applied per beat. */
function cleanBeatText(raw: string): string {
  return raw
    .replace(/```(?:json)?/g, "")
    .replace(/\[.*?\]/g, "")
    .replace(/\(.*?\)/g, "")
    .replace(/\*/g, "")
    .trim();
}

/** A usable footage term: short, concrete, comma-free (the engine splits
 *  comma-separated strings, so commas inside one term would fork it). */
function cleanTerm(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[,\n]/g, " ")
    .replace(/\[.*?\]/g, "")
    .replace(/\(.*?\)/g, "")
    .trim()
    .slice(0, 80);
}

/**
 * Parse the fused reply into beats/terms/titles. Escalating tolerance mirrors
 * llm.ts's parse helpers: direct JSON.parse → code-fence/brace slice →
 * object-wrapped any-array key. Validation failures return a NAMED reason so
 * the fallback path (and the activity log) can say exactly what was wrong.
 */
export function parseFusedReply(
  raw: string,
  expectedBeats?: number,
): FusedParseResult {
  if (!raw.trim()) return { ok: false, reason: "empty_reply" };
  const obj = parseJsonObject<Record<string, unknown>>(raw);
  const rawBeats = obj.beats;
  if (!Array.isArray(rawBeats) || rawBeats.length === 0) {
    return { ok: false, reason: "no_beats_array" };
  }
  const beats: FusedBeat[] = [];
  for (const b of rawBeats) {
    const text = cleanBeatText(String((b as Record<string, unknown>)?.text ?? ""));
    if (!text) continue;
    const term = cleanTerm((b as Record<string, unknown>)?.term);
    beats.push({ text, term });
  }
  if (beats.length === 0) return { ok: false, reason: "no_usable_beats" };
  // Beat-count contract: the narrative/ranking contracts pin paragraph_number.
  // One missing beat is repaired by trimming to what arrived (the scorecard's
  // structure dim will flag a real shortfall); zero tolerance for garbage.
  const clipped = beats.slice(0, expectedBeats ?? beats.length);
  const terms = clipped
    .map((b) => b.term)
    .filter(Boolean)
    .slice(0, MAX_TERMS_UI);
  const rawTitles = Array.isArray(obj.titles) ? obj.titles : [];
  const titles = rawTitles
    .map((t) => cleanBeatText(String(t ?? "")))
    .filter(Boolean)
    .slice(0, TITLE_CANDIDATE_COUNT)
    .map((t) => t.slice(0, FUSED_TITLE_MAX_CHARS));
  return { ok: true, beats: clipped, terms, titles };
}

/** Beats joined back into the pipeline's paragraph-separated script shape. */
export function joinBeats(beats: FusedBeat[]): string {
  return beats.map((b) => b.text).join("\n\n");
}

/** Sanity check surfaced to the log/UI: beats far outside the 40–80-word
 *  contract suggest the fused reply degraded (not fatal — the scorecard
 *  judges the real thing). */
export function beatsOutsideWordBudget(beats: FusedBeat[]): number {
  return beats.filter((b) => {
    const words = b.text.split(/\s+/).filter(Boolean).length;
    return words < PARAGRAPH_MIN_WORDS * 0.5 || words > PARAGRAPH_MAX_WORDS * 1.5;
  }).length;
}
