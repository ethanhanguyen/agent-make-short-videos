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

  it("retries once with a corrective prompt when the reply is unparseable", async () => {
    vi.stubGlobal("fetch", serperFetch());
    // First reply: prose only — beyond repair (repair covers truncation, not this).
    chatMock.mockResolvedValueOnce("Here are my ideas! First, let's talk about...");
    chatMock.mockResolvedValueOnce(
      JSON.stringify([{ subject: "S2", keyword: "k two", angle: "a", heat: "h" }]),
    );
    const run = await discover("ai tools");
    expect(run.ideas[0].keyword).toBe("k two");
    expect(chatMock).toHaveBeenCalledTimes(2);
    const corrective = chatMock.mock.calls[1][0].at(-1)!.content;
    expect(corrective).toContain("could not be parsed as a JSON array");
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.stringContaining("raw: Here are my ideas"),
      }),
    );
  });

  it("recovers a truncated reply without a retry when repair suffices", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValueOnce(
      '[{"subject":"S1","keyword":"k one","angle":"a","heat":"h"}, {"sub',
    );
    const run = await discover("ai tools");
    expect(run.ideas[0].keyword).toBe("k one");
    expect(chatMock).toHaveBeenCalledTimes(1);
  });

  it("throws after exhausting retries, pointing at the logged excerpt", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue("prose only, no array");
    await expect(discover("ai tools")).rejects.toThrow(
      "no parseable ideas after retry",
    );
    expect(chatMock).toHaveBeenCalledTimes(2); // 1 initial + 1 retry
    const logged = vi.mocked(logActivity).mock.calls.map((c) => c[0]);
    expect(logged.filter((l) => l.error?.includes("raw: prose only"))).toHaveLength(2);
  });

  it("reports empty content distinctly (reasoning-style model symptom)", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue("");
    await expect(discover("ai tools")).rejects.toThrow("no parseable ideas after retry");
    const logged = vi.mocked(logActivity).mock.calls.map((c) => c[0]);
    expect(logged[0].error).toContain("empty content");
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

  it("returns the source list (title + link) for the provenance trail", async () => {
    vi.stubGlobal("fetch", serperFetch());
    const { researchContext } = await import("./serper");
    const ctx = await researchContext("deepseek v4");
    expect(ctx?.sources).toBeDefined();
    expect(ctx!.sources.length).toBeGreaterThan(0);
    for (const s of ctx!.sources) {
      expect(s.title).toBeTruthy();
      expect(s.link).toMatch(/^https?:\/\//);
    }
  });

  it("parses and validates the idea's content type (routing input)", async () => {
    vi.stubGlobal("fetch", serperFetch());
    chatMock.mockResolvedValue(
      JSON.stringify([
        {
          subject: "Best AI tools ranked by hours saved",
          keyword: "best ai tools",
          angle: "compare by productivity gain",
          heat: "autocomplete demand",
          type: "ranking",
          sources: [],
        },
        {
          subject: "The meeting-notetaker nobody talks about",
          keyword: "ai notetaker",
          angle: "sleeper pick story",
          heat: "related searches",
          type: "definitely-not-a-type", // unknown → dropped, not smuggled
          sources: [],
        },
      ]),
    );
    const { discover } = await import("./serper");
    const run = await discover("ai tools");
    expect(run.ideas).toHaveLength(2);
    expect(run.ideas[0].type).toBe("ranking");
    expect(run.ideas[1].type).toBeUndefined();
  });

  it("returns null (graceful, no throw) when the search fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    const { researchContext } = await import("./serper");
    expect(await researchContext("deepseek v4")).toBeNull();
  });

  it("merges the primary and keyword queries, deduplicating by link", async () => {
    // Query-aware fetch mock: the keyword lane returns an extra tool the
    // primary query missed, plus the overlap (dedupe target).
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
        const organic = body.q === "deepseek v4"
          ? [
              { title: "DeepSeek V4 review", link: "https://a", snippet: "s a" },
              { title: "DeepSeek vs rivals", link: "https://b", snippet: "s b" },
            ]
          : [
              { title: "DeepSeek V4 review", link: "https://a", snippet: "s a" },
              { title: "Best value AI tools", link: "https://c", snippet: "s c" },
            ];
        return Promise.resolve(
          new Response(
            JSON.stringify({ organic, peopleAlsoAsk: [{ question: "Which AI tool saves time?" }] }),
            { status: 200 },
          ),
        );
      }),
    );
    const { researchContext } = await import("./serper");
    const ctx = await researchContext("deepseek v4", ["best ai tools"]);
    expect(ctx).not.toBeNull();
    // three distinct links across two lanes — the shared one appears once
    expect(ctx!.sources.map((s) => s.link)).toEqual(["https://a", "https://b", "https://c"]);
    expect(ctx!.block).toContain("Best value AI tools");
    // PAA frames the topic itself — primary lane only, not per-query noise
    expect(ctx!.block).toContain("Which AI tool saves time?");
  });

  it("degrades per lane: a failing extra query never kills the pack", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
        if (body.q === "boom") {
          return Promise.resolve(new Response(JSON.stringify({ message: "quota exceeded" }), { status: 500 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ organic: [{ title: "T", link: "https://t", snippet: "s" }] }),
            { status: 200 },
          ),
        );
      }),
    );
    const { researchContext } = await import("./serper");
    const ctx = await researchContext("topic", ["boom"]);
    expect(ctx?.sources).toHaveLength(1);
  });

  it("returns null only when every lane fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "down" }), { status: 500 })),
    );
    const { researchContext } = await import("./serper");
    expect(await researchContext("topic", ["extra"])).toBeNull();
  });

  it("ignores blank extra queries (no wasted Serper call)", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ organic: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const { researchContext } = await import("./serper");
    await researchContext("topic", ["  ", ""]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
