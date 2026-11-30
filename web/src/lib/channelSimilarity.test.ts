import { describe, expect, it } from "vitest";
import {
  checkChannelSimilarity,
  checkTermRepeat,
  overlapPct,
  shingleSet,
} from "./channelSimilarity";

const A =
  "The old mill by the river had stood empty for thirty years. Then one morning the lights came back on and every window glowed.";
const A_COPY = `${A} Slightly different middle sentence here to pad the copy out.`;
const B =
  "Deep under the desert, a drilling crew hit a pocket of air that should not exist. What they found in the next hour changed the maps.";

describe("shingleSet", () => {
  it("builds 4-grams of normalized text", () => {
    const s = shingleSet("The old mill stood by the river");
    expect(s.has("the old mill stood")).toBe(true);
    expect(s.has("old mill stood by")).toBe(true);
  });

  it("is punctuation- and case-insensitive", () => {
    expect(shingleSet("The, OLD Mill! stood…")).toEqual(shingleSet("the old mill stood"));
  });

  it("handles texts shorter than the shingle size", () => {
    expect(shingleSet("one two words")).toEqual(new Set(["one two words"]));
    expect(shingleSet("").size).toBe(0);
  });
});

describe("overlapPct", () => {
  it("returns 100 for identical texts", () => {
    expect(overlapPct(A, A)).toBe(100);
  });

  it("measures containment of the new script in the old one", () => {
    expect(overlapPct(A_COPY, A)).toBeGreaterThan(60); // mostly recycled
    expect(overlapPct(B, A)).toBeLessThan(10); // unrelated
  });

  it("returns 0 on empty input", () => {
    expect(overlapPct("", A)).toBe(0);
    expect(overlapPct(A, "")).toBe(0);
  });
});

describe("checkChannelSimilarity", () => {
  const prior = [
    { task_id: "t1", subject: "The mill video", script: A, ts: 2 },
    { task_id: "t2", subject: "The desert video", script: B, ts: 1 },
  ];

  it("flags a near-duplicate above the threshold with its source", () => {
    const r = checkChannelSimilarity(A_COPY, prior, { maxOverlapPct: 35 });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].task_id).toBe("t1");
    expect(r.findings[0].overlapPct).toBeGreaterThan(35);
    expect(r.maxOverlap).toBe(r.findings[0].overlapPct);
  });

  it("passes a genuinely new script", () => {
    const fresh =
      "In 1969 a radio operator in Iceland heard three clicks that no machine had sent. For nine nights the clicks returned, always three minutes apart.";
    const r = checkChannelSimilarity(fresh, prior, { maxOverlapPct: 35 });
    expect(r.findings).toHaveLength(0);
    expect(r.hookRepeat).toBeNull();
  });

  it("detects a repeated hook opening shape", () => {
    const sameHook = `${A.split(".")[0]}. A totally different body follows here with new scenes and fresh detail.`;
    const r = checkChannelSimilarity(sameHook, prior, { maxOverlapPct: 99 });
    expect(r.hookRepeat?.task_id).toBe("t1");
    expect(r.findings).toHaveLength(0); // hook repeat alone, no body overlap
  });

  it("ignores stopword-shaped hooks (not every 'this is the story' repeats)", () => {
    const h1 = "This is the story of a lighthouse keeper in 1901 who never slept.";
    const h2 = "This is the story of two sisters who robbed the same bank twice.";
    const r = checkChannelSimilarity(h2, [{ task_id: "t", subject: "s", script: h1 }], {
      maxOverlapPct: 99,
    });
    expect(r.hookRepeat).toBeNull();
  });

  it("skips prior entries without scripts and empty windows", () => {
    const r = checkChannelSimilarity(A, [{ task_id: "t3", subject: "s", script: "" }]);
    expect(r).toEqual({ findings: [], hookRepeat: null, maxOverlap: 0 });
    expect(checkChannelSimilarity(A, [])).toEqual({ findings: [], hookRepeat: null, maxOverlap: 0 });
    expect(checkChannelSimilarity("", prior)).toEqual({ findings: [], hookRepeat: null, maxOverlap: 0 });
  });

  it("sorts findings worst-first and caps at 5", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      task_id: `t${i}`,
      subject: `s${i}`,
      script: i < 6 ? A : B,
    }));
    const r = checkChannelSimilarity(A_COPY, many, { maxOverlapPct: 10 });
    expect(r.findings).toHaveLength(5);
    for (let i = 1; i < r.findings.length; i++) {
      expect(r.findings[i - 1].overlapPct).toBeGreaterThanOrEqual(r.findings[i].overlapPct);
    }
  });
});

describe("checkTermRepeat (visual repetition guard)", () => {
  const prior = [
    { task_id: "t1", subject: "A", terms: ["city skyline timelapse", "Neon Signs"] },
    { task_id: "t2", subject: "B", terms: ["office desk closeup"] },
  ];

  it("returns 0% when there is no prior window or no submitted terms", () => {
    expect(checkTermRepeat([], prior).pct).toBe(0);
    expect(checkTermRepeat(["city skyline timelapse"], []).pct).toBe(0);
  });

  it("counts literal term reuse after normalization (case/spacing/punctuation)", () => {
    const r = checkTermRepeat(["City Skyline  Timelapse", "office desk closeup", "fresh new angle"], prior);
    expect(r.pct).toBe(Math.round((2 / 3) * 100));
    expect(r.repeats).toEqual(["city skyline timelapse", "office desk closeup"]);
    expect(r.sources.map((s) => s.task_id)).toEqual(["t1", "t2"]);
  });

  it("does not count near-misses (only whole-term reuse is literal reuse)", () => {
    const r = checkTermRepeat(["city skyline at dusk"], prior);
    expect(r.pct).toBe(0);
    expect(r.repeats).toEqual([]);
  });

  it("dedupes submitted terms before computing the percentage", () => {
    const r = checkTermRepeat(["neon signs", "NEON SIGNS"], prior);
    expect(r.pct).toBe(100);
  });
});
