// Stock search adapter tests. Fixtures mirror the real provider response
// shapes as parsed by the engine (app/services/material.py) so parity
// regressions surface here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  matchesOrientation,
  parseCoverr,
  parsePexels,
  parsePixabay,
  searchStock,
  clearStockSearchCache,
} from "../stockSearch";

const PORTRAIT = { minWidth: 1080, minHeight: 1920, orientation: "portrait" as const };
const LANDSCAPE = { minWidth: 1920, minHeight: 1080, orientation: "landscape" as const };
const SQUARE = { minWidth: 1080, minHeight: 1080, orientation: "square" as const };

describe("matchesOrientation (engine parity: material.py:354)", () => {
  it("classifies by width/height", () => {
    expect(matchesOrientation(1080, 1920, "portrait")).toBe(true);
    expect(matchesOrientation(1920, 1080, "portrait")).toBe(false);
    expect(matchesOrientation(1920, 1080, "landscape")).toBe(true);
    expect(matchesOrientation(1080, 1080, "landscape")).toBe(false);
  });

  it("square accepts any orientation", () => {
    expect(matchesOrientation(1920, 1080, "square")).toBe(true);
    expect(matchesOrientation(1080, 1920, "square")).toBe(true);
  });

  it("falls back to is_vertical when dimensions are missing (Coverr)", () => {
    expect(matchesOrientation(0, 0, "portrait", true)).toBe(true);
    expect(matchesOrientation(0, 0, "portrait", false)).toBe(false);
    expect(matchesOrientation(0, 0, "portrait")).toBe(false); // unknowable → reject
  });
});

describe("parsePexels", () => {
  const body = {
    videos: [
      {
        id: 1,
        duration: 12,
        image: "https://img/p1.jpg",
        url: "https://pexels.com/v/1",
        user: { name: "Ana" },
        video_files: [
          { id: "a", width: 3840, height: 2160, link: "https://cdn/4k.mp4" },
          { id: "b", width: 1080, height: 1920, link: "https://cdn/1080p.mp4" },
          { id: "c", width: 1920, height: 1080, link: "https://cdn/land1080.mp4" },
          { width: 640, height: 360, link: "https://cdn/sd.mp4" },
        ],
      },
      // rejected: no file meeting portrait min-res
      { id: 2, duration: 30, video_files: [{ width: 1920, height: 1080, link: "https://cdn/land.mp4" }] },
      // rejected: malformed
      { id: 3, duration: "x", video_files: "nope" },
    ],
  };

  it("picks the smallest portrait rendition that fills the canvas", () => {
    const out = parsePexels(body, PORTRAIT);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      provider: "pexels",
      url: "https://cdn/1080p.mp4",
      previewUrl: "https://img/p1.jpg",
      duration: 12,
      width: 1080,
      height: 1920,
      creator: "Ana",
      assetId: "1",
    });
  });

  it("for landscape picks the smallest rendition meeting the min-res", () => {
    const out = parsePexels(body, LANDSCAPE);
    expect(out).toHaveLength(2); // both videos have a qualifying landscape file
    expect(out[0].url).toBe("https://cdn/land1080.mp4"); // smallest of video 1
    expect(out[1].url).toBe("https://cdn/land.mp4");
  });

  it("returns [] for garbage bodies", () => {
    expect(parsePexels(null, PORTRAIT)).toEqual([]);
    expect(parsePexels({}, PORTRAIT)).toEqual([]);
    expect(parsePexels({ videos: "nope" }, PORTRAIT)).toEqual([]);
  });
});

describe("parsePixabay", () => {
  const body = {
    hits: [
      {
        id: 9,
        duration: 20,
        user: "Ben",
        pageURL: "https://pixabay.com/v/9",
        videos: {
          large: { url: "https://cdn/large.mp4", width: 3840, height: 2160 },
          medium: { url: "https://cdn/medium.mp4", width: 1920, height: 1080 },
          tiny: { url: "https://cdn/tiny.mp4", width: 1280, height: 720 },
        },
      },
    ],
  };

  it("uses the smallest canvas-filling rendition and previews with the smallest overall", () => {
    const out = parsePixabay(body, LANDSCAPE);
    expect(out).toHaveLength(1);
    expect(out[0].url).toBe("https://cdn/medium.mp4"); // smallest ≥1920×1080
    expect(out[0].previewUrl).toBe("https://cdn/tiny.mp4"); // cheapest preview
  });

  it("rejects a hit whose renditions all miss portrait min-res", () => {
    expect(parsePixabay(body, PORTRAIT)).toEqual([]);
  });
});

describe("parseCoverr", () => {
  it("accepts string or number durations and missing sizes via is_vertical", () => {
    const body = {
      hits: [
        { id: "c1", duration: "10.500000", urls: { mp4_download: "https://cdn/c1.mp4" }, is_vertical: true },
        { id: "c2", duration: 11.6, urls: { mp4_download: "https://cdn/c2.mp4" }, max_width: 1080, max_height: 1920 },
        { id: "c3", duration: 20, urls: { mp4_download: "https://cdn/c3.mp4" }, max_width: 1920, max_height: 1080 },
      ],
    };
    const out = parseCoverr(body, PORTRAIT);
    // c1 (is_vertical, no size) and c2 (explicit portrait size) pass; c3 is landscape.
    expect(out.map((c) => c.assetId)).toEqual(["c1", "c2"]);
    expect(out[0].duration).toBeCloseTo(10.5);
  });

  it("rejects entries without mp4_download", () => {
    expect(parseCoverr({ hits: [{ id: "x", duration: 10, urls: {} }] }, PORTRAIT)).toEqual([]);
  });
});

// ── searchStock: fetch mocking, caps, caching, error mapping ────────────────

const PEXELS_OK = {
  videos: Array.from({ length: 10 }, (_, i) => ({
    id: i,
    duration: 15,
    image: `https://img/${i}.jpg`,
    video_files: [{ width: 1080, height: 1920, link: `https://cdn/${i}.mp4` }],
  })),
};

beforeEach(() => clearStockSearchCache());
afterEach(() => vi.unstubAllGlobals());

describe("searchStock", () => {
  it("reports key_missing without calling the provider", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const out = await searchStock({ provider: "pexels", terms: ["city"], aspect: "9:16", minDuration: 4, apiKey: "" });
    expect(out[0].error?.code).toBe("key_missing");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalizes candidates and caps them per term", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(PEXELS_OK), { status: 200 })));
    const out = await searchStock({ provider: "pexels", terms: ["city", "ocean"], aspect: "9:16", minDuration: 4, apiKey: "k" });
    expect(out).toHaveLength(2);
    expect(out[0].candidates).toHaveLength(4); // FOOTAGE_CANDIDATES_PER_TERM
    expect(out[0].candidates[0].url).toBe("https://cdn/0.mp4");
    // one provider request per term, Authorization header set
    const call = vi.mocked(fetch).mock.calls[0];
    expect(String(call[0])).toContain("api.pexels.com");
    expect((call[1] as RequestInit).headers).toMatchObject({ Authorization: "k" });
  });

  it("caches per term so repeat searches do not re-hit the API", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(PEXELS_OK), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await searchStock({ provider: "pexels", terms: ["cache"], aspect: "9:16", minDuration: 4, apiKey: "k" });
    await searchStock({ provider: "pexels", terms: ["cache"], aspect: "9:16", minDuration: 4, apiKey: "k" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps 429 to rate_limited and 401 to auth_failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    let out = await searchStock({ provider: "pixabay", terms: ["x"], aspect: "9:16", minDuration: 4, apiKey: "k" });
    expect(out[0].error?.code).toBe("rate_limited");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    out = await searchStock({ provider: "pixabay", terms: ["x"], aspect: "9:16", minDuration: 4, apiKey: "k" });
    expect(out[0].error?.code).toBe("auth_failed");
  });

  it("filters candidates below the minimum duration", async () => {
    const short = { videos: [{ id: 1, duration: 2, video_files: [{ width: 1080, height: 1920, link: "https://cdn/s.mp4" }] }] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(short), { status: 200 })));
    const out = await searchStock({ provider: "pexels", terms: ["s"], aspect: "9:16", minDuration: 4, apiKey: "k" });
    expect(out[0].candidates).toHaveLength(0);
  });
});
