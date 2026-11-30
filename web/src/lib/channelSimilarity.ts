// Channel-similarity preflight: the automated counter to YouTube's
// "inauthentic content" review, which judges the CHANNEL CORPUS, not one
// video — mass-produced sameness across uploads is the #1 demonetization
// trigger for faceless channels.
//
// Deterministic, no LLM: word-shingle containment between the new script and
// the channel's recent scripts (task index), plus hook-repetition detection.
// Runs in the generate-route preflight; severity (warn/block) is a setting.

import {
  DEFAULT_HOOK_OVERLAP_PCT,
  DEFAULT_MAX_OVERLAP_PCT,
  DEFAULT_WINDOW_SIZE,
  SHINGLE_N,
} from "./constants";

export {
  DEFAULT_HOOK_OVERLAP_PCT,
  DEFAULT_MAX_OVERLAP_PCT,
  DEFAULT_WINDOW_SIZE,
  SHINGLE_N,
};

/** Stopwords excluded from hook-shape comparison (the hook opening "This is
 *  the story of…" must not make every hook look identical). */
const HOOK_STOPWORDS = new Set([
  "the", "a", "an", "this", "that", "is", "was", "it", "its", "of", "in",
  "on", "at", "to", "for", "and", "but", "with", "here", "there", "what",
  "when", "how", "why", "you", "your", "they", "their", "we", "our", "story",
  "video", "today", "moment", "day",
]);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Word shingles (n-grams) of the normalized text. */
export function shingleSet(text: string, n: number = SHINGLE_N): Set<string> {
  const words = normalize(text).split(" ").filter(Boolean);
  if (words.length < n) {
    return words.length > 0 ? new Set([words.join(" ")]) : new Set();
  }
  const out = new Set<string>();
  for (let i = 0; i <= words.length - n; i++) {
    out.add(words.slice(i, i + n).join(" "));
  }
  return out;
}

/** Containment: % of `a`'s shingles found in `b`. 100 = a is a subset. */
export function overlapPct(a: string, b: string, n: number = SHINGLE_N): number {
  const sa = shingleSet(a, n);
  if (sa.size === 0) return 0;
  const sb = shingleSet(b, n);
  let shared = 0;
  for (const s of sa) if (sb.has(s)) shared++;
  return Math.round((shared / sa.size) * 100);
}

/** Content words of a sentence, minus stopwords — hook-shape signature. */
function hookWords(sentence: string): string[] {
  return normalize(sentence)
    .split(" ")
    .filter((w) => w.length > 2 && !HOOK_STOPWORDS.has(w));
}

export interface PriorScript {
  task_id: string;
  subject: string;
  script: string;
  ts?: number;
}

export interface SimilarityFinding {
  task_id: string;
  subject: string;
  /** Containment of the NEW script's shingles in the prior one. */
  overlapPct: number;
}

export interface ChannelSimilarityResult {
  /** Prior scripts whose body overlaps the new script above the threshold. */
  findings: SimilarityFinding[];
  /** True when the new hook opens the same way as a recent one. */
  hookRepeat: PriorScript | null;
  /** Highest containment found (0 when no prior scripts). */
  maxOverlap: number;
}

export interface SimilarityOptions {
  maxOverlapPct?: number;
  hookOverlapPct?: number;
  /** Max prior scripts compared (newest first — caller slices). */
  windowSize?: number;
}

/**
 * Compare a new script against the channel's recent scripts. The caller is
 * responsible for slicing the window to the newest `windowSize` entries.
 */
export function checkChannelSimilarity(
  script: string,
  prior: PriorScript[],
  opts: SimilarityOptions = {},
): ChannelSimilarityResult {
  const maxOverlap = opts.maxOverlapPct ?? DEFAULT_MAX_OVERLAP_PCT;
  const hookOverlap = opts.hookOverlapPct ?? DEFAULT_HOOK_OVERLAP_PCT;
  const findings: SimilarityFinding[] = [];
  let maxFound = 0;
  let hookRepeat: PriorScript | null = null;

  if (!script.trim() || prior.length === 0) {
    return { findings, hookRepeat, maxOverlap: 0 };
  }

  const newHook = script.split(/(?<=[.!?。！？…])\s/)[0] ?? "";
  const newHookWords = hookWords(newHook);

  for (const p of prior) {
    if (!p.script?.trim()) continue;
    const pct = overlapPct(script, p.script);
    if (pct > maxFound) maxFound = pct;
    if (pct > maxOverlap) {
      findings.push({ task_id: p.task_id, subject: p.subject, overlapPct: pct });
    }
    // Hook repeat: same opening shape (≥ threshold of the new hook's content
    // words present in the prior hook), strongest signal of template writing.
    if (!hookRepeat && newHookWords.length >= 3) {
      const priorHook = p.script.split(/(?<=[.!?。！？…])\s/)[0] ?? "";
      const priorWords = new Set(hookWords(priorHook));
      const shared = newHookWords.filter((w) => priorWords.has(w)).length;
      if ((shared / newHookWords.length) * 100 >= hookOverlap) {
        hookRepeat = p;
      }
    }
  }

  findings.sort((a, b) => b.overlapPct - a.overlapPct);
  return { findings: findings.slice(0, 5), hookRepeat, maxOverlap: maxFound };
}

// ── Visual repetition (footage terms) ───────────────────────────────────────

export interface PriorTerms {
  task_id: string;
  subject: string;
  terms: string[];
}

export interface TermRepeatResult {
  /** % of the submitted terms that already appear in the window's terms. */
  pct: number;
  /** The submitted terms seen in the window (the fix list). */
  repeats: string[];
  /** Tasks the repeats came from (deduped, capped at 5). */
  sources: { task_id: string; subject: string }[];
}

/**
 * Visual half of the template-farm tell: the same footage terms reused across
 * the recent window means the same b-roll look on every video — something the
 * script-shingle check structurally cannot see. Normalized whole-term
 * containment ("city skyline" matches "city skyline timelapse" as a prefix of
 * the same normalized term? no — only full-term equality after normalization;
 * near-misses are the LLM's job, this gate measures literal reuse).
 * Warn-only upstream; never blocks.
 */
export function checkTermRepeat(
  terms: string[],
  prior: PriorTerms[],
): TermRepeatResult {
  const clean = (t: string) => normalize(t).trim();
  const submitted = [...new Set(terms.map(clean).filter(Boolean))];
  if (submitted.length === 0 || prior.length === 0) {
    return { pct: 0, repeats: [], sources: [] };
  }
  const seen = new Map<string, { task_id: string; subject: string }>();
  for (const p of prior) {
    for (const t of p.terms ?? []) {
      const key = clean(t);
      if (key && !seen.has(key)) seen.set(key, { task_id: p.task_id, subject: p.subject });
    }
  }
  const repeats: string[] = [];
  const sources = new Map<string, { task_id: string; subject: string }>();
  for (const t of submitted) {
    const hit = seen.get(t);
    if (hit) {
      repeats.push(t);
      sources.set(hit.task_id, hit);
    }
  }
  return {
    pct: Math.round((repeats.length / submitted.length) * 100),
    repeats,
    sources: [...sources.values()].slice(0, 5),
  };
}
