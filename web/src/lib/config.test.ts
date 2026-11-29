import { describe, expect, it } from "vitest";
import { sourceKeyStatusFrom } from "./config";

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
