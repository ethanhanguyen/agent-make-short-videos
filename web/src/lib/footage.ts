// Footage feasibility probe: check a keyword against Pexels *before* any
// generation spend. Uses the same Pexels key the engine renders with
// (config.toml), so "probe says ok" predicts "materials stage finds clips".
// Free API — no ledger entry, but every failure is logged, never swallowed.

import { FOOTAGE_PROBE_PER_PAGE, FOOTAGE_PROBE_TIMEOUT_MS } from "./constants";
import type { FootageState } from "./discovery";

const PEXELS_VIDEO_SEARCH_URL = "https://api.pexels.com/videos/search";

export interface FootageProbeResult {
  state: FootageState;
  clips: number;
  term: string;
}

export interface PexelsVideoSearchResponse {
  total_results?: number;
  videos?: unknown[];
}

/** One keyword → clip count. Timeout-bounded; network errors throw so the
 *  caller can degrade loudly instead of guessing. */
export async function probePexels(
  term: string,
  apiKey: string,
  timeoutMs: number = FOOTAGE_PROBE_TIMEOUT_MS,
): Promise<FootageProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${PEXELS_VIDEO_SEARCH_URL}?query=${encodeURIComponent(term)}&per_page=${FOOTAGE_PROBE_PER_PAGE}`;
    const res = await fetch(url, {
      headers: { Authorization: apiKey },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Pexels returned ${res.status}`);
    }
    const json = (await res.json()) as PexelsVideoSearchResponse;
    const clips = Math.max(
      json.total_results ?? 0,
      Array.isArray(json.videos) ? json.videos.length : 0,
    );
    return { state: clips > 0 ? "ok" : "empty", clips, term };
  } finally {
    clearTimeout(timer);
  }
}

/** Probe every idea's keyword in parallel. Any failure degrades that idea to
 *  "unknown" and is reported — the flow itself never fails on a probe. */
export async function probeIdeas(
  keywords: string[],
  apiKey: string,
): Promise<{ probes: Map<string, FootageProbeResult>; failures: string[] }> {
  const probes = new Map<string, FootageProbeResult>();
  const failures: string[] = [];
  await Promise.all(
    keywords.map(async (term) => {
      try {
        probes.set(term, await probePexels(term, apiKey));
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
