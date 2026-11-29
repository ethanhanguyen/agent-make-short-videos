import { beforeEach, describe, expect, it, vi } from "vitest";

// Enhance route: with a discovery idea applied, the page sends the applied
// keyword — the route must anchor the footage "terms" on it while the
// "subjects" keep coming from the (longer) topic title.

vi.mock("@/lib/llm", () => ({
  chat: vi.fn().mockResolvedValue(
    JSON.stringify({ subjects: ["S1"], terms: ["city timelapse"], hook: "H" }),
  ),
  parseJsonArray: vi.fn(() => []),
  parseJsonObject: vi.fn((out: string) => JSON.parse(out)),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { POST } from "./route";
import type { NextRequest } from "next/server";
import { chat } from "@/lib/llm";

const chatMock = vi.mocked(chat);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/enhance", {
    method: "POST",
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("enhance route", () => {
  it("rejects an empty topic", async () => {
    const res = await POST(req({ topic: "   " }));
    expect(res.status).toBe(400);
    expect(chatMock).not.toHaveBeenCalled();
  });

  it("anchors footage terms on the applied keyword when one is sent", async () => {
    const res = await POST(req({
      topic: "How people use AI agents to handle annoying tasks and save real money",
      language: "en",
      keyword: "ai agents save money",
    }));
    expect(res.status).toBe(200);
    const userMsg = chatMock.mock.calls[0][0].find((m) => m.role === "user")!.content;
    expect(userMsg).toContain('Topic/keyword: "How people use AI agents');
    expect(userMsg).toContain('Anchor the "terms" on this search keyword: "ai agents save money"');
  });

  it("omits the anchor and grounding lines when neither is sent", async () => {
    await POST(req({ topic: "AI agents" }));
    const userMsg = chatMock.mock.calls[0][0].find((m) => m.role === "user")!.content;
    expect(userMsg).not.toContain("Anchor the");
    expect(userMsg).not.toContain("Ground the variants");
  });

  it("grounds the variants in the evidence context when one is sent", async () => {
    await POST(req({
      topic: "How people use AI agents to handle annoying tasks and save real money",
      keyword: "ai agents save money",
      context_hint: "hook: AI agents do the chores · evidence: Agent adoption report",
    }));
    const userMsg = chatMock.mock.calls[0][0].find((m) => m.role === "user")!.content;
    expect(userMsg).toContain(
      "Ground the variants in this evidence context: hook: AI agents do the chores · evidence: Agent adoption report",
    );
  });

  it("trims and ignores a blank context hint", async () => {
    await POST(req({ topic: "AI agents", context_hint: "   " }));
    const userMsg = chatMock.mock.calls[0][0].find((m) => m.role === "user")!.content;
    expect(userMsg).not.toContain("Ground the variants");
  });
});
