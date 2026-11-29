import { beforeEach, describe, expect, it, vi } from "vitest";

// Flow-telemetry contract: the client can't write the activity log itself
// (server-only fs), so create-flow events (step confirms, staleness accepts,
// overwrite confirms) POST here. The allowlist keeps arbitrary client payloads
// out of the log; malformed requests fail loudly, never silently.

vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  readActivity: vi.fn().mockResolvedValue([{ ts: 1, kind: "script", ok: true, ms: 5 }]),
}));

import { GET, POST } from "./route";
import type { NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";

function req(body: unknown) {
  return new Request("http://x/api/mpt/activity", {
    method: "POST",
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("activity route", () => {
  it("GET returns the recent entries", async () => {
    const res = await GET();
    const json = await res.json();
    expect(json.entries).toEqual([{ ts: 1, kind: "script", ok: true, ms: 5 }]);
  });

  it("POST logs an allowlisted flow action with clamped detail", async () => {
    const res = await POST(req({ action: "accept_stale", input: "x".repeat(500), detail: "topic changed" }));
    expect(res.status).toBe(200);
    const entry = vi.mocked(logActivity).mock.calls[0][0];
    expect(entry.kind).toBe("flow");
    expect(entry.ok).toBe(true);
    expect(entry.input).toHaveLength(120); // clamped
    expect((entry.meta as Record<string, unknown>).action).toBe("accept_stale");
  });

  it("rejects unknown actions (allowlist) — no silent log spam", async () => {
    const res = await POST(req({ action: "anything" }));
    expect(res.status).toBe(400);
    expect(logActivity).not.toHaveBeenCalled();
  });

  it("rejects a missing action", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(logActivity).not.toHaveBeenCalled();
  });

  it("fails loudly on malformed JSON, never logs", async () => {
    const bad = new Request("http://x/api/mpt/activity", {
      method: "POST",
      body: "not json",
    }) as NextRequest;
    const res = await POST(bad);
    expect(res.status).toBe(400);
    expect(logActivity).not.toHaveBeenCalled();
  });
});
