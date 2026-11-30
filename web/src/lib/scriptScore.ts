// Deterministic script scorecard: turns the existing pure gates into one
// 0–100 score with named, fix-shaped failures. This is the measurement layer
// the generation loop optimizes against — the audited failure case ("The best
// AI tools ranked" → anecdote mush with invented measurements) passed every
// single gate while scoring ~35% here.
//
// Design constraints:
// - Pure and dependency-light: composes scriptCheck + scriptSafety outputs,
//   never calls an LLM. Runs per candidate, client- or server-side.
// - Five dimensions, 20 points each — explainable beats clever: a score the
//   user (and the revise call) can act on must decompose into named fixes.
// - "Failures" are the revise call's input: every note names the fix, never
//   just the problem (same contract as the safety findings).

import {
  checkNarrativeScript,
  checkRankingScript,
  splitBeats,
} from "./scriptCheck";
import type { ScriptMode } from "./scriptPrompts";
import {
  factLint,
  lintFabricatedPersona,
  lintTitleHook,
  scanScriptSafety,
} from "./scriptSafety";
import { estimateNarrationSeconds } from "./narration";
import { TARGET_DURATION_MAX_S, TARGET_DURATION_MIN_S } from "./constants";

export interface ScorecardDimension {
  /** promise | fabrication | structure | style | duration */
  id: string;
  pass: boolean;
  /** Empty when passed; otherwise fix-naming notes. */
  notes: string[];
}

export interface ScriptScorecard {
  /** 0–100, 20 per passed dimension. */
  score: number;
  dims: ScorecardDimension[];
  /** Every failure note, flattened — the revise call's input. */
  failures: string[];
}

export interface ScoreScriptInput {
  script: string;
  /** The topic/title at generation time — the promise the script must keep. */
  subject: string;
  mode: ScriptMode;
  grounded: boolean;
  groundingBlock: string;
  requestedParagraphs?: number;
  voiceRate?: number;
}

/** Accept threshold for the generation loop: at or above this, the best
 *  candidate ships without a revise round. 80 = at most one 20-point dim
 *  failing. */
export const SCRIPT_SCORE_ACCEPT = 80;

export function scoreScriptCandidate(input: ScoreScriptInput): ScriptScorecard {
  const { script, subject, mode, grounded, groundingBlock, requestedParagraphs, voiceRate } = input;
  const dims: ScorecardDimension[] = [];
  const beats = splitBeats(script);
  const empty = beats.length === 0;

  // 1. Promise fulfillment — title ↔ script consistency incl. the ranking
  //    deliverable ("ranked" titles need an actual ordering).
  const promiseWarnings = empty ? ["Script is empty."] : lintTitleHook(subject, script);
  dims.push({ id: "promise", pass: !empty && promiseWarnings.length === 0, notes: promiseWarnings });

  // 2. Fabrication — grounded: every specific must trace to the pack;
  //    ungrounded: no invented personal experiments/measurements at all.
  const fabricationNotes = empty
    ? ["Script is empty."]
    : grounded
      ? factLint(script, groundingBlock)
      : lintFabricatedPersona(script).map((f) => f.message);
  dims.push({ id: "fabrication", pass: !empty && fabricationNotes.length === 0, notes: fabricationNotes });

  // 3. Structure — the mode's own contract gate. Explainer opted out of a
  //    beat contract, so its structure dimension measures nothing (passes)
  //    — the other four dimensions still apply.
  const structureInput = { script, requestedParagraphs, voiceRate };
  const structureNotes = empty
    ? ["Script is empty."]
    : mode === "ranking"
      ? checkRankingScript(structureInput)
      : mode === "narrative"
        ? checkNarrativeScript(structureInput)
        : [];
  dims.push({ id: "structure", pass: !empty && structureNotes.length === 0, notes: structureNotes });

  // 4. Delivery style — AI-tell lexicon, filler transitions, persona claims
  //    at the safety layer. Policy hits (blocked downstream) count here too.
  const safety = empty ? { style: [], policy: [] } : scanScriptSafety(script);
  const styleNotes = empty
    ? ["Script is empty."]
    : [...safety.style, ...safety.policy].map((f) => f.message);
  dims.push({ id: "style", pass: !empty && styleNotes.length === 0, notes: styleNotes });

  // 5. Duration — the spoken 40–90s window.
  const est = empty ? 0 : estimateNarrationSeconds(beats.join("\n\n"), { voiceRate });
  const durationNotes = empty
    ? ["Script is empty."]
    : est >= TARGET_DURATION_MIN_S && est <= TARGET_DURATION_MAX_S
      ? []
      : [
          est < TARGET_DURATION_MIN_S
            ? `≈${est}s narration — under ${TARGET_DURATION_MIN_S}s, feels like an ad bumper for Shorts/Reels.`
            : `≈${est}s narration — over ${TARGET_DURATION_MAX_S}s, long for a Short; tighten beats or drop a paragraph.`,
        ];
  dims.push({ id: "duration", pass: !empty && durationNotes.length === 0, notes: durationNotes });

  const score = dims.filter((d) => d.pass).length * 20;
  const failures = dims.flatMap((d) => d.notes);
  return { score, dims, failures };
}
