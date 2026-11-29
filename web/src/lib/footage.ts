// Footage feasibility probe: check a keyword against the *selected* stock
// source BEFORE any generation spend. Endpoint shapes mirror the engine's
// own clients (engine/app/services/material.py) so "probe says ok" predicts
// "materials stage finds clips" — including the aspect filter, which the
// engine applies too (Pexels `orientation`, Coverr `is_vertical`).
// Free APIs — no ledger entries, but every failure is logged, never swallowed.

import {
  ASPECT_RESOLUTIONS,
  FOOTAGE_PROBE_COVERR_PAGE_SIZE,
  FOOTAGE_PROBE_PER_PAGE,
  FOOTAGE_PROBE_PIXABAY_SAMPLE,
  FOOTAGE_PROBE_TIMEOUT_MS,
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
function qualifiesOrientation(w: number, h: number, aspect: ProbeAspect): boolean {
  const res = ASPECT_RESOLUTIONS[aspect] ?? ASPECT_RESOLUTIONS["9:16"];
  if (w < res.w || h < res.h) return false;
  if (aspect === "9:16") return h > w;
  if (aspect === "16:9") return w > h;
  return true; // square: engine accepts either orientation (crops later)
}

/** One keyword → clip count from the given source. Timeout-bounded; network
 *  errors throw so the caller can degrade loudly instead of guessing.
 *  "ofox" is AI generation (no searchable library) — the research route
 *  never probes it; a direct call is a programming error and throws. */
export async function probeSource(
  term: string,
  source: ProbeSource,
  apiKey: string,
  aspect: ProbeAspect = "9:16",
  timeoutMs: number = FOOTAGE_PROBE_TIMEOUT_MS,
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
    // square crops either so no filter. total_results is orientation-scoped.
    const orientation = aspect === "9:16" ? "portrait" : aspect === "16:9" ? "landscape" : null;
    url = `${PEXELS_VIDEO_SEARCH_URL}?query=${encodeURIComponent(term)}&per_page=${FOOTAGE_PROBE_PER_PAGE}${orientation ? `&orientation=${orientation}` : ""}`;
    init.headers = { Authorization: apiKey };
  } else if (source === "pixabay") {
    // Engine parity: key as query param (material.py:548); no orientation
    // param exists, so the probe SAMPLES hits and counts the renditions the
    // engine would accept (portrait ≥ target res). Sample, not totalHits —
    // landscape-heavy pools would otherwise badge as usable.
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
    if (source === "pexels") {
      const j = json as PexelsVideoSearchResponse;
      clips = Math.max(j.total_results ?? 0, Array.isArray(j.videos) ? j.videos.length : 0);
    } else if (source === "pixabay") {
      const j = json as PixabayVideosResponse;
      clips = (j.hits ?? []).filter((hit) =>
        Object.values(hit.videos ?? {}).some((d) => {
          const w = Number(d?.width);
          const h = Number(d?.height);
          return Number.isFinite(w) && Number.isFinite(h) && qualifiesOrientation(w, h, aspect);
        }),
      ).length;
    } else {
      const j = json as CoverrVideosResponse;
      clips = Array.isArray(j.hits) ? j.hits.length : 0;
    }
    return { state: clips > 0 ? "ok" : "empty", clips, term };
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
): Promise<{ probes: Map<string, FootageProbeResult>; failures: string[] }> {
  const probes = new Map<string, FootageProbeResult>();
  const failures: string[] = [];
  await Promise.all(
    keywords.map(async (term) => {
      try {
        probes.set(term, await probeSource(term, source, apiKey, aspect));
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
