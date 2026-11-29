// OFox model presets: a preset is the atomic unit of {model, duration
// bounds, resolution}. The engine's config exposes them as independent keys,
// but they must never drift apart — e.g. MiniMax H3 Max rejects 4s clips
// (its range starts at 5s), so switching the model without switching the
// bounds creates guaranteed-failed paid tasks. Settings only ever writes
// whole presets.

export interface OfoxModelPreset {
  id: string;
  label: string;
  /** Exact model id sent as ofox_text_to_video_model. */
  model: string;
  minDuration: number;
  maxDuration: number;
  resolution: string;
  /** Approx $/second of generated video at the preset resolution — powers
   *  the pre-submit cost estimate. Measured from ofox.ai's catalog with the
   *  date recorded; promo prices move. */
  usdPerSecond: number;
  pricedAt: string;
}

// Measured 2026-11-28 from ofox.ai model catalog (live promo rates):
// fast $2.31/1M tokens (−30%), h3-max $0.05/s, flash $4.3/1M tokens.
// 720p portrait ≈ 21.6k tokens/s → fast ≈ $0.0499/s.
export const OFOX_MODEL_PRESETS: OfoxModelPreset[] = [
  {
    id: "seedance-2.0-fast",
    label: "Seedance 2.0 Fast · 720p",
    model: "bytedance/seedance-2.0-fast",
    minDuration: 4,
    maxDuration: 15,
    resolution: "720p",
    usdPerSecond: 0.0499,
    pricedAt: "2026-11-28",
  },
  {
    id: "seedance-2.5-flash",
    label: "Seedance 2.5 Flash · 720p",
    model: "bytedance/seedance-2.5-flash",
    minDuration: 4,
    maxDuration: 15,
    resolution: "720p",
    usdPerSecond: 0.0929,
    pricedAt: "2026-11-28",
  },
  {
    id: "minimax-h3-max",
    label: "MiniMax H3 Max · 768p",
    model: "minimax/hailuo-3-max",
    minDuration: 5,
    maxDuration: 15,
    resolution: "768p",
    usdPerSecond: 0.05,
    pricedAt: "2026-11-28",
  },
];

export const OFOX_DEFAULT_PRESET_ID = OFOX_MODEL_PRESETS[0].id;

export function findOfoxPreset(id: string | undefined): OfoxModelPreset {
  return (
    OFOX_MODEL_PRESETS.find((p) => p.id === id) ??
    OFOX_MODEL_PRESETS[0] // unknown id → default, never a dead value
  );
}

/** The config.toml keys a preset owns — written together, never apart. */
export function ofoxPresetPatch(preset: OfoxModelPreset): {
  ofox_text_to_video_model: string;
  ofox_min_duration: number;
  ofox_max_duration: number;
  ofox_resolution: string;
} {
  return {
    ofox_text_to_video_model: preset.model,
    ofox_min_duration: preset.minDuration,
    ofox_max_duration: preset.maxDuration,
    ofox_resolution: preset.resolution,
  };
}

/** Reverse-map a live config back to a preset id (for the settings UI). */
export function ofoxPresetIdFromConfig(model: string | undefined): string {
  const match = OFOX_MODEL_PRESETS.find((p) => p.model === model?.trim());
  return match?.id ?? OFOX_DEFAULT_PRESET_ID;
}
