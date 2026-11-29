import { beforeEach, describe, expect, it, vi } from "vitest";

// Route orchestration test: mock the collaborators, verify the data flow
// niche → discover → score → probe → covered → response shape.

vi.mock("@/lib/serper", () => ({ discover: vi.fn() }));
vi.mock("@/lib/footage", () => ({ probeIdeas: vi.fn() }));
vi.mock("@/lib/tasksIndex", () => ({ readTaskIndex: vi.fn() }));
vi.mock("@/lib/config", () => ({
  readEngineConfig: vi.fn().mockResolvedValue({
    video_source: "pexels",
    pexels_api_keys: "px-key",
    pixabay_api_keys: "",
    coverr_api_keys: "cv-key",
    ofox_api_key: "sk-of-x",
  }),
  sourceKeyStatus: vi.fn().mockResolvedValue({
    ok: true, gated: true, keyPresent: true, alternative: null,
  }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { POST } from "./route";
import { discover } from "@/lib/serper";
import { probeIdeas } from "@/lib/footage";
import { readTaskIndex } from "@/lib/tasksIndex";
import { readEngineConfig, sourceKeyStatus } from "@/lib/config";
import { logActivity } from "@/lib/activity";
import type { ScoredIdea } from "@/lib/discovery";

const discoverMock = vi.mocked(discover);
const probeMock = vi.mocked(probeIdeas);
const indexMock = vi.mocked(readTaskIndex);
const cfgMock = vi.mocked(readEngineConfig);
const statusMock = vi.mocked(sourceKeyStatus);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/research", {
    method: "POST",
    body: JSON.stringify(body),
  }) as never;
}

beforeEach(() => {
  discoverMock.mockReset();
  probeMock.mockReset();
  indexMock.mockReset().mockResolvedValue({});
  cfgMock.mockClear();
  statusMock.mockClear().mockResolvedValue({
    ok: true, gated: true, keyPresent: true, alternative: null,
  });
  vi.mocked(logActivity).mockClear();
});

describe("POST /api/mpt/research", () => {
  it("rejects an empty niche with 400", async () => {
    const res = await POST(req({ niche: "  " }));
    expect(res.status).toBe(400);
    expect(discoverMock).not.toHaveBeenCalled();
  });

  it("returns ranked ideas with footage + covered state, and logs the run", async () => {
    discoverMock.mockResolvedValue({
      ideas: [
        {
          subject: "DeepSeek V4: 90% of quality for less?",
          keyword: "deepseek v4 pricing",
          angle: "Cost breakdown",
          heat: "price cut",
          sources: ["DeepSeek V4 price cut"],
        },
      ],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: ["deepseek v4 pricing"] },
    });
    probeMock.mockResolvedValue({
      probes: new Map([["deepseek v4 pricing", { state: "ok", clips: 12, term: "deepseek v4 pricing" }]]),
      failures: [],
    });
    indexMock.mockResolvedValue({ "t1": { task_id: "t1", subject: "deepseek v4 pricing", ts: 1 } });

    const res = await POST(req({ niche: "ai tools" }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[] };
    expect(json.ideas).toHaveLength(1);
    expect(json.ideas[0]).toMatchObject({
      rank: 1,
      footage: "ok",
      footageClips: 12,
      covered: true, // task index subject matched
    });
    expect(json.ideas[0].evidence.queries).toContain("deepseek v4 pricing");
    expect(json.degraded).toEqual([]);
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "discover", ok: true }),
    );
  });

  it("marks ideas nokey (not unknown) and degrades when the source key is missing", async () => {
    statusMock.mockResolvedValue({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "some keyword", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    const res = await POST(req({ niche: "n" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[]; source: string };
    expect(json.ideas[0].footage).toBe("nokey");
    expect(json.degraded).toContain("source_key");
    expect(json.source).toBe("pexels"); // engine-config default used
    expect(probeMock).not.toHaveBeenCalled();
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "probe", ok: false, error: expect.stringContaining("no API key") }),
    );
  });

  it("switches to a keyed stock alternative instead of degrading every idea", async () => {
    // pexels selected but unkeyed; coverr is keyed — the probe must follow
    // the usable source, not the dead selection.
    statusMock.mockImplementation(async (s: unknown) =>
      s === "pexels"
        ? { ok: false, gated: true, keyPresent: false, alternative: "coverr" }
        : { ok: true, gated: true, keyPresent: true, alternative: null },
    );
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    probeMock.mockResolvedValue({
      probes: new Map([["k w", { state: "ok", clips: 7, term: "k w" }]]),
      failures: [],
    });
    const res = await POST(req({ niche: "n" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[]; source: string };
    expect(json.source).toBe("coverr");
    expect(json.ideas[0].footage).toBe("ok");
    expect(json.degraded).toEqual([]);
    expect(probeMock).toHaveBeenCalledWith(["k w"], "coverr", "cv-key", "9:16");
  });

  it("marks ideas AI-generated for the ofox source without probing", async () => {
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    const res = await POST(req({ niche: "n", source: "ofox" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; source: string; degraded: string[] };
    expect(json.source).toBe("ofox");
    expect(json.ideas[0].footage).toBe("gen");
    expect(probeMock).not.toHaveBeenCalled(); // every keyword generates — no probe
    expect(json.degraded).toEqual([]);
  });

  it("marks ofox ideas nokey when the ofox key is missing", async () => {
    statusMock.mockResolvedValue({ ok: false, gated: true, keyPresent: false, alternative: null });
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    const res = await POST(req({ niche: "n", source: "ofox" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[] };
    expect(json.ideas[0].footage).toBe("nokey");
    expect(json.degraded).toContain("source_key");
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("probes the caller's selected source with its own key", async () => {
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    probeMock.mockResolvedValue({
      probes: new Map([["k w", { state: "ok", clips: 3, term: "k w" }]]),
      failures: [],
    });
    const res = await POST(req({ niche: "n", source: "coverr", aspect: "16:9" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; source: string };
    expect(json.source).toBe("coverr");
    expect(json.ideas[0].footage).toBe("ok");
    expect(probeMock).toHaveBeenCalledWith(["k w"], "coverr", "cv-key", "16:9");
  });

  it("probes the configured alternative when the selected source is empty", async () => {
    // Live-evidenced scenario: coverr keyed but 0 vertical hits for the niche.
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: "coverr" });
    discoverMock.mockResolvedValue({
      ideas: [
        { subject: "S1", keyword: "nail polish", angle: "a", heat: "h" },
        { subject: "S2", keyword: "other topic", angle: "a", heat: "h" },
      ],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    probeMock
      .mockResolvedValueOnce({
        // selected source (coverr, default in config mock? no — pexels) empty
        probes: new Map([
          ["nail polish", { state: "empty", clips: 0, term: "nail polish" }],
          ["other topic", { state: "empty", clips: 0, term: "other topic" }],
        ]),
        failures: [],
      })
      .mockResolvedValueOnce({
        // alternative source (coverr) has clips for one of them
        probes: new Map([["nail polish", { state: "ok", clips: 5, term: "nail polish" }]]),
        failures: [],
      });
    const res = await POST(req({ niche: "n", source: "pexels" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[] };
    expect(probeMock).toHaveBeenCalledTimes(2);
    expect(probeMock.mock.calls[1][1]).toBe("coverr");
    const withAlt = json.ideas.find((i) => i.idea.keyword === "nail polish");
    expect(withAlt?.footage).toBe("empty");
    expect(withAlt?.footageAlt).toEqual({ source: "coverr", clips: 5 });
    expect(json.ideas.find((i) => i.idea.keyword === "other topic")?.footageAlt).toBeNull();
  });

  it("skips the alternative probe when no alternative source is configured", async () => {
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    probeMock.mockResolvedValue({
      probes: new Map([["k w", { state: "empty", clips: 0, term: "k w" }]]),
      failures: [],
    });
    await POST(req({ niche: "n", source: "pexels" }));
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the engine-config source for an unknown source value", async () => {
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    probeMock.mockResolvedValue({ probes: new Map(), failures: [] });
    await POST(req({ niche: "n", source: "bogus" }));
    expect(probeMock).toHaveBeenCalledWith(["k w"], "pexels", "px-key", "9:16");
  });

  it("degrades to unknown footage when the probe lane fails, and reports it", async () => {
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "some keyword", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    probeMock.mockResolvedValue({
      probes: new Map(),
      failures: ["some keyword"],
    });
    const res = await POST(req({ niche: "n" }));
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[] };
    expect(json.ideas[0].footage).toBe("unknown");
    expect(json.degraded).toContain("footage");
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "probe", ok: false }),
    );
  });

  it("maps serper_not_configured to 400 and other errors to 502", async () => {
    discoverMock.mockRejectedValue(
      Object.assign(new Error("Serper API key not configured"), { code: "serper_not_configured" }),
    );
    expect((await POST(req({ niche: "n" }))).status).toBe(400);

    discoverMock.mockRejectedValue(new Error("LLM exploded"));
    const res = await POST(req({ niche: "n" }));
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("LLM exploded");
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, error: "LLM exploded" }),
    );
  });
});
