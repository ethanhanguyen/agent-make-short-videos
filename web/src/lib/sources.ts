// Registry of video material sources. Single source of truth for the create
// page, the settings page, the generate-route allowlist, config validation and
// cost defaults — no per-source if-chains anywhere else.
//
// Engine parity: the full supported set is app/services/task.py:108
// `_SUPPORTED_VIDEO_SOURCES`. Sources that need an interactive OAuth flow
// (codex_image → chatgpt_oauth, loomloom → confirmed quote) are deliberately
// not exposed; everything else mirrors the engine's own config-key reads:
//   - aigei:              app/services/aigei.py            aigei_api_key
//   - wavespeed:          app/services/material.py:903     wavespeed_api_keys
//   - volcengine_seedance: volcengine_seedance.py:90       volcengine_seedance_api_key
//   - openai_image:       app/services/material.py:1723    openai_image_api_keys
//                         (+ openai_image_base_url, openai_image_model)
//   - muapi:              app/services/muapi.py:67         muapi_api_key
//   - ofox:               app/services/ofox.py:74          ofox_api_key
//   - metaso_minimax:     app/services/metaso_minimax.py   metaso_minimax_api_key
//   - useapi:             app/services/useapi.py:324       useapi_api_token
//   - infistar:           app/services/infistar_video.py:42 infistar_video_api_key
//   - jalapeno:           app/services/jalapeno_video.py:28 jalapeno_video_api_key

export interface MaterialSource {
  /** Engine `video_source` value (app/services/task.py:108). */
  id: string;
  label: string;
  kind: "stock" | "local" | "ai";
  /** config.toml keys that must be non-empty for the source to work. */
  requiredKeys: string[];
  /** Bills per generated clip/second — never offered as a default. */
  billable: boolean;
  hint: string;
}

export const MATERIAL_SOURCES: MaterialSource[] = [
  {
    id: "pexels",
    label: "Pexels (free stock)",
    kind: "stock",
    requiredKeys: ["pexels_api_keys"],
    billable: false,
    hint: "Best general-quality free stock. pexels.com/api",
  },
  {
    id: "pixabay",
    label: "Pixabay (free stock)",
    kind: "stock",
    requiredKeys: ["pixabay_api_keys"],
    billable: false,
    hint: "Backup when Pexels returns weak results. pixabay.com/api",
  },
  {
    id: "coverr",
    label: "Coverr (free stock)",
    kind: "stock",
    requiredKeys: ["coverr_api_keys"],
    billable: false,
    hint: "Third free option. coverr.co/developers",
  },
  {
    id: "local",
    label: "My clips (uploaded)",
    kind: "local",
    requiredKeys: [],
    billable: false,
    hint: "Upload your own clips (or pick from stock search) — no API key needed.",
  },
  {
    id: "aigei",
    label: "Aigei (stock)",
    kind: "stock",
    requiredKeys: ["aigei_api_key"],
    billable: false,
    hint: "爱给网 stock source; key required.",
  },
  {
    id: "wavespeed",
    label: "WaveSpeed AI (paid)",
    kind: "ai",
    requiredKeys: ["wavespeed_api_keys"],
    billable: true,
    hint: "Text-to-video per term; bills per second. wavespeed.ai",
  },
  {
    id: "volcengine_seedance",
    label: "Volcengine Seedance (paid)",
    kind: "ai",
    requiredKeys: ["volcengine_seedance_api_key"],
    billable: true,
    hint: "Volcengine Ark text-to-video; bills per second.",
  },
  {
    id: "openai_image",
    label: "OpenAI image → clip (paid)",
    kind: "ai",
    requiredKeys: ["openai_image_api_keys", "openai_image_base_url", "openai_image_model"],
    billable: true,
    hint: "Generates an image per term and animates it (slow zoom).",
  },
  {
    id: "muapi",
    label: "MuAPI (paid)",
    kind: "ai",
    requiredKeys: ["muapi_api_key"],
    billable: true,
    hint: "MuAPI model gateway; bills per generated clip.",
  },
  {
    id: "ofox",
    label: "OFox (paid)",
    kind: "ai",
    requiredKeys: ["ofox_api_key"],
    billable: true,
    hint: "OFox gateway /v1/videos; bills per generated clip.",
  },
  {
    id: "metaso_minimax",
    label: "Metaso MiniMax (paid)",
    kind: "ai",
    requiredKeys: ["metaso_minimax_api_key"],
    billable: true,
    hint: "秘塔 MiniMax text-to-video; bills per generated clip.",
  },
  {
    id: "useapi",
    label: "useapi.net (own subscription)",
    kind: "ai",
    requiredKeys: ["useapi_api_token"],
    billable: true,
    hint: "Runs on your Google AI / Kling / Dreamina account credits.",
  },
  {
    id: "infistar",
    label: "infinistar AI (paid)",
    kind: "ai",
    requiredKeys: ["infistar_video_api_key"],
    billable: true,
    hint: "infinistar.ai text-to-video; bills per generated clip.",
  },
  {
    id: "jalapeno",
    label: "Jalapeno Cloud (paid)",
    kind: "ai",
    requiredKeys: ["jalapeno_video_api_key"],
    billable: true,
    hint: "Jalapeno Cloud video generation; bills per generated clip.",
  },
];

/** Engine default (app/models/schema.py:131). */
export const DEFAULT_VIDEO_SOURCE = "pexels";

export function getSource(id: string): MaterialSource | undefined {
  return MATERIAL_SOURCES.find((s) => s.id === id);
}

/** True if the id is a source we expose AND the engine accepts. */
export function isSupportedSource(id: string): boolean {
  return getSource(id) !== undefined;
}

/** True when every required config key holds a non-empty value. `values` is
 *  a flat key→string map (comma-joined array keys as the settings page shows). */
export function sourceKeysConfigured(
  id: string,
  values: Record<string, string>,
): boolean {
  const source = getSource(id);
  if (!source) return false;
  return source.requiredKeys.every((key) => (values[key] ?? "").trim().length > 0);
}
