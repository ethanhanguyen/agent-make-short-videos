import { describe, expect, it } from "vitest";
import {
  findOfoxPreset,
  OFOX_DEFAULT_PRESET_ID,
  OFOX_MODEL_PRESETS,
  ofoxPresetIdFromConfig,
  ofoxPresetPatch,
} from "./ofox";

describe("OFOX_MODEL_PRESETS", () => {
  it("contains exactly the three supported presets with unique models", () => {
    expect(OFOX_MODEL_PRESETS.map((p) => p.id)).toEqual([
      "seedance-2.0-fast",
      "seedance-2.5-flash",
      "minimax-h3-max",
    ]);
    expect(new Set(OFOX_MODEL_PRESETS.map((p) => p.model)).size).toBe(3);
  });

  it("keeps every preset inside the engine-validated parameter space", () => {
    for (const p of OFOX_MODEL_PRESETS) {
      expect(p.minDuration).toBeGreaterThanOrEqual(1);
      expect(p.maxDuration).toBeGreaterThanOrEqual(p.minDuration);
      expect(p.resolution).toMatch(/^[0-9]+p$/);
      expect(p.usdPerSecond).toBeGreaterThan(0);
    }
  });

  it("H3 Max's bounds start at 5s (its API rejects 4s clips)", () => {
    const h3 = findOfoxPreset("minimax-h3-max");
    expect(h3.minDuration).toBe(5);
    expect(h3.model).toBe("minimax/hailuo-3-max");
    expect(h3.resolution).toBe("768p");
  });
});

describe("findOfoxPreset", () => {
  it("falls back to the default preset for unknown or missing ids (no dead value)", () => {
    expect(findOfoxPreset("bogus").id).toBe(OFOX_DEFAULT_PRESET_ID);
    expect(findOfoxPreset(undefined).id).toBe(OFOX_DEFAULT_PRESET_ID);
    expect(findOfoxPreset("seedance-2.5-flash").model).toBe("bytedance/seedance-2.5-flash");
  });
});

describe("ofoxPresetPatch", () => {
  it("writes model, bounds and resolution as one atomic set", () => {
    const patch = ofoxPresetPatch(findOfoxPreset("minimax-h3-max"));
    expect(patch).toEqual({
      ofox_text_to_video_model: "minimax/hailuo-3-max",
      ofox_min_duration: 5,
      ofox_max_duration: 15,
      ofox_resolution: "768p",
    });
  });
});

describe("ofoxPresetIdFromConfig", () => {
  it("maps live config models back to preset ids", () => {
    expect(ofoxPresetIdFromConfig("bytedance/seedance-2.0-fast")).toBe("seedance-2.0-fast");
    expect(ofoxPresetIdFromConfig(" bytedance/seedance-2.5-flash ")).toBe("seedance-2.5-flash");
  });

  it("falls back to the default preset for unknown/empty models", () => {
    expect(ofoxPresetIdFromConfig("")).toBe(OFOX_DEFAULT_PRESET_ID);
    expect(ofoxPresetIdFromConfig("made-up/model")).toBe(OFOX_DEFAULT_PRESET_ID);
  });
});
