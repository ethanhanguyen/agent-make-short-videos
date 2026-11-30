import { beforeEach, describe, expect, it, vi } from "vitest";

// Proxy enrichment test: a failed materials task must carry the source's key
// status so the UI can tell "key missing" from "0 usable clips".

vi.mock("@/lib/mpt", () => ({
  mpt: { getTask: vi.fn(), deleteTask: vi.fn() },
  TaskState: { COMPLETE: 1, FAILED: -1 },
}));
vi.mock("@/lib/config", () => ({
  sourceKeyStatus: vi.fn(),
  readEngineConfig: vi.fn(),
  sourceKeyField: vi.fn((s: string) => `${s}_api_keys`),
}));
vi.mock("@/lib/footage", () => ({ probeIdeas: vi.fn() }));
vi.mock("@/lib/tasksIndex", () => ({ readTaskIndex: vi.fn() }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { GET, DELETE } from "./route";
import { mpt, TaskState } from "@/lib/mpt";
import { sourceKeyStatus, readEngineConfig, sourceKeyField } from "@/lib/config";
import { probeIdeas } from "@/lib/footage";
import { readTaskIndex } from "@/lib/tasksIndex";
import { logActivity } from "@/lib/activity";

const getTaskMock = vi.mocked(mpt.getTask);
const statusMock = vi.mocked(sourceKeyStatus);
const cfgMock = vi.mocked(readEngineConfig);
const probeMock = vi.mocked(probeIdeas);
const indexMock = vi.mocked(readTaskIndex);
const fieldMock = vi.mocked(sourceKeyField) as unknown as ReturnType<typeof vi.fn>;

function failedTask(error: string, id = "t1") {
  return {
    data: {
      task_id: id,
      state: TaskState.FAILED,
      progress: 40,
      videos: null,
      combined_videos: null,
      failed_stage: "materials",
      error,
    },
  };
}

/** Call GET with a per-test task id (the verified-once set is module state). */
function get(id: string) {
  return GET(new Request("http://x") as never, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  getTaskMock.mockReset();
  statusMock.mockReset();
  probeMock.mockReset();
  indexMock.mockReset();
  cfgMock.mockReset();
  cfgMock.mockResolvedValue({
    coverr_api_keys: "cv-key",
  } as never);
  fieldMock.mockReturnValue("coverr_api_keys");
  indexMock.mockResolvedValue({
    t1: { task_id: "t1", subject: "ocean waves", terms: ["ocean waves drone"], ts: 0 },
    t2: { task_id: "t2", subject: "ocean waves", terms: ["ocean waves drone"], ts: 0 },
    t3: { task_id: "t3", subject: "ocean waves", terms: ["ocean waves drone"], ts: 0 },
    t4: { task_id: "t4", subject: "ocean waves", terms: ["ocean waves drone"], ts: 0 },
  });
});

describe("GET /api/mpt/tasks/[id] material enrichment", () => {
  it("attaches keyed=true + live probe outcome (0-results case)", async () => {
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from coverr", "t1") as never);
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: "pixabay" });
    probeMock.mockResolvedValue({ probes: new Map([["ocean waves drone", { state: "empty", clips: 0, term: "ocean waves drone" }]]), failures: [] });
    const res = await get("t1");
    const json = (await res.json()) as { data: { material?: { source: string; sourceKeyed: boolean; alternative?: string; live?: string } } };
    expect(json.data.material).toEqual({
      source: "coverr",
      sourceKeyed: true,
      alternative: "pixabay",
      live: "empty",
    });
    // The probe used the task's own terms, not the subject.
    expect(probeMock.mock.calls[0][0]).toEqual(["ocean waves drone"]);
  });

  it("verifies ALL the task's terms — any usable term ⇒ live ok (the mis-hint fix)", async () => {
    // The live case: verify probed only terms[0], which happened to be the
    // empty one, and the hint blamed the catalog instead of the stale engine
    // config. The verdict must mirror the preflight's usable>0 semantics.
    indexMock.mockResolvedValue({
      t9: {
        task_id: "t9",
        subject: "ocean waves",
        terms: ["person frustrated laptop typing", "ocean waves drone"],
        ts: 0,
      },
    } as never);
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from pixabay", "t9") as never);
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: "coverr" });
    probeMock.mockResolvedValue({
      probes: new Map([
        ["person frustrated laptop typing", { state: "empty", clips: 0, term: "person frustrated laptop typing" }],
        ["ocean waves drone", { state: "ok", clips: 7, term: "ocean waves drone" }],
      ]),
      failures: [],
    });
    const res = await get("t9");
    const json = (await res.json()) as { data: { material?: { live?: string } } };
    expect(json.data.material?.live).toBe("ok"); // ⇒ the truthful restart/stale-config hint
    expect(probeMock.mock.calls[0][0]).toEqual([
      "person frustrated laptop typing",
      "ocean waves drone",
    ]);
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "probe",
        meta: expect.objectContaining({ verify: "ok", usable_terms: 1, terms_probed: 2 }),
      }),
    );
  });

  it("live probe ok while the engine failed → stale in-memory config", async () => {
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from pexels", "t2") as never);
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    cfgMock.mockResolvedValue({ pexels_api_keys: "pk" } as never);
    fieldMock.mockReturnValue("pexels_api_keys");
    probeMock.mockResolvedValue({ probes: new Map([["ocean waves drone", { state: "ok", clips: 12, term: "ocean waves drone" }]]), failures: [] });
    const res = await get("t2");
    const json = (await res.json()) as { data: { material?: { live?: string } } };
    expect(json.data.material?.live).toBe("ok");
  });

  it("live probe failure → key rejected/unreachable", async () => {
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from pexels", "t3") as never);
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    cfgMock.mockResolvedValue({ pexels_api_keys: "pk" } as never);
    fieldMock.mockReturnValue("pexels_api_keys");
    probeMock.mockResolvedValue({ probes: new Map(), failures: ["ocean waves drone"] });
    const res = await get("t3");
    const json = (await res.json()) as { data: { material?: { live?: string } } };
    expect(json.data.material?.live).toBe("failed");
  });

  it("probes once per task, not on every poll", async () => {
    getTaskMock.mockResolvedValue(failedTask("failed to download video materials from coverr", "t4") as never);
    statusMock.mockResolvedValue({ ok: true, gated: true, keyPresent: true, alternative: null });
    probeMock.mockResolvedValue({ probes: new Map([["ocean waves drone", { state: "empty", clips: 0, term: "ocean waves drone" }]]), failures: [] });
    await get("t4");
    await get("t4");
    expect(probeMock).toHaveBeenCalledTimes(1);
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
