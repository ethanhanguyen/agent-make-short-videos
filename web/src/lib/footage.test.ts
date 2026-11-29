import { afterEach, describe, expect, it, vi } from "vitest";
import { probeIdeas, probeSource } from "./footage";

const KEY = "test-key";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("probeSource", () => {
  it("pexels: sends the key as bearer, applies the portrait orientation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ total_results: 42, videos: [1, 2] }), { status: 200 }),
      ),
    );
    const r = await probeSource("city timelapse", "pexels", KEY, "9:16");
    expect(r).toEqual({ state: "ok", clips: 42, term: "city timelapse" });
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("query=city%20timelapse");
    expect(url).toContain("orientation=portrait"); // engine parity (material.py:434)
    expect((init.headers as Record<string, string>).Authorization).toBe(KEY);
  });

  it("pexels: square aspect sends no orientation filter (engine crops either)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ total_results: 1 }), { status: 200 })),
    );
    await probeSource("x", "pexels", KEY, "1:1");
    const [url] = vi.mocked(fetch).mock.calls[0] as [string];
    expect(url).not.toContain("orientation");
  });

  it("pixabay: key as query param, counts only engine-usable portrait renditions", async () => {
    // Real-world shape (live evidence): landscape-heavy pools must not badge
    // as usable — the engine needs a rendition ≥ 1080x1920 with h > w.
    const hits = [
      { videos: { large: { width: 1920, height: 1080 } } }, // landscape → no
      { videos: { large: { width: 1080, height: 1920 } } }, // portrait ≥ res → yes
      { videos: { large: { width: 720, height: 1280 } } }, // portrait but < 1080x1920 → no
      { videos: { medium: { width: 640, height: 360 } } }, // no qualifying rendition
      {},
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ totalHits: 93, hits }), { status: 200 }),
      ),
    );
    const r = await probeSource("nails", "pixabay", KEY, "9:16");
    expect(r.state).toBe("ok");
    expect(r.clips).toBe(1); // only the 1080x1920 portrait qualifies
    const [url] = vi.mocked(fetch).mock.calls[0] as [string];
    expect(url).toContain("pixabay.com/api/videos");
    expect(url).toContain(`key=${KEY}`);
    expect(url).toContain("per_page=12"); // sample size, provider floor respected
  });

  it("pixabay: all-landscape sample → empty despite large totalHits", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            totalHits: 93,
            hits: [{ videos: { large: { width: 1920, height: 1080 } } }],
          }),
          { status: 200 },
        ),
      ),
    );
    expect((await probeSource("nails", "pixabay", KEY, "9:16")).state).toBe("empty");
  });

  it("coverr: bearer auth, vertical filter for portrait, counts hits (no total)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ hits: [1, 2, 3] }), { status: 200 }),
      ),
    );
    const r = await probeSource("nails", "coverr", KEY, "9:16");
    expect(r.state).toBe("ok");
    expect(r.clips).toBe(3);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("api.coverr.co/videos");
    expect(url).toContain("filter=is_vertical:true");
    expect(url).toContain("urls=true");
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
                ? [{ videos: { large: { width: 1920, height: 1080 } } }] // landscape → 0 usable
                : [{ videos: { large: { width: 1080, height: 1920 } } }], // portrait usable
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

  it("reports failures instead of failing the batch", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const { probes, failures } = await probeIdeas(["a", "b"], "pexels", KEY);
    expect(probes.size).toBe(0);
    expect(failures).toEqual(["a", "b"]);
  });
});
