import { describe, expect, it } from "vitest";
import {
  effectiveVideoSource,
  resolveDefaultSource,
  safetySettingsFrom,
  scriptFusionEnabled,
  socialPlatformFrom,
  sourceKeyStatusFrom,
  videoSourceBadgeFrom,
  type EngineConfigView,
} from "./config";
import {
  DEFAULT_VISUAL_REPEAT_PCT,
  SCRIPT_FUSION_DEFAULT,
} from "./constants";

const cfg = (over: Partial<Record<"pexels_api_keys" | "pixabay_api_keys" | "coverr_api_keys" | "ofox_api_key", string>> = {}) => ({
  pexels_api_keys: "",
  pixabay_api_keys: "",
  coverr_api_keys: "",
  ofox_api_key: "",
  ...over,
});

describe("sourceKeyStatusFrom", () => {
  it("gates the ofox source on its (singular) key field", () => {
    expect(sourceKeyStatusFrom(cfg({ ofox_api_key: "sk-of-x" }), "ofox").ok).toBe(true);
    const missing = sourceKeyStatusFrom(cfg({ pixabay_api_keys: "k" }), "ofox");
    expect(missing.ok).toBe(false);
    expect(missing.gated).toBe(true);
    expect(missing.alternative).toBe("pixabay");
  });

  it("fails a stock source with an empty key and names the configured alternative", () => {
    const s = sourceKeyStatusFrom(cfg({ coverr_api_keys: "ck" }), "pexels");
    expect(s).toEqual({ ok: false, gated: true, keyPresent: false, alternative: "coverr" });
  });

  it("passes a stock source with a key (whitespace counts as empty)", () => {
    expect(sourceKeyStatusFrom(cfg({ pexels_api_keys: "  pk  " }), "pexels").ok).toBe(true);
    expect(sourceKeyStatusFrom(cfg({ pexels_api_keys: "   " }), "pexels").keyPresent).toBe(false);
  });

  it("reports no alternative when no other source is configured", () => {
    const s = sourceKeyStatusFrom(cfg(), "pexels");
    expect(s.ok).toBe(false);
    expect(s.alternative).toBeNull();
  });

  it("does not gate non-stock sources (AI generation, local)", () => {
    for (const source of ["openai_image", "wavespeed", "local", ""]) {
      const s = sourceKeyStatusFrom(cfg(), source);
      expect(s).toEqual({ ok: true, gated: false, keyPresent: false, alternative: null });
    }
  });

  it("prefers the first configured alternative in pexels→pixabay→coverr order", () => {
    // pexels configured → beats pixabay for a coverr request
    expect(
      sourceKeyStatusFrom(cfg({ pexels_api_keys: "x", pixabay_api_keys: "y" }), "coverr").alternative,
    ).toBe("pexels");
    // pexels empty → pixabay is next in line
    expect(
      sourceKeyStatusFrom(cfg({ pixabay_api_keys: "y" }), "coverr").alternative,
    ).toBe("pixabay");
  });
});

describe("resolveDefaultSource", () => {
  it("returns null when nothing is keyed", () => {
    expect(resolveDefaultSource(cfg())).toBeNull();
  });

  it("picks the highest-preference keyed stock source (pixabay > coverr > pexels)", () => {
    expect(resolveDefaultSource(cfg({ pixabay_api_keys: "k" }))).toBe("pixabay");
    expect(resolveDefaultSource(cfg({ coverr_api_keys: "k" }))).toBe("coverr");
    // pexels keyed but deprecated — pixabay wins when both exist
    expect(
      resolveDefaultSource(cfg({ pexels_api_keys: "k", pixabay_api_keys: "k2" })),
    ).toBe("pixabay");
    expect(resolveDefaultSource(cfg({ pexels_api_keys: "k" }))).toBe("pexels");
  });

  it("never auto-selects the paid ofox source", () => {
    expect(resolveDefaultSource(cfg({ ofox_api_key: "sk-of-x" }))).toBeNull();
  });

  it("treats whitespace-only keys as missing", () => {
    expect(resolveDefaultSource(cfg({ pixabay_api_keys: "   " }))).toBeNull();
  });
});

describe("effectiveVideoSource", () => {
  it("keeps an explicit source whose key is present", () => {
    expect(effectiveVideoSource("pexels", cfg({ pexels_api_keys: "k" }))).toBe("pexels");
  });

  it("falls back to the first keyed source when the explicit one is unkeyed", () => {
    expect(effectiveVideoSource("pexels", cfg({ pixabay_api_keys: "k" }))).toBe("pixabay");
  });

  it("keeps the explicit (unkeyed) value when nothing is keyed at all", () => {
    expect(effectiveVideoSource("pexels", cfg())).toBe("pexels");
  });

  it("treats whitespace-only keys as missing for the explicit source", () => {
    expect(effectiveVideoSource("pexels", cfg({ pexels_api_keys: "  ", pixabay_api_keys: "k" }))).toBe("pixabay");
  });

  it("auto-resolves from key presence when no explicit source is set", () => {
    expect(effectiveVideoSource("", cfg({ pixabay_api_keys: "k" }))).toBe("pixabay");
  });

  it("never falls back to the paid ofox source", () => {
    expect(effectiveVideoSource("pexels", cfg({ ofox_api_key: "sk-of-x" }))).toBe("pexels");
  });

  it("keeps ungated sources untouched", () => {
    expect(effectiveVideoSource("wavespeed", cfg())).toBe("wavespeed");
  });
});

describe("videoSourceBadgeFrom", () => {
  const badgeCfg = (
    over: Partial<Pick<EngineConfigView, "video_source" | "pexels_api_keys" | "pixabay_api_keys" | "coverr_api_keys" | "ofox_api_key">> = {},
  ) =>
    ({
      video_source: "pexels",
      pexels_api_keys: "",
      pixabay_api_keys: "",
      coverr_api_keys: "",
      ofox_api_key: "",
      ...over,
    }) as EngineConfigView;

  it("passes a keyed source without an action", () => {
    const b = videoSourceBadgeFrom(badgeCfg({ video_source: "pixabay", pixabay_api_keys: "k" }));
    expect(b.ok).toBe(true);
    expect(b.action).toBeUndefined();
  });

  it("fails a keyless source and offers the configured alternative as a one-click action", () => {
    const b = videoSourceBadgeFrom(badgeCfg({ video_source: "pexels", pixabay_api_keys: "k" }));
    expect(b.ok).toBe(false);
    expect(b.hint).toContain("Pixabay, which is configured");
    expect(b.action).toEqual({ source: "pixabay" });
  });

  it("points at a free key when no alternative is configured either", () => {
    const b = videoSourceBadgeFrom(badgeCfg());
    expect(b.ok).toBe(false);
    expect(b.hint).toContain("add a free Pixabay or Coverr key");
    expect(b.action).toBeUndefined();
  });

  it("passes ungated sources (AI generation, local)", () => {
    const b = videoSourceBadgeFrom(badgeCfg({ video_source: "wavespeed" }));
    expect(b.ok).toBe(true);
  });
});

describe("safetySettingsFrom", () => {
  it("defaults to on + warn with sane thresholds", () => {
    const s = safetySettingsFrom(undefined);
    expect(s.similarity).toEqual({
      enabled: true,
      mode: "warn",
      maxOverlapPct: 35,
      windowSize: 20,
    });
    expect(s.grounding_auto_risky).toBe(true);
  });

  it("applies user overrides and clamps numbers to sane ranges", () => {
    const s = safetySettingsFrom({
      similarity: { enabled: false, mode: "block", maxOverlapPct: 999, windowSize: 1 },
      grounding_auto_risky: false,
    });
    expect(s.similarity.enabled).toBe(false);
    expect(s.similarity.mode).toBe("block");
    expect(s.similarity.maxOverlapPct).toBe(100);
    expect(s.similarity.windowSize).toBe(3);
    expect(s.grounding_auto_risky).toBe(false);
  });

  it("is tolerant of garbage blobs (never throws, never disables by accident)", () => {
    const s = safetySettingsFrom({ similarity: "oops", grounding_auto_risky: "yes" });
    expect(s.similarity.enabled).toBe(true);
    expect(s.similarity.mode).toBe("warn");
    expect(s.grounding_auto_risky).toBe(true);
  });

  it("defaults the visual-repeat threshold and clamps overrides to 0–100", () => {
    expect(safetySettingsFrom({}).visualRepeatPct).toBe(DEFAULT_VISUAL_REPEAT_PCT);
    expect(safetySettingsFrom({ visualRepeatPct: 250 }).visualRepeatPct).toBe(100);
    expect(safetySettingsFrom({ visualRepeatPct: -5 }).visualRepeatPct).toBe(0);
    expect(safetySettingsFrom({ visualRepeatPct: "oops" }).visualRepeatPct).toBe(DEFAULT_VISUAL_REPEAT_PCT);
  });
});

describe("socialPlatformFrom", () => {
  it("defaults to tiktok when unset or invalid", () => {
    expect(socialPlatformFrom({})).toBe("tiktok");
    expect(socialPlatformFrom({ social_platform: "myspace" })).toBe("tiktok");
    expect(socialPlatformFrom(undefined)).toBe("tiktok");
  });

  it("returns a valid platform override", () => {
    expect(socialPlatformFrom({ social_platform: "youtube_shorts" })).toBe("youtube_shorts");
    expect(socialPlatformFrom({ social_platform: "instagram_reels" })).toBe("instagram_reels");
  });
});

describe("scriptFusionEnabled", () => {
  it("defaults ON; an explicit false opts out; garbage falls back to the default", () => {
    expect(scriptFusionEnabled({})).toBe(true);
    expect(scriptFusionEnabled(undefined)).toBe(true);
    expect(scriptFusionEnabled({ script_fusion: false })).toBe(false);
    expect(scriptFusionEnabled({ script_fusion: true })).toBe(true);
    expect(scriptFusionEnabled({ script_fusion: "yes" })).toBe(SCRIPT_FUSION_DEFAULT);
  });
});
