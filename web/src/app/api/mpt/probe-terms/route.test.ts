import { beforeEach, describe, expect, it, vi } from "vitest";

// Probe-terms route: the footage feasibility check moved EARLIER (right after
// generation, pre-voiceover). Same probe implementation + same source
// resolution rules as the submit preflight, so "probe says ok" keeps
// predicting "materials stage finds clips".

vi.mock("@/lib/footage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/footage")>()),
  probeIdeas: vi.fn(),
  probeWithBroadening: vi.fn(),
}));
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
import { probeIdeas, probeSource, probeWithBroadening } from "@/lib/footage";
import { readEngineConfig, sourceKeyStatusFrom } from "@/lib/config";
import { logActivity } from "@/lib/activity";

const probeMock = vi.mocked(probeIdeas);
const broadeningMock = vi.mocked(probeWithBroadening);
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
        ["city skyline timelapse", { state: "ok", clips: 12, term: "city skyline timelapse", usableDurations: [12, 9] }],
        ["neon signs", { state: "empty", clips: 0, term: "neon signs" }],
      ]),
      failures: [],
    });
    const res = await POST(req({ terms: ["city skyline timelapse", "neon signs"], video_subject: "t" }));
    const json = await res.json();
    expect(json.source).toBe("pexels");
    expect(json.results).toEqual([
      { term: "city skyline timelapse", state: "ok", clips: 12, usable_durations: [12, 9] },
      { term: "neon signs", state: "empty", clips: 0 },
    ]);
    expect(json.empty_terms).toEqual(["neon signs"]);
    expect(json.error_terms).toEqual([]);
    // The probe floor is the clip duration in use (engine parity): the
    // request's clip_duration, or the app default when unset.
    expect(probeMock).toHaveBeenCalledWith(
      ["city skyline timelapse", "neon signs"],
      "pexels",
      "px-key",
      "9:16",
      4,
    );
    expect(json.clip_duration).toBe(4);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "probe",
        meta: expect.objectContaining({
          preflight: "copilot_probe",
          usable: 1,
          empty: 1,
          probe_clip_duration: 4,
        }),
      }),
    );
  });

  it("a duration-aware request filters the probe with the caller's clip duration", async () => {
    probeMock.mockResolvedValue({ probes: new Map([["t", { state: "ok", clips: 1, term: "t" }]]), failures: [] });
    await POST(req({ terms: ["t"], clip_duration: 6 }));
    expect(probeMock.mock.calls[0][4]).toBe(6);
  });

  it("an empty term is broadened through the ladder and the replacement adopted", async () => {
    probeMock
      // initial pass: "person frustrated laptop typing" empty
      .mockResolvedValueOnce({
        probes: new Map([["person frustrated laptop typing", { state: "empty", clips: 0, term: "person frustrated laptop typing" }]]),
        failures: [],
      })
      // final pass over the rewritten set: the broadened term has supply
      .mockResolvedValueOnce({
        probes: new Map([["laptop typing", { state: "ok", clips: 5, term: "laptop typing", usableDurations: [11] }]]),
        failures: [],
      });
    broadeningMock.mockResolvedValue({
      from: "person frustrated laptop typing",
      to: "laptop typing",
      result: { state: "ok", clips: 5, term: "laptop typing", usableDurations: [11] },
      rejected: [{ term: "frustrated laptop typing", clips: 0 }],
    });
    const json = await (
      await POST(req({ terms: ["person frustrated laptop typing"], video_subject: "t" }))
    ).json();
    expect(json.terms).toEqual(["laptop typing"]);
    expect(json.broadened).toEqual([
      { from: "person frustrated laptop typing", to: "laptop typing", clips: 5, rejected: ["frustrated laptop typing"] },
    ]);
    expect(json.results).toEqual([
      { term: "laptop typing", state: "ok", clips: 5, usable_durations: [11] },
    ]);
    expect(json.empty_terms).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "probe",
        meta: expect.objectContaining({ broadened: expect.stringContaining("->") }),
      }),
    );
  });

  it("a probe FAILURE never triggers broadening (failure ≠ empty evidence)", async () => {
    probeMock.mockResolvedValue({ probes: new Map(), failures: ["t"] });
    const json = await (await POST(req({ terms: ["t"], video_subject: "t" }))).json();
    expect(json.terms).toEqual(["t"]); // untouched
    expect(json.broadened).toBeUndefined();
    expect(json.results[0]).toMatchObject({ state: "error" });
    expect(broadeningMock).not.toHaveBeenCalled();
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
