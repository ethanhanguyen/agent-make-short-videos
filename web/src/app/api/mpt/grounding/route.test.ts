import { beforeEach, describe, expect, it, vi } from "vitest";

// Grounding route: ONE Serper research for a whole variant run, passed to
// every script call as grounding_block. The no-results case must be explicit
// (grounded: false) and logged — never a silent empty block.

vi.mock("@/lib/serper", () => ({
  researchContext: vi.fn(),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { POST } from "./route";
import type { NextRequest } from "next/server";
import { researchContext } from "@/lib/serper";
import { logActivity } from "@/lib/activity";

const researchMock = vi.mocked(researchContext);
const log = vi.mocked(logActivity);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/grounding", {
    method: "POST",
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("grounding route", () => {
  it("rejects a missing subject with 400", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("returns the research block + sources and logs the outcome", async () => {
    researchMock.mockResolvedValue({
      block: "evidence block",
      asOf: "2026-01-01T00:00:00Z",
      sources: [{ title: "t", link: "https://example.com" }],
    });
    const res = await POST(req({ video_subject: "titanic", video_keyword: "titanic sinking" }));
    const json = await res.json();
    expect(json.grounded).toBe(true);
    expect(json.block).toBe("evidence block");
    expect(json.sources).toHaveLength(1);
    expect(researchMock).toHaveBeenCalledWith("titanic", ["titanic sinking"]);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "research", ok: true, meta: expect.objectContaining({ sources: 1 }) }),
    );
  });

  it("a no-results research returns grounded:false explicitly (never a silent empty block)", async () => {
    researchMock.mockResolvedValue(null);
    const res = await POST(req({ video_subject: "t" }));
    const json = await res.json();
    expect(json.grounded).toBe(false);
    expect(json.block).toBe("");
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "research", ok: false }),
    );
  });

  it("maps research failures to 502 and logs them", async () => {
    researchMock.mockRejectedValue(new Error("serper down"));
    const res = await POST(req({ video_subject: "t" }));
    expect(res.status).toBe(502);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "research", ok: false, error: "serper down" }),
    );
  });
});
