// Cost estimate guardrails: paid sources surface their cost, unknown sources
// surface a warning — never a silent $0.

import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING, estimateTaskCost } from "../cost";

const BASE = {
  video_clip_duration: 4,
  paragraph_number: 3,
  video_count: 1,
};

describe("estimateTaskCost", () => {
  it("prices free sources at zero", () => {
    for (const source of ["pexels", "pixabay", "coverr", "local", "aigei"]) {
      const est = estimateTaskCost({ ...BASE, video_source: source }, DEFAULT_PRICING, "m");
      expect(est.materials).toBe(0);
    }
  });

  it("prices known AI sources per second of clip", () => {
    const est = estimateTaskCost(
      { ...BASE, video_source: "wavespeed", narration_seconds: 40 },
      DEFAULT_PRICING,
      "m",
    );
    // 40s narration / 4s clips = 10 clips × 4s × $0.06/s
    expect(est.materials).toBeCloseTo(10 * 4 * 0.06);
    expect(est.notes.some((n) => n.includes("AI source"))).toBe(true);
  });

  it("warns instead of silently pricing unknown sources at $0", () => {
    const est = estimateTaskCost({ ...BASE, video_source: "brand_new_source" }, DEFAULT_PRICING, "m");
    expect(est.materials).toBe(0);
    expect(est.notes.some((n) => n.includes("brand_new_source"))).toBe(true);
  });

  it("scales with video_count", () => {
    const one = estimateTaskCost({ ...BASE, video_source: "wavespeed", video_count: 1, narration_seconds: 40 }, DEFAULT_PRICING, "m");
    const five = estimateTaskCost({ ...BASE, video_source: "wavespeed", video_count: 5, narration_seconds: 40 }, DEFAULT_PRICING, "m");
    expect(five.materials).toBeCloseTo(one.materials * 5);
  });
});
