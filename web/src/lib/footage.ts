// Footage feasibility probe: check a keyword against the *selected* stock
// source BEFORE any generation spend. Endpoint shapes mirror the engine's
// own clients (engine/app/services/material.py) so "probe says ok" predicts
// "materials stage finds clips" — including the aspect filter, which the
// engine applies too (Pexels `orientation`, Coverr `is_vertical`).
// Free APIs — no ledger entries, but every failure is logged, never swallowed.

import {
  ASPECT_RESOLUTIONS,
  CLIP_DURATION_MAX_S,
  CLIP_DURATION_MIN_S,
  CLIP_DURATION_STEP_S,
  COVERAGE_MARGIN_S,
  FOOTAGE_PROBE_COVERR_PAGE_SIZE,
  FOOTAGE_PROBE_PEXELS_PAGE_SIZE,
  FOOTAGE_PROBE_PIXABAY_SAMPLE,
  FOOTAGE_PROBE_TIMEOUT_MS,
  TARGET_CUT_COUNT,
  VIDEO_MIN_SOURCE_DURATION_S,
} from "./constants";
import type { FootageState } from "./discovery";

export type ProbeSource = "pexels" | "pixabay" | "coverr" | "ofox";
export type ProbeAspect = "9:16" | "16:9" | "1:1";

const PEXELS_VIDEO_SEARCH_URL = "https://api.pexels.com/videos/search";
const PIXABAY_VIDEOS_URL = "https://pixabay.com/api/videos/";
const COVERR_VIDEOS_URL = "https://api.coverr.co/videos";

export interface FootageProbeResult {
  state: FootageState;
  clips: number;
  term: string;
  /**
   * Per-qualifying-source duration list (seconds). One entry per source video
   * the engine could actually use (orientation + resolution [+ duration]
   * filters), carrying the source's own duration. This is what makes the
   * probe *predictive*: the engine keeps a source's segments only while they
   * cover the narration, so callers need the durations, not just a count.
   * Empty for count-only sources (Pexels total_results / Coverr hits).
   */
  usableDurations?: number[];
}

export interface PexelsVideoSearchResponse {
  total_results?: number;
  videos?: unknown[];
}

export interface PixabayRendition {
  width?: number;
  height?: number;
}

export interface PixabayHit {
  duration?: unknown;
  videos?: Record<string, PixabayRendition>;
}

export interface PixabayVideosResponse {
  totalHits?: number;
  hits?: PixabayHit[];
}

export interface CoverrVideosResponse {
  hits?: unknown[];
}

/** Engine parity (material.py:641, schema.py:46): a rendition the engine
 *  would accept — matching orientation AND at least the target resolution.
 *  Landscape-heavy pools must not badge as usable for a portrait task. */
function qualifiesRendition(w: number, h: number, aspect: ProbeAspect): boolean {
  const res = ASPECT_RESOLUTIONS[aspect] ?? ASPECT_RESOLUTIONS["9:16"];
  if (w < res.w || h < res.h) return false;
  if (aspect === "9:16") return h > w;
  if (aspect === "16:9") return w > h;
  return true; // square: engine accepts either orientation (crops later)
}

/** Engine parity (material.py _matches_video_aspect): Coverr's engine search
 *  checks orientation only (max_width/max_height, falling back to is_vertical)
 *  — no resolution floor — so the probe must not add one the engine lacks. */
function coverrOrientation(
  w: unknown,
  h: unknown,
  isVertical: unknown,
  aspect: ProbeAspect,
): boolean {
  const nw = Number(w);
  const nh = Number(h);
  if (Number.isFinite(nw) && Number.isFinite(nh) && nw > 0 && nh > 0) {
    if (aspect === "9:16") return nh > nw;
    if (aspect === "16:9") return nw > nh;
    return nw === nh;
  }
  if (typeof isVertical === "boolean" && aspect !== "1:1") {
    return isVertical === (aspect === "9:16");
  }
  return false; // engine skips sources whose orientation it cannot confirm
}

/** Engine parity (material.py:455-461, 607-615, 733): a source video whose
 *  own duration is shorter than the clip duration in use never reaches the
 *  engine's candidate list — the probe must discard it too, or "probe says
 *  ok" stops predicting "materials stage finds clips". */
function qualifiesDuration(duration: unknown, minDurationSec: number): boolean {
  const d = Number(duration);
  return (
    typeof duration !== "boolean" &&
    Number.isFinite(d) &&
    d >= minDurationSec
  );
}

/** One keyword → clip data from the given source. Timeout-bounded; network
 *  errors throw so the caller can degrade loudly instead of guessing.
 *  "ofox" is AI generation (no searchable library) — the research route
 *  never probes it; a direct call is a programming error and throws.
 *
 *  `minDurationSec` is engine parity: the engine's stock search discards
 *  sources shorter than the clip duration in use (material.py passes
 *  max_clip_duration as minimum_duration), so every caller must pass the
 *  duration that will actually be used — otherwise "probe says ok" stops
 *  predicting "materials stage finds clips" (the live pixabay failure). */
export async function probeSource(
  term: string,
  source: ProbeSource,
  apiKey: string,
  aspect: ProbeAspect = "9:16",
  timeoutMs: number = FOOTAGE_PROBE_TIMEOUT_MS,
  minDurationSec: number = VIDEO_MIN_SOURCE_DURATION_S,
): Promise<FootageProbeResult> {
  if (source === "ofox") {
    throw new Error("ofox generates footage on demand — probing is not applicable");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let url: string;
  const init: RequestInit = { signal: controller.signal, headers: {} };
  if (source === "pexels") {
    // Engine parity (material.py:434): orientation filter server-side;
    // square crops either so no filter. The engine fetches per_page hits and
    // duration-filters them itself, so total_results (not duration-scoped)
    // would overcount — the probe filters the same page the engine sees.
    const orientation = aspect === "9:16" ? "portrait" : aspect === "16:9" ? "landscape" : null;
    url = `${PEXELS_VIDEO_SEARCH_URL}?query=${encodeURIComponent(term)}&per_page=${FOOTAGE_PROBE_PEXELS_PAGE_SIZE}${orientation ? `&orientation=${orientation}` : ""}`;
    init.headers = { Authorization: apiKey };
  } else if (source === "pixabay") {
    // Engine parity: key as query param (material.py:548); no orientation
    // param exists, so the probe SAMPLES hits and counts the sources the
    // engine would accept (portrait rendition ≥ target res, duration ≥ the
    // clip duration in use). Sample, not totalHits — landscape-heavy pools
    // would otherwise badge as usable.
    url = `${PIXABAY_VIDEOS_URL}?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(term)}&per_page=${FOOTAGE_PROBE_PIXABAY_SAMPLE}`;
  } else {
    const filter = aspect === "9:16" ? "&filter=is_vertical:true" : aspect === "16:9" ? "&filter=is_vertical:false" : "";
    url = `${COVERR_VIDEOS_URL}?query=${encodeURIComponent(term)}&page_size=${FOOTAGE_PROBE_COVERR_PAGE_SIZE}&urls=true&sort=popular${filter}`;
    init.headers = { Authorization: `Bearer ${apiKey}` };
  }
  try {
    const res = await fetch(url, init);
    if (!res.ok) {
      throw new Error(`${source} returned ${res.status}`);
    }
    const json = (await res.json()) as
      | PexelsVideoSearchResponse
      | PixabayVideosResponse
      | CoverrVideosResponse;
    let clips = 0;
    const usableDurations: number[] = [];
    if (source === "pexels") {
      const j = json as PexelsVideoSearchResponse;
      for (const v of Array.isArray(j.videos) ? j.videos : []) {
        const hit = v as { duration?: unknown; video_files?: unknown };
        if (!qualifiesDuration(hit?.duration, minDurationSec)) continue;
        const files = Array.isArray(hit?.video_files) ? hit!.video_files : [];
        const ok = files.some((f) => {
          const rend = f as { width?: unknown; height?: unknown };
          return qualifiesRendition(Number(rend?.width), Number(rend?.height), aspect);
        });
        if (ok) {
          clips += 1;
          usableDurations.push(Number(hit!.duration));
        }
      }
    } else if (source === "pixabay") {
      const j = json as PixabayVideosResponse;
      for (const hit of j.hits ?? []) {
        if (!qualifiesDuration(hit?.duration, minDurationSec)) continue;
        const ok = Object.values(hit.videos ?? {}).some((d) =>
          qualifiesRendition(Number(d?.width), Number(d?.height), aspect),
        );
        if (ok) {
          clips += 1;
          usableDurations.push(Number(hit.duration));
        }
      }
    } else {
      const j = json as CoverrVideosResponse;
      for (const hit of Array.isArray(j.hits) ? j.hits : []) {
        const v = hit as {
          duration?: unknown;
          max_width?: unknown;
          max_height?: unknown;
          is_vertical?: unknown;
        };
        if (!qualifiesDuration(v?.duration, minDurationSec)) continue;
        if (!coverrOrientation(v?.max_width, v?.max_height, v?.is_vertical, aspect)) continue;
        clips += 1;
        usableDurations.push(Number(v!.duration));
      }
    }
    return {
      state: clips > 0 ? "ok" : "empty",
      clips,
      term,
      ...(usableDurations.length > 0 ? { usableDurations } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Probe every idea's keyword in parallel against one source. Any failure
 *  degrades that idea to "unknown" and is reported — the flow itself never
 *  fails on a probe. */
export async function probeIdeas(
  keywords: string[],
  source: ProbeSource,
  apiKey: string,
  aspect: ProbeAspect = "9:16",
  minDurationSec: number = VIDEO_MIN_SOURCE_DURATION_S,
): Promise<{ probes: Map<string, FootageProbeResult>; failures: string[] }> {
  const probes = new Map<string, FootageProbeResult>();
  const failures: string[] = [];
  await Promise.all(
    keywords.map(async (term) => {
      try {
        probes.set(term, await probeSource(term, source, apiKey, aspect, FOOTAGE_PROBE_TIMEOUT_MS, minDurationSec));
      } catch (err) {
        failures.push(term);
        // Logged by the caller (route) with the error detail — here we only
        // mark the degradation so no idea silently shows a wrong badge.
        void err;
      }
    }),
  );
  return { probes, failures };
}

// ── Demand shaping: deterministic term broadening ───────────────────────────

/** Broadening attempts per empty term. Two rounds are enough to move a
 *  4-word long-tail phrase into the catalog's populated region without
 *  drifting so far the beat's visual meaning is lost (each attempt is a free
 *  API call; unbounded ladders would just hide bad terms). */
export const FOOTAGE_PROBE_BROADEN_ATTEMPTS = 2;

/**
 * The broadening ladder for one term — candidate replacements, broadest last
 * resort. Deterministic (no LLM): long-tail phrases like "person frustrated
 * laptop typing" return near-zero results on stock catalogs because every
 * word narrows the query; dropping modifiers walks the phrase back toward
 * the catalog's populated head.
 *
 * Step 1: drop the leading role/filler word ("person", "hands", "closeup"…)
 * when ≥3 words remain after it — the leading word is the most generic
 * modifier in the fused terms' grammar ("person <state> <object> <action>").
 * Step 2: keep only the last two content words (the concrete object+action).
 * Single/two-word terms cannot be broadened further — empty array.
 */
export function broadenTerm(term: string): string[] {
  const words = term.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 2) return [];
  const out: string[] = [];
  const withoutFirst = words.slice(1).join(" ");
  if (withoutFirst.trim()) out.push(withoutFirst);
  const lastTwo = words.slice(-2).join(" ");
  if (lastTwo !== withoutFirst) out.push(lastTwo);
  return out.slice(0, FOOTAGE_PROBE_BROADEN_ATTEMPTS);
}

/** Result of broadening one term against a probe: the replacement actually
 *  used (original when the original already has supply), plus the trail the
 *  UI and the activity log render — every probe outcome stays visible. */
export interface BroadenOutcome {
  from: string;
  to: string;
  /** Probe result for the shipped term. */
  result: FootageProbeResult;
  /** Rejected ladder candidates with their (empty) outcomes. */
  rejected: { term: string; clips: number }[];
}

/**
 * Probe a term; when it is empty, walk the ladder and ship the first
 * candidate with supply. Pure async orchestration over probeSource — the
 * caller supplies the probe fn so tests can drive it without network.
 * Returns null only when the term itself is empty/whitespace.
 */
export async function probeWithBroadening(
  term: string,
  probe: (t: string) => Promise<FootageProbeResult>,
): Promise<BroadenOutcome | null> {
  const original = term.trim();
  if (!original) return null;
  const first = await probe(original);
  if (first.state !== "empty") {
    // Anything not provably empty keeps the original term — including probe
    // failures, which are NOT evidence of emptiness; rewriting on a network
    // hiccup would corrupt good terms silently. The caller surfaces the
    // failure instead.
    return { from: original, to: original, result: first, rejected: [] };
  }
  const rejected: { term: string; clips: number }[] = [];
  for (const candidate of broadenTerm(original)) {
    const r = await probe(candidate);
    if (r.state === "ok") {
      return { from: original, to: candidate, result: r, rejected };
    }
    rejected.push({ term: candidate, clips: r.clips });
  }
  return { from: original, to: original, result: first, rejected };
}

// ── Adaptive clip duration (first principles) ───────────────────────────────

export interface ClipDurationDerivation {
  /** The clip duration to submit to the engine (seconds). */
  value: number;
  narrationSeconds: number;
  /** Footage seconds the probe found at the chosen duration (Σ min(dur, c)). */
  supplySeconds: number;
  /** True when even the pacing floor's supply could not cover the narration —
   *  the value is still submitted (failover/broadening handle supply), but
   *  the UI says so instead of implying comfort. */
  supplyShort: boolean;
}

/**
 * Derive the clip duration from the script + measured supply. First
 * principles: the narration audio length D is the master timeline; the clip
 * duration c is the max length of ONE cut, so it sets both the cut rhythm
 * (D / c cuts) and the engine's stock-search supply (sources shorter than c
 * are discarded). Start from the pacing ideal and walk DOWN until the probed
 * supply covers D + margin — smaller cuts admit more sources, so the walk
 * always finds the largest pacing-compatible value the catalog supports.
 *
 * `usableDurations` is the concatenation of every term's FootageProbeResult
 * usableDurations (the sources the engine could actually use at the probe's
 * own duration floor).
 */
export function deriveClipDuration(
  narrationSeconds: number,
  usableDurations: number[],
): ClipDurationDerivation {
  const ideal = Math.min(
    Math.max(narrationSeconds / TARGET_CUT_COUNT, CLIP_DURATION_MIN_S),
    CLIP_DURATION_MAX_S,
  );
  const supplyAt = (c: number) =>
    usableDurations.reduce((sum, d) => sum + Math.min(d, c), 0);
  const needed = narrationSeconds + COVERAGE_MARGIN_S;
  let value = ideal;
  let supply = supplyAt(value);
  while (supply < needed && value > CLIP_DURATION_MIN_S) {
    value = Math.max(CLIP_DURATION_MIN_S, value - CLIP_DURATION_STEP_S);
    supply = supplyAt(value);
  }
  return {
    value: Math.round(value * 10) / 10,
    narrationSeconds,
    supplySeconds: Math.round(supply * 10) / 10,
    supplyShort: supply < needed,
  };
}
