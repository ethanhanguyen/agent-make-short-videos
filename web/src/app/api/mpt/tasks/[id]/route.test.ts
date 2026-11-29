import { beforeEach, describe, expect, it, vi } from "vitest";

// Proxy enrichment test: a failed materials task must carry the source's key
// status so the UI can tell "key missing" from "0 usable clips".

vi.mock("@/lib/mpt", () => ({
  mpt: { getTask: vi.fn(), deleteTask: vi.fn() },
  TaskState: { COMPLETE: 1, FAILED: -1 },
}));
vi.mock("@/lib/config", () => ({
  sourceKeyStatus: vi.fn(),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { GET, DELETE } from "./route";
import { mpt, TaskState } from "@/lib/mpt";
import { sourceKeyStatus } from "@/lib/config";

const getTaskMock = vi.mocked(mpt.getTask);
const statusMock = vi.mocked(sourceKeyStatus);

function failedTask(error: string) {
  return {
    data: {
      task_id: "t1",
      state: TaskState.FAILED,
      progress: 40,
      videos: null,
      combined_videos: null,
      failed_stage: "materials",
      error,
    },
  };
}

beforeEach(() => {
  getTaskMock.mockReset();
  statusMock.mockReset();
});

describe("GET /api/mpt/tasks/[id] material enrichment", () => {
  it("attaches keyed=true when the source key is present (0-results case)", async () => {
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from coverr") as never);
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: "pixabay" });
    const res = await GET(new Request("http://x") as never, { params: Promise.resolve({ id: "t1" }) });
    const json = (await res.json()) as { data: { material?: { source: string; sourceKeyed: boolean; alternative?: string } } };
    expect(json.data.material).toEqual({ source: "coverr", sourceKeyed: true, alternative: "pixabay" });
  });

  it("attaches keyed=false when the key is missing (task 951e7036 case)", async () => {
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from pexels") as never);
    statusMock.mockResolvedValue({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
    const res = await GET(new Request("http://x") as never, { params: Promise.resolve({ id: "t1" }) });
    const json = (await res.json()) as { data: { material?: { sourceKeyed: boolean } } };
    expect(json.data.material?.sourceKeyed).toBe(false);
  });

  it("does not enrich non-materials failures or successful tasks", async () => {
    getTaskMock.mockResolvedValue({
      data: {
        task_id: "t1", state: TaskState.FAILED, progress: 30, videos: null,
        combined_videos: null, failed_stage: "voiceover", error: "tts failed",
      },
    } as never);
    const res = await GET(new Request("http://x") as never, { params: Promise.resolve({ id: "t1" }) });
    const json = (await res.json()) as { data: { material?: unknown } };
    expect(json.data.material).toBeUndefined();
    expect(statusMock).not.toHaveBeenCalled();
  });

  it("maps a lost task to 410 unchanged", async () => {
    getTaskMock.mockRejectedValue(new Error("404 not found"));
    const res = await GET(new Request("http://x") as never, { params: Promise.resolve({ id: "t1" }) });
    expect(res.status).toBe(410);
  });

  it("DELETE removes the task via the engine", async () => {
    vi.mocked(mpt.deleteTask).mockResolvedValue({} as never);
    const res = await DELETE(new Request("http://x", { method: "DELETE" }) as never, {
      params: Promise.resolve({ id: "t1" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it("DELETE surfaces engine errors as 502", async () => {
    vi.mocked(mpt.deleteTask).mockRejectedValue(new Error("boom"));
    const res = await DELETE(new Request("http://x", { method: "DELETE" }) as never, {
      params: Promise.resolve({ id: "t1" }),
    });
    expect(res.status).toBe(502);
  });

  it("GET maps non-Error throws to 502 (never crashes the poller)", async () => {
    getTaskMock.mockRejectedValue(undefined);
    const res = await GET(new Request("http://x") as never, { params: Promise.resolve({ id: "t1" }) });
    expect(res.status).toBe(502);
  });
});
