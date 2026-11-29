// Pure co-pilot provenance + staleness logic. No I/O, no React — unit-testable.
// Every generated co-pilot artifact (script, terms, variants) records WHICH
// inputs produced it; stalenessIssues() compares a snapshot against the live
// inputs so the UI can warn instead of silently rendering content that no
// longer matches the user's intent (live case: applying discovery idea #2
// after generating the script for idea #1 left the old script in place with
// no signal).

import type { ScriptMode } from "./scriptPrompts";

/** The inputs a script/terms generation actually consumed. Deliberately
 *  EXCLUDES knobs that don't change whether the existing text still matches
 *  intent: voiceRate (duration estimate + structure check already recompute
 *  live), groundContext (toggling it cannot invalidate already-written text),
 *  source/clipDuration/aspect (footage-side, guarded by the submit preflight).
 *  Keeping the key set narrow is what makes the warning trustworthy instead
 *  of noisy. */
export interface CopilotProvenance {
  /** Exact topic text at generation time. */
  topic: string;
  /** Applied discovery idea, if one was attached (keyword + subject +
   *  evidence titles — the full content buildContextHint embeds). */
  appliedKeyword: string | null;
  appliedSubject: string | null;
  evidenceTitles: string[];
  language: string;
  scriptMode: ScriptMode;
  paragraphNumber: number;
  /** Hash of the composed user prompt (override + not-to-do + quality bars). */
  promptHash: string;
  at: number;
  /** Which flow produced the artifact — reedit snapshots have incomplete
   *  provenance (the task index stores only script/terms/voice/language). */
  source: "generate" | "variant" | "reedit";
}

/** The live inputs staleness is evaluated against (page state, read-only). */
export interface CopilotInputs {
  topic: string;
  appliedKeyword: string | null;
  appliedSubject: string | null;
  evidenceTitles: string[];
  language: string;
  scriptMode: ScriptMode;
  paragraphNumber: number;
  promptHash: string;
}

/** Stable, tiny, dependency-free string hash — enough to detect prompt edits
 *  without importing a crypto dependency into client state. */
export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

/** Compact human age for an ISO timestamp ("just now", "2h ago", "3d ago");
 *  null when unparsable (render nothing — never a wrong number). */
export function relativeAge(iso: string, now: number): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const mins = Math.round((now - t) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** Hours elapsed since an ISO timestamp; null when unparsable. Drives the
 *  applied-idea card's stale hint (DISCOVERY_CARD_STALE_HOURS). */
export function hoursSince(iso: string, now: number): number | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (now - t) / 3_600_000);
}

/** Snapshot the inputs that the co-pilot artifact was generated from. */
export function snapshotCopilotInputs(
  inputs: CopilotInputs,
  source: CopilotProvenance["source"],
  now: number = Date.now(),
): CopilotProvenance {
  return { ...inputs, evidenceTitles: [...inputs.evidenceTitles], at: now, source };
}

/** Human-readable staleness issues: empty = fresh. Order = most fundamental
 *  first (topic/context before phrasing knobs). Evidence titles are compared
 *  as a set-ish joined string — order is stable (discovery ranks them). */
export function stalenessIssues(
  cur: CopilotInputs,
  snap: CopilotProvenance,
): string[] {
  if (snap.source === "reedit") return []; // user explicitly chose this task
  const issues: string[] = [];
  if (cur.topic.trim() !== snap.topic.trim()) {
    issues.push("the topic changed since this script was generated");
  }
  if (
    cur.appliedKeyword !== snap.appliedKeyword ||
    cur.appliedSubject !== snap.appliedSubject ||
    cur.evidenceTitles.join("\n") !== snap.evidenceTitles.join("\n")
  ) {
    issues.push("the attached discovery context changed");
  }
  if (cur.language !== snap.language) {
    issues.push("the language changed");
  }
  if (cur.scriptMode !== snap.scriptMode) {
    issues.push("the script mode changed");
  }
  if (cur.paragraphNumber !== snap.paragraphNumber) {
    issues.push("the paragraph count changed");
  }
  if (cur.promptHash !== snap.promptHash) {
    issues.push("your script instructions changed");
  }
  return issues;
}
