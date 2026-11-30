// Post-generation script handling: deterministic pause insertion and the
// structural quality gate. Both are advisory layers — they never block a
// render, but they never stay silent either.

import {
  HOOK_MAX_CHARS,
  PARAGRAPH_MIN_WORDS,
  PARAGRAPH_MAX_WORDS,
  PARAGRAPH_PAUSE_SECONDS,
  TARGET_DURATION_MAX_S,
  TARGET_DURATION_MIN_S,
} from "./constants";
import { estimateNarrationSeconds } from "./narration";
import { RANKING_ORDER_RE } from "./scriptSafety";

/**
 * Paragraph beats = non-empty segments that are not standalone pause tags.
 * Inserted tags live in their own \n\n-separated segment between beats, so
 * every consumer (beat counting, the quality gate, beat-aligned terms) must
 * count beats, not raw segments.
 */
const STANDALONE_PAUSE_RE = /^[\[(（［【]\s*pause\s*[:：]?\s*\d+(?:\.\d+)?\s*s?[\])）］】]$/i;

export function splitBeats(script: string): string[] {
  return script
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => !STANDALONE_PAUSE_RE.test(p));
}

/**
 * Insert a breath pause between paragraphs. Idempotent and canonical: any
 * existing standalone pause segments are dropped and tags are re-placed at
 * every beat junction, so re-running yields the same script. Inline tags
 * inside paragraphs are preserved. The engine strips bracketed text during
 * script GENERATION (app/services/llm.py:979), so this must run after the
 * script returns — user-edited scripts pass straight through to TTS, which
 * honors the tags (app/services/voice.py:1016-1030).
 */
export function insertParagraphPauses(script: string): string {
  const beats = splitBeats(script);
  if (beats.length < 2) return beats.join("\n\n") || script.trim();
  // Beats that already end in an inline pause tag (hand-edited scripts) keep
  // theirs; no second tag is stacked at that junction.
  const endsWithPause = (b: string) =>
    /[\[(（［【]\s*pause\s*[:：]?\s*\d+(?:\.\d+)?\s*s?[\])）］】]\s*$/i.test(b);
  const out: string[] = [beats[0]];
  for (let i = 1; i < beats.length; i++) {
    if (!endsWithPause(beats[i - 1])) out.push(`[pause: ${PARAGRAPH_PAUSE_SECONDS}s]`);
    out.push(beats[i]);
  }
  return out.join("\n\n");
}

export function countParagraphs(script: string): number {
  return splitBeats(script).length;
}

/** Lowercase, strip punctuation, collapse whitespace — so "Best AI tools,
 *  ranked!" still matches a hook of "The best AI tools ranked". */
function normalizeForHookMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Does the script open with this hook, in any normalized form? The topic
 * card's "hook already in script" guard uses this: a generated script that
 * paraphrases the hook must NOT re-arm the insert button, or clicking it
 * prepends a near-duplicate opening line.
 */
export function scriptStartsWithHook(script: string, hook: string): boolean {
  const h = normalizeForHookMatch(hook);
  if (!h) return false;
  return normalizeForHookMatch(script).startsWith(h);
}

/**
 * Is the script exactly the staged hook and nothing else? (One beat whose
 * normalized text equals the hook.) The live script check uses this to swap
 * its three "too short" warnings for a single "generate the full script"
 * hint, instead of scolding a state the topic step just nudged the user
 * into.
 */
export function isHookOnlyScript(script: string, hook: string): boolean {
  const beats = splitBeats(script);
  if (beats.length !== 1) return false;
  const h = normalizeForHookMatch(hook);
  return h.length > 0 && normalizeForHookMatch(beats[0]) === h;
}

/** First sentence of the opening paragraph — the hook the viewer hears in
 *  the first seconds. Sentence terminators include CJK/full-width marks. */
function firstSentence(text: string): string {
  const m = text.match(/^[^.!?。！？…]*[.!?。！？…]/);
  return (m ? m[0] : text).trim();
}

/**
 * Beat hygiene shared by every structural gate: paragraph-vs-requested count,
 * per-beat word budget, narration duration window. The mode-specific gates
 * (narrative story / ranking) add their own shape checks on top.
 */
function sharedBeatIssues(
  beats: string[],
  requestedParagraphs?: number,
  voiceRate?: number,
): string[] {
  const issues: string[] = [];
  if (requestedParagraphs && beats.length !== requestedParagraphs) {
    issues.push(
      `${beats.length} paragraph${beats.length === 1 ? "" : "s"} but ${requestedParagraphs} beat${requestedParagraphs === 1 ? "" : "s"} requested — each paragraph becomes one visual beat.`,
    );
  }
  const words = beats.map((b) => b.split(/\s+/).filter(Boolean).length);
  const short = words.filter((w) => w > 0 && w < PARAGRAPH_MIN_WORDS).length;
  if (short > 0) {
    issues.push(
      `${short} paragraph${short === 1 ? "" : "s"} under ${PARAGRAPH_MIN_WORDS} words — very short beats read as fragments; consider merging.`,
    );
  }
  const long = words.filter((w) => w > PARAGRAPH_MAX_WORDS).length;
  if (long > 0) {
    issues.push(
      `${long} paragraph${long === 1 ? "" : "s"} over ${PARAGRAPH_MAX_WORDS} words — long beats outlast one stock clip's attention span; consider splitting.`,
    );
  }
  const est = estimateNarrationSeconds(beats.join("\n\n"), { voiceRate });
  if (est < TARGET_DURATION_MIN_S) {
    issues.push(`≈${est}s narration — under ${TARGET_DURATION_MIN_S}s, feels like an ad bumper for Shorts/Reels.`);
  } else if (est > TARGET_DURATION_MAX_S) {
    issues.push(`≈${est}s narration — over ${TARGET_DURATION_MAX_S}s, long for a Short; tighten beats or drop a paragraph.`);
  }
  return issues;
}

export interface ScriptCheckInput {
  script: string;
  requestedParagraphs?: number;
  voiceRate?: number;
}

/**
 * Structural quality gate for narrative scripts. Returns human-readable,
 * actionable issues; empty array means the script passed every check.
 * Checks are warnings, never blockers — a user who wants a 2-minute script
 * gets one, with the trade-off named.
 */
export function checkNarrativeScript(input: ScriptCheckInput): string[] {
  const { script, requestedParagraphs, voiceRate } = input;
  const issues: string[] = [];
  const beats = splitBeats(script);
  if (beats.length === 0) return ["Script is empty."];

  const hook = firstSentence(beats[0]);
  if (hook.length > HOOK_MAX_CHARS) {
    issues.push(
      `Hook is weak: the opening sentence runs ${hook.length} chars — tighten it to land in the first 1–3 seconds (≤${HOOK_MAX_CHARS}).`,
    );
  }

  issues.push(...sharedBeatIssues(beats, requestedParagraphs, voiceRate));

  return issues;
}

/**
 * Structural quality gate for ranking scripts (the listicle contract): the
 * hook must state the count or criterion, the body must actually order its
 * entries — three anecdotes under a "ranked" title is the audited failure.
 * Same advisory contract as the narrative gate.
 */
export function checkRankingScript(input: ScriptCheckInput): string[] {
  const { script, requestedParagraphs, voiceRate } = input;
  const beats = splitBeats(script);
  if (beats.length === 0) return ["Script is empty."];
  const issues = sharedBeatIssues(beats, requestedParagraphs, voiceRate);

  const hookSentence = firstSentence(beats[0]);
  const statesCountOrCriterion =
    /\b\d+\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/.test(
      hookSentence,
    ) ||
    /\b(?:best|worst|ranked|ranking|compared?|versus|vs\.?|criterion)\b/i.test(hookSentence);
  if (!statesCountOrCriterion) {
    issues.push(
      "The hook never states what is ranked or by what criterion — rankings land when the count and the judging rule are explicit in the first seconds.",
    );
  }

  if (beats.length > 1 && !RANKING_ORDER_RE.test(beats.slice(1).join(" "))) {
    issues.push(
      "No ranking order in the body — a ranked video needs a visible order (worst to best, “number five … number one”), or the title over-promises.",
    );
  }

  return issues;
}
