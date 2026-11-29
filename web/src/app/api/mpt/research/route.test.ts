import { beforeEach, describe, expect, it, vi } from "vitest";

// Route orchestration test: mock the collaborators, verify the data flow
// niche → discover → score → probe → covered → response shape.

vi.mock("@/lib/serper", () => ({ discover: vi.fn() }));
vi.mock("@/lib/footage", () => ({ probeIdeas: vi.fn() }));
vi.mock("@/lib/tasksIndex", () => ({ readTaskIndex: vi.fn() }));
vi.mock("@/lib/config", () => ({
  readEngineConfig: vi.fn().mockResolvedValue({ pexels_api_keys: "px-key" }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { POST } from "./route";
import { discover } from "@/lib/serper";
import { probeIdeas } from "@/lib/footage";
import { readTaskIndex } from "@/lib/tasksIndex";
import { logActivity } from "@/lib/activity";
import type { ScoredIdea } from "@/lib/discovery";

const discoverMock = vi.mocked(discover);
const probeMock = vi.mocked(probeIdeas);
const indexMock = vi.mocked(readTaskIndex);

function req(niche: string) {
  return new Request("http://x/api/mpt/research", {
    method: "POST",
    body: JSON.stringify({ niche }),
  }) as never;
}

beforeEach(() => {
  discoverMock.mockReset();
  probeMock.mockReset();
  indexMock.mockReset().mockResolvedValue({});
  vi.mocked(logActivity).mockClear();
});

describe("POST /api/mpt/research", () => {
  it("rejects an empty niche with 400", async () => {
    const res = await POST(req("  "));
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

    const res = await POST(req("ai tools"));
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
    const res = await POST(req("n"));
    const json = (await res.json()) as { ideas: ScoredIdea[]; degraded: string[] };
    expect(json.ideas[0].footage).toBe("unknown");
    expect(json.degraded).toContain("footage");
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "probe", ok: false }),
    );
  });

  it("skips probing entirely when no Pexels key is configured", async () => {
    const { readEngineConfig } = await import("@/lib/config");
    vi.mocked(readEngineConfig).mockResolvedValueOnce({
      pexels_api_keys: "",
    } as never);
    discoverMock.mockResolvedValue({
      ideas: [{ subject: "S", keyword: "k w", angle: "a", heat: "h" }],
      degraded: [],
      signals: { news: [], paa: [], autocomplete: [], related: [] },
    });
    const res = await POST(req("n"));
    const json = (await res.json()) as { ideas: ScoredIdea[] };
    expect(json.ideas[0].footage).toBe("unknown");
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("maps serper_not_configured to 400 and other errors to 502", async () => {
    discoverMock.mockRejectedValue(
      Object.assign(new Error("Serper API key not configured"), { code: "serper_not_configured" }),
    );
    expect((await POST(req("n"))).status).toBe(400);

    discoverMock.mockRejectedValue(new Error("LLM exploded"));
    const res = await POST(req("n"));
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("LLM exploded");
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, error: "LLM exploded" }),
    );
  });
});
