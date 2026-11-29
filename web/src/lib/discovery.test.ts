import { describe, expect, it } from "vitest";
import {
  ageInDays,
  dedupeIdeas,
  isCovered,
  scoreIdeas,
  tokenize,
  type DiscoveryIdea,
  type DiscoverySignals,
} from "./discovery";

const NOW = Date.parse("2026-11-28T12:00:00Z");

const emptySignals: DiscoverySignals = {
  news: [],
  paa: [],
  autocomplete: [],
  related: [],
};

const idea = (over: Partial<DiscoveryIdea> = {}): DiscoveryIdea => ({
  subject: "I canceled 3 AI subscriptions and kept only one",
  keyword: "chatgpt claude subscription cost",
  angle: "Personal story format",
  heat: "Multiple 'only' searches rising",
  ...over,
});

describe("tokenize", () => {
  it("lowercases and drops 1-char tokens, keeps version tokens like v4", () => {
    expect(tokenize("GPT-6 vs Claude: is it worth $20?")).toEqual([
      "gpt",
      "vs",
      "claude",
      "is",
      "it",
      "worth",
      "20",
    ]);
  });
});

describe("ageInDays", () => {
  it("computes age from a parseable date", () => {
    expect(ageInDays("2026-11-26", NOW)).toBeCloseTo(2.5, 5);
  });
  it("returns null for missing or garbage dates", () => {
    expect(ageInDays(undefined, NOW)).toBeNull();
    expect(ageInDays("not-a-date", NOW)).toBeNull();
  });
});

describe("dedupeIdeas", () => {
  it("drops duplicate keywords (normalized) and empty keywords", () => {
    const out = dedupeIdeas([
      idea(),
      idea({ subject: "different hook" }), // same keyword → dropped
      idea({ keyword: "  ChatGPT Claude Subscription Cost " }), // same → dropped
      idea({ keyword: "deepseek v4 pricing" }),
      idea({ keyword: "   " }), // empty → dropped
    ]);
    expect(out.map((i) => i.keyword)).toEqual([
      "chatgpt claude subscription cost",
      "deepseek v4 pricing",
    ]);
  });
});

describe("isCovered", () => {
  it("matches substring in either direction, case-insensitive", () => {
    expect(isCovered("ai subscriptions", ["My video about AI subscriptions"])).toBe(true);
    expect(isCovered("ai subscription cost comparison 2026", ["ai subscription"])).toBe(true);
    expect(isCovered("deepseek v4", ["chatgpt vs claude"])).toBe(false);
  });
  it("never matches empty keywords", () => {
    expect(isCovered("  ", ["anything"])).toBe(false);
  });
});

describe("scoreIdeas", () => {
  it("ranks ideas with signal matches above ideas without", () => {
    const signals: DiscoverySignals = {
      news: [
        { title: "DeepSeek V4 price cut", snippet: "90% cheaper", date: "2026-11-27" },
      ],
      paa: [],
      autocomplete: ["deepseek v4 pricing", "deepseek vs chatgpt"],
      related: ["deepseek v4 cost"],
    };
    const [hot, cold] = scoreIdeas(
      [
        idea({ keyword: "deepseek v4 pricing", sources: ["DeepSeek V4 price cut"] }),
        idea({ keyword: "obscure unrelated topic" }),
      ],
      signals,
      [],
      NOW,
    );
    expect(hot.score).toBeGreaterThan(cold.score);
    // "deepseek vs chatgpt" shares only 1 token → not a match. 2 matched / 4 = 0.5.
    expect(hot.breakdown.demand).toBe(0.5);
    expect(hot.breakdown.freshness).toBe(1); // cited news is 1 day old
  });

  it("saturates demand at the configured full scale", () => {
    const signals: DiscoverySignals = {
      news: [],
      paa: [],
      autocomplete: ["deepseek v4 pricing", "deepseek v4 cost", "deepseek v4 review"],
      related: ["deepseek v4 vs chatgpt", "deepseek v4 free"],
    };
    const [top] = scoreIdeas([idea({ keyword: "deepseek v4 pricing" })], signals, [], NOW);
    expect(top.breakdown.demand).toBe(1);
    expect(top.evidence.queries.length).toBeGreaterThanOrEqual(4);
  });

  it("freshness decays linearly and unknown dates stay neutral", () => {
    const fresh = scoreIdeas(
      [idea({ keyword: "deepseek v4 pricing", sources: ["Fresh news"] })],
      { ...emptySignals, news: [{ title: "Fresh news", snippet: "", date: "2026-11-27" }] },
      [],
      NOW,
    )[0];
    expect(fresh.breakdown.freshness).toBe(1); // ≤ FULL_DAYS (2d)

    const old = scoreIdeas(
      [idea({ keyword: "deepseek v4 pricing", sources: ["Old news"] })],
      { ...emptySignals, news: [{ title: "Old news", snippet: "", date: "2026-11-01" }] },
      [],
      NOW,
    )[0];
    expect(old.breakdown.freshness).toBe(0); // ≥ MAX_AGE_DAYS (14d)

    const undated = scoreIdeas(
      [idea({ keyword: "deepseek v4 pricing", sources: ["Undated news"] })],
      { ...emptySignals, news: [{ title: "Undated news", snippet: "" }] },
      [],
      NOW,
    )[0];
    expect(undated.breakdown.freshness).toBe(0.5); // unknown ≠ fresh
  });

  it("drops hallucinated citations (no matching news title)", () => {
    const [scored] = scoreIdeas(
      [idea({ sources: ["Completely Made Up Headline"] })],
      { ...emptySignals, news: [{ title: "Real headline", snippet: "", date: "2026-11-27" }] },
      [],
      NOW,
    );
    expect(scored.evidence.news).toEqual([]);
    expect(scored.evidence.newestNewsAgeDays).toBeNull();
  });

  it("flags covered topics from the task index", () => {
    const [scored] = scoreIdeas(
      [idea({ keyword: "ai subscription cost" })],
      emptySignals,
      ["I canceled 3 AI subscription cost apps"],
      NOW,
    );
    expect(scored.covered).toBe(true);
  });

  it("ranks deterministically: score desc, then keyword asc", () => {
    const out = scoreIdeas(
      [
        idea({ keyword: "zzz topic", subject: "b" }),
        idea({ keyword: "aaa topic", subject: "a" }),
      ],
      emptySignals,
      [],
      NOW,
    );
    expect(out.map((s) => s.idea.keyword)).toEqual(["aaa topic", "zzz topic"]);
    expect(out.map((s) => s.rank)).toEqual([1, 2]);
  });

  it("dedupes before ranking and keeps one entry per keyword", () => {
    const out = scoreIdeas([idea(), idea({ subject: "dup" })], emptySignals, [], NOW);
    expect(out).toHaveLength(1);
  });

  it("keeps footage as unknown when no probe ran", () => {
    const [scored] = scoreIdeas([idea()], emptySignals, [], NOW);
    expect(scored.footage).toBe("unknown");
    expect(scored.footageClips).toBe(0);
  });
});
