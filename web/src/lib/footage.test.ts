import { afterEach, describe, expect, it, vi } from "vitest";
import { probeIdeas, probePexels } from "./footage";

const KEY = "test-key";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("probePexels", () => {
  it("returns ok with the reported clip count", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ total_results: 42, videos: [1, 2] }), { status: 200 }),
      ),
    );
    const r = await probePexels("city timelapse", KEY);
    expect(r).toEqual({ state: "ok", clips: 42, term: "city timelapse" });
    // Auth header must carry the key; query must be URL-encoded.
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("query=city%20timelapse");
    expect((init.headers as Record<string, string>).Authorization).toBe(KEY);
  });

  it("returns empty when Pexels finds nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ total_results: 0, videos: [] }), { status: 200 }),
      ),
    );
    expect((await probePexels("gpt 6 sol", KEY)).state).toBe("empty");
  });

  it("throws on HTTP errors (caller degrades loudly)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 429 })),
    );
    await expect(probePexels("x", KEY)).rejects.toThrow("Pexels returned 429");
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
    const p = probePexels("slow", KEY, 50);
    const assertion = expect(p).rejects.toThrow(); // attach before abort fires
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
  });
});

describe("probeIdeas", () => {
  it("probes all keywords in parallel and maps results by keyword", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              total_results: url.includes("bad%20term") ? 0 : 7,
              videos: [],
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    const { probes, failures } = await probeIdeas(["good term", "bad term"], KEY);
    expect(probes.get("good term")).toMatchObject({ state: "ok", clips: 7 });
    expect(probes.get("bad term")).toMatchObject({ state: "empty", clips: 0 });
    expect(failures).toEqual([]);
  });

  it("reports failures instead of failing the batch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("network down")),
    );
    const { probes, failures } = await probeIdeas(["a", "b"], KEY);
    expect(probes.size).toBe(0);
    expect(failures).toEqual(["a", "b"]);
  });
});
