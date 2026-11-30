import { beforeEach, describe, expect, it, vi } from "vitest";

// Probe-terms route: the footage feasibility check moved EARLIER (right after
// generation, pre-voiceover). Same probe implementation + same source
// resolution rules as the submit preflight, so "probe says ok" keeps
// predicting "materials stage finds clips".

vi.mock("@/lib/footage", () => ({ probeIdeas: vi.fn() }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  readEngineConfig: vi.fn().mockResolvedValue({
    video_source: "pexels",
    pexels_api_keys: "px-key",
    pixabay_api_keys: "pb-key",
    coverr_api_keys: "cv-key",
  }),
  sourceKeyStatusFrom: vi.fn(),
}));

import { POST } from "./route";
import type { NextRequest } from "next/server";
import { probeIdeas } from "@/lib/footage";
import { readEngineConfig, sourceKeyStatusFrom } from "@/lib/config";
import { logActivity } from "@/lib/activity";

const probeMock = vi.mocked(probeIdeas);
const cfgMock = vi.mocked(readEngineConfig);
const statusMock = vi.mocked(sourceKeyStatusFrom);
const log = vi.mocked(logActivity);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/probe-terms", {
    method: "POST",
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  cfgMock.mockResolvedValue({
    video_source: "pexels",
    pexels_api_keys: "px-key",
    pixabay_api_keys: "pb-key",
    coverr_api_keys: "cv-key",
  } as never);
  statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
});

describe("probe-terms route", () => {
  it("rejects an empty terms list with 400", async () => {
    const res = await POST(req({ terms: [] }));
    expect(res.status).toBe(400);
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("probes every term against the resolved keyed source and reports per-term results", async () => {
    probeMock.mockResolvedValue({
      probes: new Map([
        ["city skyline timelapse", { state: "ok", clips: 12, term: "city skyline timelapse" }],
        ["neon signs", { state: "empty", clips: 0, term: "neon signs" }],
      ]),
      failures: [],
    });
    const res = await POST(req({ terms: ["city skyline timelapse", "neon signs"], video_subject: "t" }));
    const json = await res.json();
    expect(json.source).toBe("pexels");
    expect(json.results).toEqual([
      { term: "city skyline timelapse", state: "ok", clips: 12 },
      { term: "neon signs", state: "empty", clips: 0 },
    ]);
    expect(json.empty_terms).toEqual(["neon signs"]);
    expect(probeMock).toHaveBeenCalledWith(
      ["city skyline timelapse", "neon signs"],
      "pexels",
      "px-key",
      "9:16",
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "probe",
        meta: expect.objectContaining({ preflight: "copilot_probe", usable: 1, empty: 1 }),
      }),
    );
  });

  it("an explicit source selection is respected", async () => {
    probeMock.mockResolvedValue({ probes: new Map([["t", { state: "ok", clips: 1, term: "t" }]]), failures: [] });
    await POST(req({ terms: ["t"], source: "coverr" }));
    expect(probeMock.mock.calls[0][1]).toBe("coverr");
    expect(probeMock.mock.calls[0][2]).toBe("cv-key");
  });

  it("an unkeyed explicit source falls back to the first keyed stock source", async () => {
    statusMock.mockImplementation((_cfg: unknown, source: string) => ({
      ok: source === "pixabay",
      gated: true,
      keyPresent: source === "pixabay",
      alternative: null,
    }));
    probeMock.mockResolvedValue({ probes: new Map([["t", { state: "ok", clips: 1, term: "t" }]]), failures: [] });
    const json = await (await POST(req({ terms: ["t"], source: "pexels" }))).json();
    expect(json.source).toBe("pixabay"); // first keyed stock source in STOCK_SOURCES order
    expect(probeMock.mock.calls[0][2]).toBe("pb-key");
  });

  it("no keyed source at all → 400 with the named fix, logged", async () => {
    statusMock.mockReturnValue({ ok: false, gated: true, keyPresent: false, alternative: null });
    const res = await POST(req({ terms: ["t"] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Pixabay");
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ kind: "probe", ok: false }));
  });

  it("probe failures surface as per-term error entries (never silent, never fatal)", async () => {
    probeMock.mockResolvedValue({ probes: new Map(), failures: ["t"] });
    const res = await POST(req({ terms: ["t"] }));
    const json = await res.json();
    expect(json.results[0]).toMatchObject({ term: "t", state: "error" });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "probe", ok: false, error: expect.stringContaining("1/1") }),
    );
  });
});
