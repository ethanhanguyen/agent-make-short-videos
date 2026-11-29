// Generate-route contract tests: validation in → engine payload out.
// Heavy server collaborators are mocked; pure libs (cost, sources, constants,
// localMaterials) run real so their behavior is covered too.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const submitTask = vi.fn(async () => ({ data: { task_id: "t1" } }));

vi.mock("@/lib/mpt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mpt")>();
  return { ...actual, mpt: { ...actual.mpt, submitTask } };
});
vi.mock("@/lib/costServer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/costServer")>();
  return { ...actual, readPricing: async () => actual.readPricing(), record: vi.fn(async () => undefined) };
});
vi.mock("@/lib/tasksIndex", () => ({ recordTask: vi.fn() }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/config", () => ({ resolveLlmEndpoint: async () => null }));

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/mpt/generate", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

async function post(body: unknown) {
  const { POST } = await import("../../app/api/mpt/generate/route");
  const res = await POST(req(body));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const VALID = { video_subject: "test topic" };

beforeEach(() => {
  submitTask.mockClear();
  submitTask.mockImplementation(async () => ({ data: { task_id: "t1" } }));
});

describe("POST /api/mpt/generate — validation", () => {
  it("requires video_subject", async () => {
    const r = await post({});
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/video_subject is required/);
  });

  it("rejects unknown fields instead of forwarding them", async () => {
    const r = await post({ ...VALID, evil_field: "x" });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/evil_field/);
    expect(submitTask).not.toHaveBeenCalled();
  });

  it("rejects video_source values outside the registry", async () => {
    const r = await post({ ...VALID, video_source: "pexels; DROP TABLE" });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/unsupported video_source/);
  });

  it("accepts every registry source id", async () => {
    for (const source of ["pexels", "pixabay", "coverr", "local", "volcengine_seedance"]) {
      const r = await post({ ...VALID, video_source: source });
      expect(r.status).toBe(200);
      expect(submitTask).toHaveBeenLastCalledWith(expect.objectContaining({ video_source: source }));
    }
  });
});

describe("POST /api/mpt/generate — video_materials (local source)", () => {
  it("accepts plain stored filenames in story order", async () => {
    const r = await post({
      ...VALID,
      video_source: "local",
      video_materials: [{ url: "abc123.mp4" }, { url: "def456.webm" }],
    });
    expect(r.status).toBe(200);
    expect(submitTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        video_source: "local",
        video_materials: [{ url: "abc123.mp4" }, { url: "def456.webm" }],
      }),
    );
  });

  it("rejects path-traversal filenames before the engine sees them", async () => {
    const r = await post({
      ...VALID,
      video_source: "local",
      video_materials: [{ url: "../config.toml" }],
    });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/invalid material filename/);
    expect(submitTask).not.toHaveBeenCalled();
  });

  it("rejects non-object entries and empty arrays", async () => {
    for (const materials of [[], ["naked-string"], [{ nope: 1 }]]) {
      const r = await post({ ...VALID, video_source: "local", video_materials: materials });
      expect(r.status).toBe(400);
    }
    expect(submitTask).not.toHaveBeenCalled();
  });
});

describe("POST /api/mpt/generate — engine payload", () => {
  it("clamps expensive fields server-side", async () => {
    await post({ ...VALID, video_count: 99, video_clip_duration: 999 });
    expect(submitTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ video_count: 5, video_clip_duration: 15 }),
    );
  });

  it("omits video_materials/fields that were not sent", async () => {
    await post(VALID);
    const arg = submitTask.mock.calls[0][0] as Record<string, unknown>;
    expect("video_materials" in arg).toBe(false);
    expect("video_script" in arg).toBe(false);
  });

  it("surfaces queue-full as 429", async () => {
    submitTask.mockImplementationOnce(async () => {
      throw new Error("queue is full");
    });
    const r = await post(VALID);
    expect(r.status).toBe(429);
  });
});
