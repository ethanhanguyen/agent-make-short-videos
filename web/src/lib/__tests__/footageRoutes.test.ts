// Route-level tests for the footage search + pick flow, with the stock APIs
// and the engine fully mocked — the contract under test is the route's own
// validation and orchestration.

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const uploadLocalMaterial = vi.fn(async () => ({ data: { file: "stored-uuid.mp4" } }));

vi.mock("@/lib/mpt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mpt")>();
  return { ...actual, mpt: { ...actual.mpt, uploadLocalMaterial } };
});
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  void actual;
  return {
    ...actual,
    readEngineConfig: async () => ({
      llm_provider: "openai",
      providerValues: {},
      video_source: "pexels",
      sourceKeys: { pexels_api_keys: "test-key", pixabay_api_keys: "", coverr_api_keys: "" },
      subtitle_provider: "edge",
      video_codec: "libx264",
    }),
  };
});
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

function postJson(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  uploadLocalMaterial.mockClear();
  uploadLocalMaterial.mockImplementation(async () => ({ data: { file: "stored-uuid.mp4" } }));
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/mpt/footage-search", () => {
  it("rejects sources outside the pickable set", async () => {
    const { POST } = await import("../../app/api/mpt/footage-search/route");
    const res = await POST(postJson("http://x", { terms: ["a"], source: "wavespeed" }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/pexels, pixabay, coverr/);
  });

  it("rejects empty/invalid term lists", async () => {
    const { POST } = await import("../../app/api/mpt/footage-search/route");
    for (const terms of [undefined, [], ["", "  "], "city"]) {
      const res = await POST(postJson("http://x", { terms, source: "pexels" }));
      expect(res.status).toBe(400);
    }
  });

  it("reports a missing key as 400 with a settings hint", async () => {
    const { POST } = await import("../../app/api/mpt/footage-search/route");
    const res = await POST(postJson("http://x", { terms: ["a"], source: "pixabay" }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/pixabay API key/);
  });

  it("returns per-term results from the provider", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({
        videos: [{ id: 1, duration: 10, image: "https://img/1.jpg", video_files: [{ width: 1080, height: 1920, link: "https://cdn/1.mp4" }] }],
      }),
      { status: 200 },
    )));
    const { POST } = await import("../../app/api/mpt/footage-search/route");
    const res = await POST(postJson("http://x", { terms: ["city dusk"], source: "pexels", aspect: "9:16", min_duration: 4 }));
    const json = (await res.json()) as { results: { term: string; candidates: { url: string }[] }[] };
    expect(res.status).toBe(200);
    expect(json.results[0].term).toBe("city dusk");
    expect(json.results[0].candidates[0].url).toBe("https://cdn/1.mp4");
  });
});

describe("POST /api/mpt/footage-pick", () => {
  it("rejects non-https URLs and oversized pick lists", async () => {
    const { POST } = await import("../../app/api/mpt/footage-pick/route");
    const http = await POST(postJson("http://x", { picks: [{ term: "t", provider: "pexels", url: "http://cdn/x.mp4" }] }));
    expect(http.status).toBe(400);
    const tooMany = await POST(postJson("http://x", {
      picks: Array.from({ length: 60 }, (_, i) => ({ term: `t${i}`, provider: "pexels", url: `https://cdn/${i}.mp4` })),
    }));
    expect(tooMany.status).toBe(400);
  });

  it("downloads each unique URL once and returns story-ordered stored names", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      new Blob(["fake-video-bytes"], { type: "video/mp4" }),
      { status: 200, headers: { "Content-Type": "video/mp4" } },
    )));
    const { POST } = await import("../../app/api/mpt/footage-pick/route");
    const res = await POST(postJson("http://x", {
      picks: [
        { term: "a", provider: "pexels", url: "https://cdn/a.mp4" },
        { term: "b", provider: "pexels", url: "https://cdn/b.mp4" },
        { term: "a-again", provider: "pexels", url: "https://cdn/a.mp4" }, // dedup
      ],
    }));
    const json = (await res.json()) as { files: string[]; failures: unknown[] };
    expect(res.status).toBe(200);
    expect(json.files).toEqual(["stored-uuid.mp4", "stored-uuid.mp4", "stored-uuid.mp4"]); // a, b, a — story order
    expect(json.failures).toEqual([]);
    expect(uploadLocalMaterial).toHaveBeenCalledTimes(2); // unique URLs only
    // The uploaded form must carry a video extension the engine accepts.
    const form = uploadLocalMaterial.mock.calls[0][0] as FormData;
    expect((form.get("file") as File).name).toMatch(/\.mp4$/);
  });

  it("skips and reports failed downloads without blocking the batch", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("bad")) return new Response("nope", { status: 404 });
      return new Response(new Blob(["x"], { type: "video/mp4" }), { status: 200, headers: { "Content-Type": "video/mp4" } });
    }));
    const { POST } = await import("../../app/api/mpt/footage-pick/route");
    const res = await POST(postJson("http://x", {
      picks: [
        { term: "bad", provider: "pexels", url: "https://cdn/bad.mp4" },
        { term: "good", provider: "pexels", url: "https://cdn/good.mp4" },
      ],
    }));
    const json = (await res.json()) as { files: string[]; failures: { term: string }[] };
    expect(res.status).toBe(200);
    expect(json.files).toHaveLength(1); // the good one
    expect(json.failures[0].term).toBe("bad");
  });

  it("rejects disallowed content types before downloading the body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      new Blob(["<html>"], { type: "text/html" }),
      { status: 200, headers: { "Content-Type": "text/html" } },
    )));
    const { POST } = await import("../../app/api/mpt/footage-pick/route");
    const res = await POST(postJson("http://x", { picks: [{ term: "t", provider: "pexels", url: "https://cdn/x" }] }));
    const json = (await res.json()) as { failures: { error: string }[] };
    expect(json.failures[0].error).toMatch(/unsupported content-type/);
    expect(uploadLocalMaterial).not.toHaveBeenCalled();
  });
});
