import { beforeEach, describe, expect, it, vi } from "vitest";
import { discover } from "./serper";

// Keep the real JSON parsers; mock only the network-bound pieces.
vi.mock("./llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./llm")>()),
  chat: vi.fn(),
}));
vi.mock("./config", () => ({
  readWebUiSettings: vi.fn().mockResolvedValue({ serper_api_key: "k" }),
}));
vi.mock("./costServer", () => ({
  record: vi.fn(),
  readPricing: vi.fn().mockResolvedValue({ serper_per_1k_queries: 1 }),
}));
vi.mock("./activity", () => ({ logActivity: vi.fn() }));

import { chat } from "./llm";
import { logActivity } from "./activity";

const chatMock = vi.mocked(chat);
const NEWS = {
  news: [{ title: "DeepSeek V4 price cut", snippet: "cheaper", date: "2026-11-27" }],
  peopleAlsoAsk: [{ question: "Is DeepSeek free?" }],
};
const WEB = {
  organic: [{ title: "DeepSeek V4 review", link: "https://x", snippet: "s" }],
  relatedSearches: [{ query: "deepseek v4 pricing" }],
  peopleAlsoAsk: [{ question: "How much is DeepSeek V4?" }],
};
const AC = { suggestions: [{ value: "deepseek v4" }] };

function serperFetch() {
  return vi.fn().mockImplementation((url: string) => {
    const endpoint = String(url).replace("https://google.serper.dev", "");
    const body =
      endpoint === "/news" ? NEWS : endpoint === "/search" ? WEB : endpoint === "/autocomplete" ? AC : {};
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
}

beforeEach(() => {
  chatMock.mockReset();
  vi.mocked(logActivity).mockClear();
});

describe("discover", () => {
  it("feeds all four signal pools to the LLM and returns parsed ideas", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue(
      JSON.stringify([
        {
          subject: "DeepSeek V4: 90% of quality for less?",
          keyword: "deepseek v4 pricing",
          angle: "Cost-per-task breakdown",
          heat: "price cut this week",
          sources: ["DeepSeek V4 price cut"],
        },
      ]),
    );
    const run = await discover("ai tools");
    expect(run.degraded).toEqual([]);
    expect(run.signals.news).toHaveLength(1);
    expect(run.signals.related).toEqual(["deepseek v4 pricing"]);
    expect(run.signals.autocomplete).toEqual(["deepseek v4"]);
    expect(run.signals.paa).toEqual(["Is DeepSeek free?"]);
    const userMsg = chatMock.mock.calls[0][0].find((m) => m.role === "user")!.content;
    for (const fragment of [
      "DeepSeek V4 price cut",
      "Is DeepSeek free?",
      "deepseek v4",
      "deepseek v4 pricing",
    ]) {
      expect(userMsg).toContain(fragment); // related searches no longer dropped
    }
    expect(run.ideas[0].keyword).toBe("deepseek v4 pricing");
  });

  it("degrades loudly (listed + logged) when a signal lane fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (String(url).endsWith("/news")) return Promise.reject(new Error("news 500"));
        const endpoint = String(url).replace("https://google.serper.dev", "");
        const body = endpoint === "/search" ? WEB : endpoint === "/autocomplete" ? AC : {};
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }),
    );
    chatMock.mockResolvedValue(
      JSON.stringify([{ subject: "S", keyword: "k w", angle: "a", heat: "h" }]),
    );
    const run = await discover("ai tools");
    expect(run.degraded).toEqual(["news"]);
    expect(run.signals.news).toEqual([]);
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, error: expect.stringContaining('lane "news"') }),
    );
  });

  it("throws when the LLM output is unparseable", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue("no json here");
    await expect(discover("ai tools")).rejects.toThrow("no parseable ideas");
  });

  it("throws when every idea lacks a usable subject/keyword", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue(JSON.stringify([{ angle: "no subject or keyword" }]));
    await expect(discover("ai tools")).rejects.toThrow("missing subject/keyword");
  });

  it("drops entries without a keyword but keeps valid siblings", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue(
      JSON.stringify([
        { subject: "bad", angle: "x" }, // no keyword → dropped
        { subject: "good", keyword: "valid keyword", angle: "a", heat: "h" },
      ]),
    );
    const run = await discover("ai tools");
    expect(run.ideas).toHaveLength(1);
    expect(run.ideas[0].keyword).toBe("valid keyword");
  });
});

describe("search / autocomplete", () => {
  it("maps news endpoint results into organic and keeps related searches", async () => {
    vi.stubGlobal("fetch", serperFetch());
    const { search, autocomplete } = await import("./serper");
    const news = await search("q", { type: "news" });
    expect(news.organic).toHaveLength(1);
    expect(news.peopleAlsoAsk).toEqual([{ question: "Is DeepSeek free?" }]);
    const web = await search("q");
    expect(web.relatedSearches).toEqual(["deepseek v4 pricing"]);
    expect(await autocomplete("q")).toEqual(["deepseek v4"]);
  });

  it("surfaces Serper error messages instead of a bare status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "quota exceeded" }), { status: 429 }),
      ),
    );
    const { search } = await import("./serper");
    await expect(search("q")).rejects.toThrow("quota exceeded");
  });

  it("throws the not-configured error without a key (no fetch made)", async () => {
    const { readWebUiSettings } = await import("./config");
    vi.mocked(readWebUiSettings).mockResolvedValueOnce({ serper_api_key: "" });
    const { search } = await import("./serper");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(search("q")).rejects.toThrow("Serper API key not configured");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("researchContext", () => {
  it("builds a grounding block from organic results and PAA", async () => {
    vi.stubGlobal("fetch", serperFetch());
    const { researchContext } = await import("./serper");
    const ctx = await researchContext("deepseek v4");
    expect(ctx?.block).toContain("CURRENT WEB CONTEXT");
    expect(ctx?.block).toContain("DeepSeek V4 review");
    expect(ctx?.block).toContain("How much is DeepSeek V4?");
    expect(ctx?.asOf).toBeTruthy();
  });

  it("returns null (graceful, no throw) when the search fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    const { researchContext } = await import("./serper");
    expect(await researchContext("deepseek v4")).toBeNull();
  });
});
