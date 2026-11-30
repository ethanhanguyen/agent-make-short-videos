import { beforeEach, describe, expect, it, vi } from "vitest";

// Terms-route subject contract: with a discovery idea applied the caller
// sends its searchable keyword and the terms LLM must see THAT (not the hook
// sentence) — discovery.ts:30 defines keyword as "what goes into
// video_subject / Pexels".

vi.mock("@/lib/mpt", () => ({
  mpt: {
    generateTerms: vi.fn().mockResolvedValue({ data: { video_terms: ["city timelapse"] } }),
  },
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/costServer", () => ({
  readPricing: vi.fn().mockResolvedValue({ llm_per_1m_tokens: { default: { input: 0, output: 0 } } }),
  record: vi.fn().mockResolvedValue(undefined),
}));

import { POST } from "./route";
import type { NextRequest } from "next/server";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/terms", {
    method: "POST",
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("terms route keyword-first subject", () => {
  it("uses the keyword as the terms subject when provided", async () => {
    const res = await POST(req({
      video_subject: "Black Friday 'discounts' on ChatGPT and Claude are mostly fake — here's what's real",
      keyword: "ai subscription deals",
      video_script: "A.\n\nB.",
    }));
    expect(res.status).toBe(200);
    const sent = vi.mocked(mpt.generateTerms).mock.calls[0][0];
    expect(sent.video_subject).toBe("ai subscription deals");
    const meta = vi.mocked(logActivity).mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.subject_source).toBe("keyword");
  });

  it("falls back to the topic text when no keyword is attached", async () => {
    await POST(req({ video_subject: "plain topic", video_script: "A." }));
    const sent = vi.mocked(mpt.generateTerms).mock.calls[0][0];
    expect(sent.video_subject).toBe("plain topic");
    const meta = vi.mocked(logActivity).mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.subject_source).toBe("topic");
  });

  it("rejects a missing script before any engine work", async () => {
    const res = await POST(req({ video_subject: "t" }));
    expect(res.status).toBe(400);
    expect(mpt.generateTerms).not.toHaveBeenCalled();
  });

  it("maps engine failures to 502 with a logged error (never silent)", async () => {
    vi.mocked(mpt.generateTerms).mockRejectedValueOnce(new Error("engine down"));
    const res = await POST(req({ video_subject: "t", video_script: "A." }));
    expect(res.status).toBe(502);
    const logged = vi.mocked(logActivity).mock.calls[0][0];
    expect(logged.ok).toBe(false);
    expect(logged.error).toBe("engine down");
  });
});
