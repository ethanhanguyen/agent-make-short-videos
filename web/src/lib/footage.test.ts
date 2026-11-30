import { afterEach, describe, expect, it, vi } from "vitest";
import {
  broadenTerm,
  deriveClipDuration,
  probeIdeas,
  probeSource,
  probeWithBroadening,
} from "./footage";

const KEY = "test-key";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("probeSource", () => {
  it("pexels: bearer key, portrait orientation, duration + rendition filters (engine parity)", async () => {
    // Engine search (material.py): duration ≥ minimum, then a rendition with
    // matching orientation AND ≥ target resolution. total_results is NOT
    // duration-scoped, so the probe must count filtered hits, never the raw
    // total (the old probe counted 42 while the engine found 0).
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            total_results: 42,
            videos: [
              {
                duration: 10,
                video_files: [{ width: 1080, height: 1920 }],
              },
              { duration: 2, video_files: [{ width: 1080, height: 1920 }] }, // too short
              { duration: 10, video_files: [{ width: 640, height: 360 }] }, // too small
              { duration: 10 }, // no qualifying rendition
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const r = await probeSource("city timelapse", "pexels", KEY, "9:16", undefined, 4);
    expect(r.state).toBe("ok");
    expect(r.clips).toBe(1); // only the 10s hit with a 1080x1920 portrait file
    expect(r.usableDurations).toEqual([10]);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("query=city%20timelapse");
    expect(url).toContain("orientation=portrait"); // engine parity (material.py:434)
    expect(url).toContain("per_page=20"); // engine's own page size
    expect((init.headers as Record<string, string>).Authorization).toBe(KEY);
  });

  it("pexels: square aspect sends no orientation filter (engine crops either)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ videos: [] }), { status: 200 })),
    );
    await probeSource("x", "pexels", KEY, "1:1");
    const [url] = vi.mocked(fetch).mock.calls[0] as [string];
    expect(url).not.toContain("orientation");
  });

  it("pixabay: key as query param, counts only engine-usable sources (orientation + res + duration)", async () => {
    // Real-world shape (live evidence): landscape-heavy pools must not badge
    // as usable; and a portrait clip shorter than the clip duration in use
    // NEVER reaches the engine's candidate list (material.py duration
    // prefilter) — the probe that ignores it produced the live "probe said
    // 1/3 ok, engine found 0" failure.
    const hits = [
      { duration: 12, videos: { large: { width: 1920, height: 1080 } } }, // landscape → no
      { duration: 12, videos: { large: { width: 1080, height: 1920 } } }, // ok
      { duration: 3, videos: { large: { width: 1080, height: 1920 } } }, // portrait but < 4s → no
      { duration: 12, videos: { medium: { width: 640, height: 360 } } }, // rendition too small
      { duration: 12 }, // no rendition
      {}, // no duration
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ totalHits: 93, hits }), { status: 200 }),
      ),
    );
    const r = await probeSource("nails", "pixabay", KEY, "9:16", undefined, 4);
    expect(r.state).toBe("ok");
    expect(r.clips).toBe(1); // only the 12s 1080x1920 portrait qualifies
    expect(r.usableDurations).toEqual([12]);
    const [url] = vi.mocked(fetch).mock.calls[0] as [string];
    expect(url).toContain("pixabay.com/api/videos");
    expect(url).toContain(`key=${KEY}`);
    expect(url).toContain("per_page=50"); // engine's own page size (parity)
  });

  it("pixabay: all-landscape sample → empty despite large totalHits", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            totalHits: 93,
            hits: [{ duration: 12, videos: { large: { width: 1920, height: 1080 } } }],
          }),
          { status: 200 },
        ),
      ),
    );
    expect((await probeSource("nails", "pixabay", KEY, "9:16")).state).toBe("empty");
  });

  it("coverr: bearer auth, vertical filter for portrait, duration + orientation filters", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            hits: [
              { duration: 11, is_vertical: true }, // ok (no sizes → is_vertical fallback)
              { duration: 2, is_vertical: true }, // too short
              { duration: 11, max_width: 1920, max_height: 1080 }, // landscape → no
              { duration: "7.5", max_width: 1080, max_height: 1920 }, // string duration ok
              { duration: 11 }, // orientation unconfirmable → engine skips
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const r = await probeSource("nails", "coverr", KEY, "9:16", undefined, 4);
    expect(r.state).toBe("ok");
    expect(r.clips).toBe(2);
    expect(r.usableDurations).toEqual([11, 7.5]);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("api.coverr.co/videos");
    expect(url).toContain("filter=is_vertical:true");
    expect(url).toContain("urls=true");
    expect(url).toContain("page_size=20"); // engine parity (search_videos_coverr)
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
  });

  it("coverr: landscape filter inverted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ hits: [] }), { status: 200 })),
    );
    const r = await probeSource("nails", "coverr", KEY, "16:9");
    expect(r.state).toBe("empty");
    const [url] = vi.mocked(fetch).mock.calls[0] as [string];
    expect(url).toContain("filter=is_vertical:false");
  });

  it("throws on HTTP errors (caller degrades loudly)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 429 })),
    );
    await expect(probeSource("x", "pexels", KEY)).rejects.toThrow("pexels returned 429");
  });

  it("aborts on timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_res, rej) => {
            init?.signal?.addEventListener("abort", () =>
              rej(new DOMException("Aborted", "AbortError")),
            );
          }),
      ),
    );
    const p = probeSource("slow", "pexels", KEY, "9:16", 50);
    const assertion = expect(p).rejects.toThrow(); // attach before abort fires
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
  });
});

describe("probeIdeas", () => {
  it("probes all keywords in parallel against one source, maps by keyword", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              totalHits: 7,
              hits: url.includes("bad%20term")
                ? [{ duration: 12, videos: { large: { width: 1920, height: 1080 } } }] // landscape → 0 usable
                : [{ duration: 12, videos: { large: { width: 1080, height: 1920 } } }], // usable
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    const { probes, failures } = await probeIdeas(["good term", "bad term"], "pixabay", KEY);
    expect(probes.get("good term")).toMatchObject({ state: "ok", clips: 1 });
    expect(probes.get("bad term")).toMatchObject({ state: "empty", clips: 0 });
    expect(failures).toEqual([]);
  });

  it("passes the minimum duration through to every source call", async () => {
    const hit = { duration: 3, videos: { large: { width: 1080, height: 1920 } } };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ hits: [hit] }), { status: 200 })),
      ),
    );
    // 3s clip: usable at the 2s floor, discarded at a 4s cut length.
    const atFloor = await probeIdeas(["t"], "pixabay", KEY, "9:16", 2);
    expect(atFloor.probes.get("t")).toMatchObject({ state: "ok", clips: 1 });
    const atCut = await probeIdeas(["t"], "pixabay", KEY, "9:16", 4);
    expect(atCut.probes.get("t")).toMatchObject({ state: "empty", clips: 0 });
  });

  it("reports failures instead of failing the batch", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const { probes, failures } = await probeIdeas(["a", "b"], "pexels", KEY);
    expect(probes.size).toBe(0);
    expect(failures).toEqual(["a", "b"]);
  });
});

describe("broadenTerm", () => {
  it("drops the leading modifier, then keeps the last two content words", () => {
    expect(broadenTerm("person frustrated laptop typing")).toEqual([
      "frustrated laptop typing",
      "laptop typing",
    ]);
  });

  it("cannot broaden a 1–2 word term", () => {
    expect(broadenTerm("typing prompt")).toEqual([]);
    expect(broadenTerm("typing")).toEqual([]);
    expect(broadenTerm("  ")).toEqual([]);
  });

  it("does not duplicate the same candidate twice", () => {
    const out = broadenTerm("one two");
    expect(out).toEqual([]);
    // 3-word term where "drop first" == "last two"
    expect(broadenTerm("person typing laptop")).toEqual(["typing laptop"]);
  });
});

describe("probeWithBroadening", () => {
  const ok = (term: string, clips = 3): Awaited<ReturnType<typeof probeSource>> => ({
    state: "ok",
    clips,
    term,
    usableDurations: [12, 12],
  });
  const empty = (term: string): Awaited<ReturnType<typeof probeSource>> => ({
    state: "empty",
    clips: 0,
    term,
  });

  it("keeps the original term when it already has supply", async () => {
    const probe = vi.fn().mockResolvedValue(ok("city timelapse"));
    const out = await probeWithBroadening("city timelapse", probe);
    expect(out).toMatchObject({ from: "city timelapse", to: "city timelapse", rejected: [] });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("ships the first ladder candidate with supply and records rejections", async () => {
    // Ladder: step 1 "frustrated laptop typing" (empty → rejected),
    // step 2 "laptop typing" (ok → shipped). The original itself is empty.
    const probe = vi.fn().mockImplementation(async (t: string) =>
      t === "laptop typing" ? ok(t) : empty(t),
    );
    const out = await probeWithBroadening("person frustrated laptop typing", probe);
    expect(out?.to).toBe("laptop typing");
    expect(out?.from).toBe("person frustrated laptop typing");
    expect(out?.rejected).toEqual([{ term: "frustrated laptop typing", clips: 0 }]);
    expect(out?.result.clips).toBe(3);
  });

  it("keeps the original when every ladder candidate is also empty", async () => {
    const probe = vi.fn().mockImplementation(async (t: string) => empty(t));
    const out = await probeWithBroadening("person frustrated laptop typing", probe);
    expect(out?.to).toBe("person frustrated laptop typing");
    expect(out?.rejected.map((r) => r.term)).toEqual([
      "frustrated laptop typing",
      "laptop typing",
    ]);
  });

  it("never broadens on a probe FAILURE — failure is not evidence of emptiness", async () => {
    const probe = vi.fn().mockResolvedValue({
      state: "unknown" as const,
      clips: 0,
      term: "city timelapse",
    });
    const out = await probeWithBroadening("city timelapse", probe);
    expect(out?.to).toBe("city timelapse");
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("never broadens on a probe FAILURE — failure is not evidence of emptiness", async () => {
    const probe = vi.fn().mockResolvedValue({
      state: "unknown" as const,
      clips: 0,
      term: "city timelapse",
    });
    const out = await probeWithBroadening("city timelapse", probe);
    expect(out?.to).toBe("city timelapse");
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("returns null for an empty term", async () => {
    expect(await probeWithBroadening("   ", vi.fn())).toBeNull();
  });
});

describe("deriveClipDuration", () => {
  it("uses the pacing ideal when supply comfortably covers the narration", () => {
    // 60s narration → ideal 4s; 30 sources of 12s each = way over the need.
    const d = deriveClipDuration(60, Array(30).fill(12));
    expect(d.value).toBe(4);
    expect(d.supplyShort).toBe(false);
    expect(d.supplySeconds).toBe(120); // Σ min(12, 4) over 30 sources = 30×4
  });

  it("walks down to the floor when the catalog is thin (supply-driven)", () => {
    // 60s narration, but only 6 usable sources of 3s → supply at 4s = 18s,
    // at 3s = 18s… all below 61s even at the floor — floor wins, flagged short.
    const d = deriveClipDuration(60, Array(6).fill(3));
    expect(d.value).toBe(2.5);
    expect(d.supplyShort).toBe(true);
  });

  it("picks the largest supply-covered value between floor and ideal", () => {
    // 60s narration (needs 61s): sources = 20 × 2.8s. At c=4 → Σ 56 < 61;
    // at 3.5 → 56; at 3.0 → 56; at 2.5 → 56. Never covered → floor, short.
    // Instead: sources = 20 × 3.2s → c=4: 64 ≥ 61 → ideal stays.
    const d = deriveClipDuration(60, Array(20).fill(3.2));
    expect(d.value).toBe(4);
    expect(d.supplyShort).toBe(false);
  });

  it("respects the pacing ceiling for long narrations", () => {
    // 150s narration → ideal 10s → clamped to 6.
    const d = deriveClipDuration(150, Array(40).fill(30));
    expect(d.value).toBe(6);
  });

  it("rounds to one decimal so the submitted value is human-readable", () => {
    const d = deriveClipDuration(59, Array(30).fill(30));
    expect(Number.isInteger(d.value * 10)).toBe(true);
  });
});
