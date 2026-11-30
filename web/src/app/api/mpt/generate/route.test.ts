import { beforeEach, describe, expect, it, vi } from "vitest";

// Generate-route preflight test: a keyless material source must be rejected
// BEFORE any engine submission (spy proves submitTask never runs).

vi.mock("@/lib/mpt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mpt")>()),
  mpt: { submitTask: vi.fn().mockResolvedValue({ data: { task_id: "t1" } }) },
  // GenerateTaskRequest is a type-only import — nothing to provide.
}));
vi.mock("@/lib/costServer", () => ({
  readPricing: vi.fn().mockResolvedValue({ serper_per_1k_queries: 1 }),
  record: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/cost", () => ({
  estimateTaskCost: vi.fn().mockReturnValue({ total: 0, notes: [] }),
  formatCost: vi.fn().mockReturnValue("$0.00"),
}));
vi.mock("@/lib/narration", () => ({
  estimateNarrationSeconds: vi.fn().mockReturnValue(0),
  resolveVoiceProvider: vi.fn().mockReturnValue("edge"),
}));
vi.mock("@/lib/tasksIndex", () => ({
  recordTask: vi.fn(),
  readTaskIndex: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  resolveLlmEndpoint: vi.fn().mockResolvedValue(null),
  sourceKeyStatusFrom: vi.fn(),
  readWebUiSettings: vi.fn().mockResolvedValue({
    serper_api_key: "",
    persona: "",
    safety: {},
  }),
  readEngineConfig: vi.fn().mockResolvedValue({
    video_source: "pexels",
    pexels_api_keys: "px-key",
    pixabay_api_keys: "pb-key",
    coverr_api_keys: "cv-key",
    ofox_api_key: "of-key",
  }),
}));
vi.mock("@/lib/footage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/footage")>()),
  probeIdeas: vi.fn(),
  probeWithBroadening: vi.fn(),
}));

import { POST } from "./route";
import { mpt } from "@/lib/mpt";
import { readEngineConfig, readWebUiSettings, sourceKeyStatusFrom } from "@/lib/config";
import { readTaskIndex } from "@/lib/tasksIndex";
import { probeIdeas, probeWithBroadening } from "@/lib/footage";
import { estimateNarrationSeconds } from "@/lib/narration";
import { logActivity } from "@/lib/activity";

const statusMock = vi.mocked(sourceKeyStatusFrom);
const probeMock = vi.mocked(probeIdeas);
const broadeningMock = vi.mocked(probeWithBroadening);
const narrationMock = vi.mocked(estimateNarrationSeconds);
const cfgMock = vi.mocked(readEngineConfig);
const webuiMock = vi.mocked(readWebUiSettings);
const indexMock = vi.mocked(readTaskIndex);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/generate", {
    method: "POST",
    body: JSON.stringify(body),
  }) as never;
}

const BASE_BODY = {
  video_subject: "long lasting nail polish",
  video_source: "pexels",
  video_terms: ["nail polish", "manicure"],
  video_aspect: "9:16",
  voice_name: "en-US-AvaMultilingualNeural-Female",
};

beforeEach(() => {
  statusMock.mockReset();
  probeMock.mockReset();
  broadeningMock.mockReset();
  broadeningMock.mockImplementation(async (term: string) => {
    // Default: keep the original term (the tests below override this when
    // broadening matters). Never calls the real probe.
    return {
      from: term,
      to: term,
      result: { state: "empty" as const, clips: 0, term },
      rejected: [],
    };
  });
  cfgMock.mockClear();
  webuiMock.mockReset();
  webuiMock.mockResolvedValue({ serper_api_key: "", persona: "", safety: {} });
  indexMock.mockReset();
  indexMock.mockResolvedValue({});
  vi.mocked(mpt.submitTask).mockClear();
  vi.mocked(logActivity).mockClear();
});

describe("generate route material-source preflight", () => {
  it("rejects a keyless source with 400 BEFORE submitting to the engine", async () => {
    statusMock.mockReturnValue({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
    const res = await POST(req(BASE_BODY));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("Pexels API key is not configured");
    expect(json.error).toContain("Coverr"); // names the configured alternative
    expect(json.error).toContain("./dev.sh"); // engine reads config at startup
    expect(mpt.submitTask).not.toHaveBeenCalled();
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, meta: expect.objectContaining({ preflight: "material_source" }) }),
    );
  });

  it("blocks the keyed-but-empty case (live coverr/nail-polish failure) before the engine", async () => {
    statusMock.mockImplementation((_cfg: unknown, source: string) => ({
      ok: source === "coverr",
      gated: true,
      keyPresent: true,
      alternative: source === "coverr" ? "pixabay" : "coverr",
    }));
    // Every keyed source probes empty — pixabay (the alternative) included.
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "empty", clips: 0, term: "nail polish" }],
        ["manicure", { state: "empty", clips: 0, term: "manicure" }],
      ]),
      failures: [],
    });
    const res = await POST(req({ ...BASE_BODY, video_source: "coverr" }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("0 vertical clips found on Coverr");
    expect(json.error).toContain("nail polish, manicure");
    expect(json.error).toContain("Pixabay, which is configured");
    expect(mpt.submitTask).not.toHaveBeenCalled();
    // Probed floor = the engine's own search floor (min(clip duration, 2)).
    expect(probeMock).toHaveBeenCalledWith(
      ["nail polish", "manicure"], "coverr", "cv-key", "9:16", 2,
    );
    // Auto-failover actually probed the configured alternative before blocking.
    expect(probeMock).toHaveBeenCalledWith(
      ["nail polish", "manicure"], "pixabay", "pb-key", "9:16", 2,
    );
  });

  it("auto-fails-over to a keyed alternative with supply instead of blocking", async () => {
    statusMock.mockImplementation((_cfg: unknown, source: string) => ({
      ok: true,
      gated: true,
      keyPresent: true,
      alternative: source === "coverr" ? "pixabay" : "coverr",
    }));
    // Coverr: everything empty. Pixabay (probed by the failover loop): supply.
    probeMock.mockImplementation(async (_terms: readonly string[], source: string) => ({
      probes: new Map(
        ["nail polish", "manicure"].map((t) => [
          t,
          source === "pixabay"
            ? { state: "ok" as const, clips: 6, term: t, usableDurations: [11, 8] }
            : { state: "empty" as const, clips: 0, term: t },
        ]),
      ),
      failures: [],
    }));
    const res = await POST(req({ ...BASE_BODY, video_source: "coverr" }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_source).toBe("pixabay");
    const json = (await res.json()) as { source_switched: { from: string; to: string } };
    expect(json.source_switched).toMatchObject({ from: "coverr", to: "pixabay" });
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "probe",
        ok: true,
        meta: expect.objectContaining({ failed_over_to: "pixabay" }),
      }),
    );
  });

  it("rejects a keyless ofox source too (AI generation is gated on its key)", async () => {
    statusMock.mockReturnValue({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
    const res = await POST(req({ ...BASE_BODY, video_source: "ofox" }));
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("OFox AI API key is not configured");
    expect(mpt.submitTask).not.toHaveBeenCalled();
  });

  it("skips the terms probe for ofox even with its key configured (generation cannot be empty)", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_source: "ofox" }));
    expect(res.status).toBe(200);
    // The mock config now includes ofox_api_key — under the old
    // sourceKeyField-based guard this probe WOULD have run (and failed).
    expect(probeMock).not.toHaveBeenCalled();
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("submits when at least one probed term has usable clips", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "empty", clips: 0, term: "nail polish" }],
        ["manicure", { state: "ok", clips: 4, term: "manicure" }],
      ]),
      failures: [],
    });
    const res = await POST(req(BASE_BODY));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("never blocks on probe failures (engine will surface the truth)", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({ probes: new Map(), failures: ["nail polish", "manicure"] });
    const res = await POST(req(BASE_BODY));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "probe", ok: false }),
    );
  });

  it("skips the terms probe when no terms were submitted", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_terms: undefined }));
    expect(res.status).toBe(200);
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("rejects a missing subject before any other work", async () => {    const res = await POST(req({ video_source: "pexels" }));
    expect(res.status).toBe(400);
    expect(statusMock).not.toHaveBeenCalled();
  });

  it("rejects unsupported fields (proxy allowlist)", async () => {
    const res = await POST(req({ ...BASE_BODY, bogus_field: 1 }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("bogus_field");
  });

  it("accepts context_hint and composes it into the engine's script prompt", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([["nail polish", { state: "ok", clips: 9, term: "nail polish" }]]),
      failures: [],
    });
    const res = await POST(req({
      ...BASE_BODY,
      video_script_prompt: "keep it punchy",
      context_hint: "hook: h · why now: deals peak",
    }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_script_prompt).toContain("keep it punchy");
    expect(sent.video_script_prompt).toContain("Why-now framing: hook: h · why now: deals peak");
    // The raw field is never forwarded to the engine as its own key.
    expect("context_hint" in sent).toBe(false);
  });

  it("clamps the composed prompt to the engine cap and logs whether context rode along", async () => {
    const { ENGINE_MAX_SCRIPT_PROMPT_CHARS } = await import("@/lib/constants");
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([["nail polish", { state: "ok", clips: 9, term: "nail polish" }]]),
      failures: [],
    });
    const res = await POST(req({
      ...BASE_BODY,
      video_script_prompt: "u".repeat(1900),
      context_hint: "c".repeat(900),
    }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect((sent.video_script_prompt as string).length).toBeLessThanOrEqual(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
    const meta = vi.mocked(logActivity).mock.calls.at(-1)![0].meta as Record<string, unknown>;
    expect(meta.context_hint).toBe(true);
  });

  it("logs context_hint=false when no discovery idea is attached", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([["nail polish", { state: "ok", clips: 9, term: "nail polish" }]]),
      failures: [],
    });
    await POST(req(BASE_BODY));
    const meta = vi.mocked(logActivity).mock.calls.at(-1)![0].meta as Record<string, unknown>;
    expect(meta.context_hint).toBe(false);
  });

  it("maps engine submission failures to 502 with the logged error", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([["nail polish", { state: "ok", clips: 9, term: "nail polish" }]]),
      failures: [],
    });
    vi.mocked(mpt.submitTask).mockRejectedValueOnce(new Error("engine unreachable"));
    const res = await POST(req(BASE_BODY));
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("engine unreachable");
  });

  it("hints 'add a key' when no alternative source is configured either", async () => {
    statusMock.mockReturnValue({ ok: false, gated: true, keyPresent: false, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_source: "pixabay" }));
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("Pixabay API key is not configured");
    expect(json.error).not.toContain("switch the material source");
    expect(mpt.submitTask).not.toHaveBeenCalled();
  });

  it("rejects a keyless ofox source (AI generation is gated on its key)", async () => {
    statusMock.mockReturnValue({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
    const res = await POST(req({ ...BASE_BODY, video_source: "ofox" }));
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("OFox AI API key is not configured");
    expect(mpt.submitTask).not.toHaveBeenCalled();
  });

  it("submits normally when the selected source has a key", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([["nail polish", { state: "ok", clips: 9, term: "nail polish" }]]),
      failures: [],
    });
    const res = await POST(req(BASE_BODY));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("does not gate non-stock sources", async () => {
    statusMock.mockReturnValue({ ok: true, gated: false, keyPresent: false, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_source: "wavespeed" }));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("auto-resolves a missing source to the highest-preference keyed stock source", async () => {
    // Mock cfg keys pixabay+coverr+pexels → preference order picks pixabay.
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([["nail polish", { state: "ok", clips: 9, term: "nail polish" }]]),
      failures: [],
    });
    const res = await POST(req({ ...BASE_BODY, video_source: undefined }));
    expect(res.status).toBe(200);
    expect(statusMock).toHaveBeenCalledWith(expect.anything(), "pixabay");
    expect(mpt.submitTask).toHaveBeenCalledWith(
      expect.objectContaining({ video_source: "pixabay" }),
    );
    // The resolution decision is logged, never silent.
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        meta: expect.objectContaining({ preflight: "source_resolve", resolved: "pixabay" }),
      }),
    );
  });

  it("auto-resolves with no keys at all → fast 400 naming the free-key fix", async () => {
    cfgMock.mockResolvedValueOnce({
      video_source: "",
      pexels_api_keys: "",
      pixabay_api_keys: "",
      coverr_api_keys: "",
      ofox_api_key: "",
    } as never);
    statusMock.mockReturnValue({ ok: false, gated: true, keyPresent: false, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_source: undefined }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("No stock-footage API key is configured");
    expect(json.error).toContain("Pixabay or Coverr");
    expect(mpt.submitTask).not.toHaveBeenCalled();
  });

  it("preflight runs for a resolved auto source when terms are empty on it", async () => {
    cfgMock.mockResolvedValueOnce({
      video_source: "",
      pexels_api_keys: "",
      pixabay_api_keys: "pb-key",
      coverr_api_keys: "",
      ofox_api_key: "",
    } as never);
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: "pexels" });
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "empty", clips: 0, term: "nail polish" }],
        ["manicure", { state: "empty", clips: 0, term: "manicure" }],
      ]),
      failures: [],
    });
    const res = await POST(req({ ...BASE_BODY, video_source: undefined }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("0 vertical clips found on Pixabay");
    expect(probeMock).toHaveBeenCalledWith(
      ["nail polish", "manicure"], "pixabay", "pb-key", "9:16", 2,
    );
  });
});

describe("generate route safety hard gate", () => {
  const okStatus = { ok: true, gated: true, keyPresent: true, alternative: null };

  beforeEach(() => {
    statusMock.mockReturnValue(okStatus as never);
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "ok", clips: 4, term: "nail polish" }],
        ["manicure", { state: "ok", clips: 4, term: "manicure" }],
      ]),
      failures: [],
    });
  });

  it("BLOCKS a policy-violating script with 400 before the engine sees it", async () => {
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "And this two dollar spice cures diabetes in seven days.",
    }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; policy: { rule: string }[] };
    expect(json.error).toContain("monetization-safety check");
    expect(json.error).toContain("Reframe as history or belief");
    expect(json.policy[0].rule).toBe("medical-cure-claim");
    expect(mpt.submitTask).not.toHaveBeenCalled();
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        meta: expect.objectContaining({ preflight: "safety", policy: "medical-cure-claim" }),
      }),
    );
  });

  it("submits a clean script and records the safety count + bgm provenance", async () => {
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "The old mill by the river had stood for two hundred years.\n\nOne morning in 1912, everything changed.\n\n[pause: 0.6s]",
      bgm_type: "elevenlabs",
    }));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(
      (await import("@/lib/tasksIndex")).recordTask,
    ).mock.calls[0][0] as Record<string, unknown>;
    expect(entry.bgm).toBe("elevenlabs");
    expect(entry.safety_style).toBeUndefined(); // clean script → no style hits recorded
  });

  it("records style hits (advisory) without blocking", async () => {
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "We delve into the story of the old mill in 1912.\n\nIt changed everything that year.\n\n[pause: 0.6s]",
    }));
    expect(res.status).toBe(200);
    const entry = vi.mocked(
      (await import("@/lib/tasksIndex")).recordTask,
    ).mock.calls[0][0] as Record<string, unknown>;
    expect(entry.safety_style).toBe(1);
  });
});

describe("generate route channel-corpus preflight", () => {
  const okStatus = { ok: true, gated: true, keyPresent: true, alternative: null };
  const SCRIPT_A =
    "The old mill by the river had stood empty for thirty years. Then one morning the lights came back on and every window glowed.";
  const SCRIPT_COPY =
    "The old mill by the river had stood empty for thirty years. Then one morning the lights came back on and every window glowed. A new closing beat was bolted on.";

  beforeEach(() => {
    statusMock.mockReturnValue(okStatus as never);
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "ok", clips: 4, term: "nail polish" }],
        ["manicure", { state: "ok", clips: 4, term: "manicure" }],
      ]),
      failures: [],
    });
  });

  const submitWith = (script: string, extra: Record<string, unknown> = {}) =>
    POST(req({
      ...BASE_BODY,
      video_script: script,
      video_terms: undefined, // skip the terms probe; preflight is under test
      ...extra,
    }));

  it("warms by default: near-duplicate vs a recent script lands in safety_preflight", async () => {
    indexMock.mockResolvedValue({
      t1: { task_id: "t1", subject: "The mill video", script: SCRIPT_A, ts: 2 },
    });
    const res = await submitWith(SCRIPT_COPY);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.safety_preflight.similarity.findings).toHaveLength(1);
    expect(json.safety_preflight.similarity.findings[0].task_id).toBe("t1");
    expect(json.safety_preflight.similarity.mode).toBe("warn");
    // provenance recorded on the task entry
    const entry = vi.mocked((await import("@/lib/tasksIndex")).recordTask).mock.calls[0][0];
    expect((entry as { similarity_max?: number }).similarity_max).toBeGreaterThan(35);
  });

  it("blocks when the mode setting is 'block' — engine never sees the task", async () => {
    webuiMock.mockResolvedValue({
      serper_api_key: "",
      persona: "",
      safety: { similarity: { enabled: true, mode: "block", maxOverlapPct: 35, windowSize: 20 } },
    });
    indexMock.mockResolvedValue({
      t1: { task_id: "t1", subject: "The mill video", script: SCRIPT_A, ts: 2 },
    });
    const res = await submitWith(SCRIPT_COPY);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("channel-similarity check");
    expect(json.error).toContain("Settings");
    expect(mpt.submitTask).not.toHaveBeenCalled();
  });

  it("passes the check when the script is genuinely new", async () => {
    indexMock.mockResolvedValue({
      t1: { task_id: "t1", subject: "The mill video", script: SCRIPT_A, ts: 2 },
    });
    const res = await submitWith(
      "Deep under the desert, a drilling crew hit a pocket of air that should not exist. What they found changed the maps forever.",
    );
    const json = await res.json();
    expect(json.safety_preflight.similarity.findings).toHaveLength(0);
    expect(json.safety_preflight.similarity.hookRepeat).toBeNull();
  });

  it("is skippable via Settings (enabled: false) — disabled is reported, not hidden", async () => {
    webuiMock.mockResolvedValue({
      serper_api_key: "",
      persona: "",
      safety: { similarity: { enabled: false, mode: "warn", maxOverlapPct: 35, windowSize: 20 } },
    });
    indexMock.mockResolvedValue({
      t1: { task_id: "t1", subject: "The mill video", script: SCRIPT_A, ts: 2 },
    });
    const res = await submitWith(SCRIPT_COPY);
    const json = await res.json();
    expect(json.safety_preflight.similarity.disabled).toBe(true);
    expect(json.safety_preflight.similarity.findings).toHaveLength(0);
  });

  it("excludes the re-edited task from the window (source_task_id)", async () => {
    indexMock.mockResolvedValue({
      old: { task_id: "old", subject: "Same script", script: SCRIPT_A, ts: 3 },
      other: { task_id: "other", subject: "Different", script: SCRIPT_A, ts: 2 },
    });
    const res = await submitWith(SCRIPT_COPY, { source_task_id: "old" });
    const json = await res.json();
    // only "other" remains in the window; the finding (if any) names it
    for (const f of json.safety_preflight.similarity.findings) {
      expect(f.task_id).toBe("other");
    }
  });

  it("surfaces persona-adherence findings as warnings", async () => {
    webuiMock.mockResolvedValue({
      serper_api_key: "",
      persona: {
        voice: "Deadpan.",
        takes: [
          "Hype culture is a scam sold to desperate beginners",
          "Cheap tools beat expensive gear every time",
          "Nobody reads manuals and everybody should",
        ],
        signature: "Anyway, that's the uncomfortable question.",
      },
      safety: {},
    });
    const res = await submitWith(SCRIPT_A);
    const json = await res.json();
    expect(json.safety_preflight.persona.map((f: { rule: string }) => f.rule)).toEqual(
      expect.arrayContaining(["persona-take-missing", "persona-signature-missing"]),
    );
  });

  it("always returns the upload checklist with the resolved source", async () => {
    const res = await submitWith(SCRIPT_A);
    const json = await res.json();
    expect(json.safety_preflight.checklist).toEqual(
      expect.arrayContaining([expect.stringContaining("pexels")]),
    );
    expect(json.safety_preflight.checklist).toEqual(
      expect.arrayContaining([expect.stringContaining("Altered or synthetic content")]),
    );
  });
});

// ── Probe coverage + channel visual-repetition preflight ────────────────────

describe("generate route terms-probe coverage + visual repeat", () => {
  it("probes EVERY submitted term (the old 3-term cap left terms 4..N silently unprobed)", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map(
        ["t1", "t2", "t3", "t4", "t5"].map((t) => [t, { state: "ok", clips: 2, term: t }]),
      ),
      failures: [],
    });
    const res = await POST(req({ ...BASE_BODY, video_terms: ["t1", "t2", "t3", "t4", "t5"] }));
    expect(res.status).toBe(200);
    expect(probeMock).toHaveBeenCalledWith(
      ["t1", "t2", "t3", "t4", "t5"],
      "pexels",
      "px-key",
      "9:16",
      2, // engine search floor (min(4s default clip duration, 2s config floor))
    );
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("warns (never blocks) when the submitted terms repeat the channel's recent terms", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "ok", clips: 3, term: "nail polish" }],
        ["manicure", { state: "ok", clips: 3, term: "manicure" }],
      ]),
      failures: [],
    });
    indexMock.mockResolvedValue({
      t_prior: {
        task_id: "t_prior",
        subject: "Prior video",
        terms: ["nail polish", "manicure"],
        ts: Date.now() - 1000,
      },
    });
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "A calm story about the sea.\n\nIt ended well for everyone.",
    }));
    expect(res.status).toBe(200); // warn-only: submission proceeds
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
    const json = await res.json();
    const vr = json.safety_preflight.visualRepeat;
    expect(vr.pct).toBe(100);
    expect(vr.warned).toBe(true);
    expect(vr.threshold).toBe(60); // DEFAULT_VISUAL_REPEAT_PCT
    expect(vr.repeats).toEqual(["nail polish", "manicure"]);
    expect(vr.sources[0].task_id).toBe("t_prior");
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        meta: expect.objectContaining({ visual_repeat_pct: 100, visual_repeat_warned: true }),
      }),
    );
  });

  it("fresh terms measure clean: a 0% verdict is present, no warning", async () => {
    statusMock.mockReturnValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({
      probes: new Map([
        ["nail polish", { state: "ok", clips: 3, term: "nail polish" }],
        ["manicure", { state: "ok", clips: 3, term: "manicure" }],
      ]),
      failures: [],
    });
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "A calm story about the sea.\n\nIt ended well for everyone.",
    }));
    const json = await res.json();
    expect(json.safety_preflight.visualRepeat).toMatchObject({
      pct: 0,
      warned: false,
      threshold: 60,
    });
  });
});

// ── Adaptive clip duration + term broadening (submit preflight) ─────────────

describe("generate route adaptive clip duration + term broadening", () => {
  const okStatus = { ok: true, gated: true, keyPresent: true, alternative: null };

  beforeEach(() => {
    statusMock.mockReturnValue(okStatus as never);
    narrationMock.mockReturnValue(0);
    probeMock.mockResolvedValue({
      probes: new Map(
        ["nail polish", "manicure"].map((t) => [
          t,
          { state: "ok" as const, clips: 10, term: t, usableDurations: [12, 9, 7] },
        ]),
      ),
      failures: [],
    });
  });

  it("auto: derives the clip duration from narration length + probed supply", async () => {
    // 60s narration → pacing ideal 4s; supply at 4s = 3×4s×2 terms = 24s… wait:
    // supply = Σ min(dur, c) = 6 sources × 4 = 24s < 61 needed → walks down
    // to the 2.5s floor and flags supply-short. Both halves are asserted:
    // the walk DID happen and the UI is told why.
    narrationMock.mockReturnValue(60);
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "A calm story about the sea.\n\nIt ended well for everyone.",
      clip_duration_auto: true,
    }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_clip_duration).toBe(2.5);
    expect("clip_duration_auto" in sent).toBe(false); // app-only, never forwarded
    const json = (await res.json()) as {
      clip_duration: number;
      clip_duration_derivation: { narration_seconds: number; supply_seconds: number; supply_short: boolean };
    };
    expect(json.clip_duration).toBe(2.5);
    expect(json.clip_duration_derivation).toEqual({
      narration_seconds: 60,
      supply_seconds: 15,
      supply_short: true,
    });
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "generate",
        meta: expect.objectContaining({
          clip_duration_auto: true,
          clip_narration_s: 60,
          clip_supply_short: true,
        }),
      }),
    );
  });

  it("auto: keeps the pacing ideal when supply comfortably covers the narration", async () => {
    narrationMock.mockReturnValue(30); // needs 31s; pacing ideal = clamp(2, 2.5, 6) = 2.5s
    // 14 usable sources of 12s → supply at 2.5s = 35 ≥ 31 → the ideal holds,
    // no walk needed, no supply warning.
    probeMock.mockResolvedValue({
      probes: new Map(
        ["nail polish", "manicure"].map((t) => [
          t,
          { state: "ok" as const, clips: 7, term: t, usableDurations: [12, 12, 12, 12, 12, 12, 12] },
        ]),
      ),
      failures: [],
    });
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "A calm story about the sea.\n\nIt ended well for everyone.",
      clip_duration_auto: true,
    }));
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_clip_duration).toBe(2.5);
    const json = (await res.json()) as { clip_duration_derivation: { supply_short: boolean; supply_seconds: number } };
    expect(json.clip_duration_derivation.supply_short).toBe(false);
    expect(json.clip_duration_derivation.supply_seconds).toBe(35);
  });

  it("auto with no probe data falls back to the submitted default (never a guess)", async () => {
    narrationMock.mockReturnValue(60);
    probeMock.mockResolvedValue({ probes: new Map(), failures: ["nail polish", "manicure"] });
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "A calm story about the sea.\n\nIt ended well for everyone.",
      clip_duration_auto: true,
    }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_clip_duration).toBe(5); // the clamped request value
    const json = (await res.json()) as { clip_duration_derivation?: unknown };
    expect(json.clip_duration_derivation).toBeUndefined();
  });

  it("manual clip duration is never overridden", async () => {
    narrationMock.mockReturnValue(60);
    const res = await POST(req({
      ...BASE_BODY,
      video_script: "A calm story about the sea.\n\nIt ended well for everyone.",
      video_clip_duration: 7,
      clip_duration_auto: false,
    }));
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_clip_duration).toBe(7);
    // Probe floor matches the engine's min(7, 2) = 2.
    expect(probeMock.mock.calls[0][4]).toBe(2);
  });

  it("empty terms are rewritten through the ladder and the rewritten set is submitted", async () => {
    probeMock.mockResolvedValue({
      probes: new Map([
        ["person frustrated laptop typing", { state: "empty", clips: 0, term: "person frustrated laptop typing" }],
        ["manicure", { state: "ok", clips: 3, term: "manicure", usableDurations: [10] }],
      ]),
      failures: [],
    });
    broadeningMock.mockResolvedValue({
      from: "person frustrated laptop typing",
      to: "laptop typing",
      result: { state: "ok", clips: 4, term: "laptop typing", usableDurations: [8] },
      rejected: [{ term: "frustrated laptop typing", clips: 0 }],
    });
    const res = await POST(req({
      ...BASE_BODY,
      video_terms: ["person frustrated laptop typing", "manicure"],
    }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.submitTask).mock.calls[0][0];
    expect(sent.video_terms).toEqual(["laptop typing", "manicure"]);
    const json = (await res.json()) as {
      terms_broadened: { from: string; to: string }[];
    };
    expect(json.terms_broadened).toEqual([
      { from: "person frustrated laptop typing", to: "laptop typing", clips: 4, rejected: ["frustrated laptop typing"] },
    ]);
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "probe",
        meta: expect.objectContaining({ broadened: expect.stringContaining("laptop typing") }),
      }),
    );
  });
});
