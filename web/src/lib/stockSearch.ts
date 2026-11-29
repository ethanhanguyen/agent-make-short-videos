// Stock-footage search for the "pick the best clip" flow. Mirrors the
// engine's own provider logic (app/services/material.py) so every candidate
// shown in the picker is guaranteed downloadable and pipeline-usable:
//   - pexels:   search_videos_pexels (material.py:419)
//   - pixabay:  search_videos_pixabay (material.py:531)
//   - coverr:   search_videos_coverr (material.py:678)
//   - aspect + minimum-resolution + minimum-duration filtering (material.py:354-418)
// Pure data + fetch; no Node-only APIs, so it is unit-testable with a mocked
// fetch. Keys never leave the server: routes read them from config.toml.

import {
  FOOTAGE_CANDIDATES_PER_TERM,
  FOOTAGE_SEARCH_CACHE_TTL_MS,
  FOOTAGE_SEARCH_RAW_PAGE,
  FOOTAGE_SEARCH_TIMEOUT_MS,
} from "./constants";

export type StockAspect = "9:16" | "16:9" | "1:1";

export interface StockCandidate {
  provider: string;
  /** Downloadable original file URL (what the engine would download). */
  url: string;
  /** Preview URL for the picker (poster image or low-res rendition). */
  previewUrl: string;
  duration: number;
  width: number;
  height: number;
  creator: string;
  assetId: string;
  sourcePage: string;
}

export interface StockSearchError {
  code: "key_missing" | "rate_limited" | "auth_failed" | "upstream" | "network";
  provider: string;
  message: string;
}

export type PickableProvider = "pexels" | "pixabay" | "coverr";

interface AspectRule {
  /** Minimum rendition size that fills the output canvas (engine parity:
   *  VideoAspect.to_resolution, app/models/schema.py:46-53). */
  minWidth: number;
  minHeight: number;
  /** Orientation the rendition must match; square accepts anything. */
  orientation: "portrait" | "landscape" | "square";
}

function aspectRule(aspect: StockAspect): AspectRule {
  if (aspect === "16:9") return { minWidth: 1920, minHeight: 1080, orientation: "landscape" };
  if (aspect === "1:1") return { minWidth: 1080, minHeight: 1080, orientation: "square" };
  return { minWidth: 1080, minHeight: 1920, orientation: "portrait" };
}

/** Engine parity: _matches_video_aspect (material.py:354) — width/height is
 *  the reliable signal; an explicit is_vertical flag is the Coverr fallback
 *  when the response lacks dimensions. Square output crops either way. */
export function matchesOrientation(
  w: number,
  h: number,
  orientation: AspectRule["orientation"],
  isVertical?: boolean,
): boolean {
  if (orientation === "square") return true;
  if (w > 0 && h > 0) return orientation === "portrait" ? h > w : w > h;
  if (typeof isVertical === "boolean") return isVertical === (orientation === "portrait");
  return false;
}

function creatorInfo(value: unknown): string {
  if (value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string") {
    return (value as { name: string }).name;
  }
  return "";
}

interface PexelsFile { width?: unknown; height?: unknown; link?: unknown }

/** Engine parity: prefer the smallest rendition that fills the canvas
 *  (material.py:447-460) — larger files only cost download time. */
export function parsePexels(body: unknown, rule: AspectRule): StockCandidate[] {
  const out: StockCandidate[] = [];
  const videos = (body as { videos?: unknown } | null)?.videos;
  if (!Array.isArray(videos)) return out;
  for (const v of videos) {
    if (!v || typeof v !== "object") continue;
    const rec = v as {
      id?: unknown; duration?: unknown; video_files?: unknown; image?: unknown;
      url?: unknown; user?: unknown;
    };
    const duration = typeof rec.duration === "number" && Number.isFinite(rec.duration) ? rec.duration : 0;
    if (!Array.isArray(rec.video_files)) continue;
    let best: { url: string; w: number; h: number } | null = null;
    for (const f of rec.video_files as PexelsFile[]) {
      const w = Number(f?.width), h = Number(f?.height);
      const url = typeof f?.link === "string" ? f.link : "";
      if (!url || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
      if (matchesOrientation(w, h, rule.orientation) && w >= rule.minWidth && h >= rule.minHeight) {
        if (!best || w * h < best.w * best.h) best = { url, w, h };
      }
    }
    if (!best) continue;
    out.push({
      provider: "pexels",
      url: best.url,
      // Pexels returns a poster image per video — the cheapest preview.
      previewUrl: typeof rec.image === "string" ? rec.image : best.url,
      duration,
      width: best.w,
      height: best.h,
      creator: creatorInfo(rec.user),
      assetId: rec.id != null ? String(rec.id) : "",
      sourcePage: typeof rec.url === "string" ? rec.url : "",
    });
  }
  return out;
}

interface PixabayRendition { url?: unknown; width?: unknown; height?: unknown }

/** Engine parity: try renditions smallest-first, keep the first that fills
 *  the canvas (material.py:594-604). No poster field on the videos endpoint —
 *  the chosen rendition itself is the preview (metadata-only preload). */
export function parsePixabay(body: unknown, rule: AspectRule): StockCandidate[] {
  const out: StockCandidate[] = [];
  const hits = (body as { hits?: unknown } | null)?.hits;
  if (!Array.isArray(hits)) return out;
  for (const v of hits) {
    if (!v || typeof v !== "object") continue;
    const rec = v as { id?: unknown; duration?: unknown; videos?: unknown; user?: unknown; pageURL?: unknown };
    const duration = typeof rec.duration === "number" && Number.isFinite(rec.duration) ? rec.duration : 0;
    if (!rec.videos || typeof rec.videos !== "object") continue;
    const renditions = Object.entries(rec.videos as Record<string, PixabayRendition>)
      .map(([name, r]) => {
        const w = Number(r?.width), h = Number(r?.height);
        const url = typeof r?.url === "string" ? r.url : "";
        return { name, url, w, h, area: Number.isFinite(w) && Number.isFinite(h) ? w * h : Infinity };
      })
      .filter((r) => r.url && Number.isFinite(r.w) && Number.isFinite(r.h) && r.w > 0 && r.h > 0)
      .sort((a, b) => a.area - b.area);
    // The smallest rendition overall is the cheap preview; the selected one
    // (smallest that fills the canvas) is the download.
    const previewFallback = renditions[0]?.url ?? "";
    for (const r of renditions) {
      if (matchesOrientation(r.w, r.h, rule.orientation) && r.w >= rule.minWidth && r.h >= rule.minHeight) {
        out.push({
          provider: "pixabay",
          url: r.url,
          previewUrl: previewFallback,
          duration,
          width: r.w,
          height: r.h,
          creator: typeof rec.user === "string" ? rec.user : "",
          assetId: rec.id != null ? String(rec.id) : "",
          sourcePage: typeof rec.pageURL === "string" ? rec.pageURL : "",
        });
        break;
      }
    }
  }
  return out;
}

/** Engine parity: duration arrives as number or string (material.py:726-732);
 *  ?urls=true returns signed mp4 links directly; is_vertical is the aspect
 *  fallback when max_width/max_height are missing (material.py:739-744). */
export function parseCoverr(body: unknown, rule: AspectRule): StockCandidate[] {
  const out: StockCandidate[] = [];
  const hits = (body as { hits?: unknown } | null)?.hits;
  if (!Array.isArray(hits)) return out;
  for (const v of hits) {
    if (!v || typeof v !== "object") continue;
    const rec = v as {
      id?: unknown; duration?: unknown; urls?: unknown; max_width?: unknown;
      max_height?: unknown; is_vertical?: unknown; canonical_url?: unknown;
      creator?: unknown; author?: unknown;
    };
    let duration = 0;
    try {
      duration = Number(rec.duration ?? 0);
    } catch {
      continue;
    }
    if (!Number.isFinite(duration)) continue;
    const urls = rec.urls;
    const mp4 = urls && typeof urls === "object" ? (urls as { mp4_download?: unknown }).mp4_download : undefined;
    if (typeof mp4 !== "string" || !mp4) continue;
    const w = Number(rec.max_width), h = Number(rec.max_height);
    const hasSize = Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
    const isVertical = typeof rec.is_vertical === "boolean" ? rec.is_vertical : undefined;
    // Engine parity: Coverr filters orientation only, not minimum resolution
    // (material.py:739-744) — the API's server-side `filter` param handles it.
    if (!matchesOrientation(hasSize ? w : 0, hasSize ? h : 0, rule.orientation, isVertical)) continue;
    out.push({
      provider: "coverr",
      url: mp4,
      previewUrl: mp4,
      duration,
      width: hasSize ? w : 0,
      height: hasSize ? h : 0,
      creator: creatorInfo(rec.creator ?? rec.author),
      assetId: rec.id != null ? String(rec.id) : "",
      sourcePage: typeof rec.canonical_url === "string" ? rec.canonical_url : "",
    });
  }
  return out;
}

interface ProviderAdapter {
  endpoint(term: string, rule: AspectRule): { url: string; headers: Record<string, string>; keyInUrl: boolean };
  parse(body: unknown, rule: AspectRule): StockCandidate[];
}

const ADAPTERS: Record<PickableProvider, ProviderAdapter> = {
  pexels: {
    endpoint(term, rule) {
      const params = new URLSearchParams({ query: term, per_page: String(FOOTAGE_SEARCH_RAW_PAGE) });
      if (rule.orientation !== "square") params.set("orientation", rule.orientation);
      return { url: `https://api.pexels.com/v1/videos/search?${params}`, headers: {}, keyInUrl: false };
    },
    parse: parsePexels,
  },
  pixabay: {
    endpoint(term) {
      const params = new URLSearchParams({
        q: term,
        video_type: "all",
        per_page: String(FOOTAGE_SEARCH_RAW_PAGE),
      });
      return { url: `https://pixabay.com/api/videos/?${params}`, headers: {}, keyInUrl: true };
    },
    parse: parsePixabay,
  },
  coverr: {
    endpoint(term, rule) {
      const params = new URLSearchParams({
        query: term,
        page_size: String(FOOTAGE_SEARCH_RAW_PAGE),
        urls: "true",
        sort: "popular",
      });
      if (rule.orientation === "portrait") params.set("filter", "is_vertical:true");
      else if (rule.orientation === "landscape") params.set("filter", "is_vertical:false");
      return { url: `https://api.coverr.co/videos?${params}`, headers: {}, keyInUrl: false };
    },
    parse: parseCoverr,
  },
};

export function isPickableSource(source: string): source is PickableProvider {
  return source === "pexels" || source === "pixabay" || source === "coverr";
}

// ── TTL cache (per provider + term + aspect + duration) ─────────────────────

interface CacheEntry { at: number; result: TermSearchResult }

const cache = new Map<string, CacheEntry>();

function cacheKey(provider: PickableProvider, aspect: StockAspect, term: string, minDuration: number) {
  return `${provider}|${aspect}|${minDuration}|${term}`;
}

/** Test hook: drop all cached searches. */
export function clearStockSearchCache(): void {
  cache.clear();
}

export interface TermSearchResult {
  term: string;
  candidates: StockCandidate[];
  error?: StockSearchError;
  cached?: boolean;
}

async function fetchTerm(
  provider: PickableProvider,
  term: string,
  aspect: StockAspect,
  minDuration: number,
  apiKey: string,
): Promise<TermSearchResult> {
  const rule = aspectRule(aspect);
  const adapter = ADAPTERS[provider];
  const endpoint = adapter.endpoint(term, rule);
  const headers: Record<string, string> = { ...endpoint.headers };
  // Auth style mirrors the engine: Pexels raw key header (material.py:425),
  // Coverr Bearer (material.py:706), Pixabay query param (material.py:543).
  if (provider === "pexels") headers.Authorization = apiKey;
  else if (provider === "coverr") headers.Authorization = `Bearer ${apiKey}`;
  const url = endpoint.keyInUrl
    ? `${endpoint.url}&key=${encodeURIComponent(apiKey)}`
    : endpoint.url;
  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(FOOTAGE_SEARCH_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    return {
      term,
      candidates: [],
      error: {
        code: "network",
        provider,
        message: err instanceof Error ? err.message : "stock search failed",
      },
    };
  }
  // Status handling mirrors material.py:_stock_search_results — but the
  // picker must distinguish "no matches" from "broken key", so errors are
  // reported per term instead of logged-and-swallowed.
  if (response.status === 401 || response.status === 403) {
    return {
      term, candidates: [],
      error: { code: "auth_failed", provider, message: `HTTP ${response.status} — check the ${provider} API key in Settings` },
    };
  }
  if (response.status === 429) {
    return {
      term, candidates: [],
      error: { code: "rate_limited", provider, message: `HTTP 429 rate limit (${provider})` },
    };
  }
  if (!response.ok) {
    return {
      term, candidates: [],
      error: { code: "upstream", provider, message: `HTTP ${response.status} from ${provider}` },
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { term, candidates: [], error: { code: "upstream", provider, message: `${provider} returned non-JSON` } };
  }
  const candidates = adapter
    .parse(body, rule)
    .filter((c) => c.duration >= minDuration)
    .slice(0, FOOTAGE_CANDIDATES_PER_TERM);
  return { term, candidates };
}

/** Search one stock provider for every term. Results are per-term so one bad
 *  term never blanks the whole picker. */
export async function searchStock(input: {
  provider: PickableProvider;
  terms: string[];
  aspect: StockAspect;
  minDuration: number;
  apiKey: string;
}): Promise<TermSearchResult[]> {
  const { provider, terms, aspect, minDuration, apiKey } = input;
  if (!apiKey) {
    return terms.map((term) => ({
      term,
      candidates: [],
      error: { code: "key_missing" as const, provider, message: `no ${provider} API key configured` },
    }));
  }
  return Promise.all(
    terms.map(async (term) => {
      const key = cacheKey(provider, aspect, term, minDuration);
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < FOOTAGE_SEARCH_CACHE_TTL_MS) {
        return { ...hit.result, cached: true };
      }
      const result = await fetchTerm(provider, term, aspect, minDuration, apiKey);
      // Only successful searches are cached: transient failures (rate limits,
      // network blips) must retry on the next click, not replay the error.
      if (!result.error) cache.set(key, { at: Date.now(), result });
      return result;
    }),
  );
}
