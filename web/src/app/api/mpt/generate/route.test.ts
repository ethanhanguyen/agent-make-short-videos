import { beforeEach, describe, expect, it, vi } from "vitest";

// Generate-route preflight test: a keyless material source must be rejected
// BEFORE any engine submission (spy proves submitTask never runs).

vi.mock("@/lib/mpt", () => ({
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
vi.mock("@/lib/tasksIndex", () => ({ recordTask: vi.fn() }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/config", () => ({
  resolveLlmEndpoint: vi.fn().mockResolvedValue(null),
  sourceKeyStatus: vi.fn(),
}));

import { POST } from "./route";
import { mpt } from "@/lib/mpt";
import { sourceKeyStatus } from "@/lib/config";
import { logActivity } from "@/lib/activity";

const statusMock = vi.mocked(sourceKeyStatus);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/generate", {
    method: "POST",
    body: JSON.stringify(body),
  }) as never;
}

const BASE_BODY = {
  video_subject: "long lasting nail polish",
  video_source: "pexels",
  voice_name: "en-US-AvaMultilingualNeural-Female",
};

beforeEach(() => {
  statusMock.mockReset();
  vi.mocked(mpt.submitTask).mockClear();
  vi.mocked(logActivity).mockClear();
});

describe("generate route material-source preflight", () => {
  it("rejects a keyless source with 400 BEFORE submitting to the engine", async () => {
    statusMock.mockResolvedValue({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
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

  it("hints 'add a key' when no alternative source is configured either", async () => {
    statusMock.mockResolvedValue({ ok: false, gated: true, keyPresent: false, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_source: "pixabay" }));
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("Pixabay API key is not configured");
    expect(json.error).not.toContain("switch the material source");
    expect(mpt.submitTask).not.toHaveBeenCalled();
  });

  it("submits normally when the selected source has a key", async () => {
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    const res = await POST(req(BASE_BODY));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("does not gate non-stock sources", async () => {
    statusMock.mockResolvedValue({ ok: true, gated: false, keyPresent: false, alternative: null });
    const res = await POST(req({ ...BASE_BODY, video_source: "wavespeed" }));
    expect(res.status).toBe(200);
    expect(mpt.submitTask).toHaveBeenCalledTimes(1);
  });

  it("skips the preflight entirely when no source was sent", async () => {
    statusMock.mockResolvedValue({ ok: false, gated: true, keyPresent: false, alternative: null });
    const res = await POST(req({ video_subject: "s" }));
    expect(res.status).toBe(200);
    expect(statusMock).not.toHaveBeenCalled();
  });
});
