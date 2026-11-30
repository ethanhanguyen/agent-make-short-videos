// Read/write the MPT engine's config.toml plus our own webui.json (settings
// that MPT itself does not consume). Only essential keys are exposed; a
// rewrite preserves every other key/value read from the live file.
//
// Layout note: older engine versions (e.g. v1.3.11) keep most settings inside
// the [app] section; newer ones put them top-level. We locate each key
// wherever it currently lives and write it back in place, so both layouts
// round-trip safely. Comments in config.toml are lost on write — acceptable.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "smol-toml";
import { ENGINE_DIR } from "./mpt";
import { OFOX_MODEL_PRESETS } from "./ofox";
import {
  DEFAULT_MAX_OVERLAP_PCT,
  DEFAULT_VISUAL_REPEAT_PCT,
  DEFAULT_WINDOW_SIZE,
  DEFAULT_VIDEO_SOURCE,
  SCRIPT_FUSION_DEFAULT,
  SOCIAL_PLATFORMS,
  SOCIAL_PLATFORM_DEFAULT,
  SOURCE_LABELS,
  STOCK_SOURCE_PREFERENCE,
} from "./constants";

const configTomlPath = path.resolve(ENGINE_DIR, "config.toml");
const webuiJsonPath = path.resolve(ENGINE_DIR, "webui.json");

type Toml = Record<string, unknown>;

/** Providers we expose in settings, and the config.toml keys each one uses. */
export const LLM_PROVIDERS = [
  { id: "openai", label: "OpenAI / Vercel AI Gateway (OpenAI-compatible)", key: "openai_api_key", base_url: "openai_base_url", model: "openai_model_name" },
  { id: "openrouter", label: "OpenRouter", key: "openrouter_api_key", base_url: "openrouter_base_url", model: "openrouter_model_name" },
  { id: "deepseek", label: "DeepSeek", key: "deepseek_api_key", base_url: "deepseek_base_url", model: "deepseek_model_name" },
  { id: "moonshot", label: "Moonshot Kimi", key: "moonshot_api_key", base_url: "moonshot_base_url", model: "moonshot_model_name" },
  { id: "gemini", label: "Google Gemini", key: "gemini_api_key", base_url: null, model: "gemini_model_name" },
] as const;

/** Keys we manage, with their TOML location resolved on read. */
const MANAGED_KEYS = [
  "llm_provider",
  "openai_api_key", "openai_base_url", "openai_model_name",
  "openrouter_api_key", "openrouter_base_url", "openrouter_model_name",
  "deepseek_api_key", "deepseek_base_url", "deepseek_model_name",
  "moonshot_api_key", "moonshot_base_url", "moonshot_model_name",
  "gemini_api_key", "gemini_model_name",
  "video_source", "pexels_api_keys", "pixabay_api_keys", "coverr_api_keys",
  "subtitle_provider", "video_codec",
  "ofox_api_key", "ofox_text_to_video_model", "ofox_min_duration",
  "ofox_max_duration", "ofox_resolution",
] as const;

type ManagedKey = (typeof MANAGED_KEYS)[number];

/**
 * Locate a key: top-level first, then inside the [app] section (older engine
 * layout). Returns { container, index } so writes go back to the same place.
 */
function locate(cfg: Toml, key: string): { container: Toml } {
  if (key in cfg) return { container: cfg };
  const app = cfg.app;
  if (app && typeof app === "object" && key in (app as Toml)) {
    return { container: app as Toml };
  }
  return { container: cfg }; // not present → write top-level (modern layout)
}

function getRaw(cfg: Toml, key: string): unknown {
  const { container } = locate(cfg, key);
  return container[key];
}

function setRaw(cfg: Toml, key: string, value: unknown): void {
  const { container } = locate(cfg, key);
  container[key] = value;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function keysToString(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join(", ");
  return typeof v === "string" ? v : "";
}

function strToKeys(v: string): string[] {
  return v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface EngineConfigView {
  llm_provider: string;
  providerValues: Record<string, Record<string, string>>;
  /** Effective material source — always usable (keyed or ungated). When the
   *  explicit video_source is gated with no key, this is the auto-fallen-back
   *  keyed source instead of a value that can never work. */
  video_source: string;
  /** False when video_source was resolved from key presence (auto mode) —
   *  the create form stays on "auto" so later key additions are followed. */
  video_source_explicit: boolean;
  /** True when the explicit video_source is gated but unkeyed and the
   *  effective source fell back to a keyed one. */
  video_source_fallback?: boolean;
  /** The raw config.toml video_source, when it differs from the effective one. */
  video_source_requested?: string;
  pexels_api_keys: string;
  pixabay_api_keys: string;
  coverr_api_keys: string;
  subtitle_provider: string;
  video_codec: string;
  ofox_api_key: string;
  ofox_text_to_video_model: string;
  ofox_min_duration: number;
  ofox_max_duration: number;
  ofox_resolution: string;
}

export async function readEngineConfig(): Promise<EngineConfigView> {
  const raw = await readFile(configTomlPath, "utf8");
  const cfg = parse(raw) as Toml;
  const s = (k: ManagedKey) => asString(getRaw(cfg, k));
  const pexels_api_keys = keysToString(getRaw(cfg, "pexels_api_keys"));
  const pixabay_api_keys = keysToString(getRaw(cfg, "pixabay_api_keys"));
  const coverr_api_keys = keysToString(getRaw(cfg, "coverr_api_keys"));
  const ofox_api_key = s("ofox_api_key");
  const explicitSource = s("video_source");
  const effectiveSource = effectiveVideoSource(explicitSource, {
    pexels_api_keys, pixabay_api_keys, coverr_api_keys, ofox_api_key,
  });
  return {
    llm_provider: s("llm_provider") || "openai",
    providerValues: Object.fromEntries(
      LLM_PROVIDERS.map((p) => [
        p.id,
        Object.fromEntries(
          [p.key, ...(p.base_url ? [p.base_url] : []), ...(p.model ? [p.model] : [])].map(
            (k) => [k, asString(getRaw(cfg, k))],
          ),
        ),
      ]),
    ),
    video_source: effectiveSource,
    video_source_explicit: explicitSource.length > 0,
    ...(explicitSource && effectiveSource !== explicitSource
      ? { video_source_fallback: true, video_source_requested: explicitSource }
      : {}),
    pexels_api_keys,
    pixabay_api_keys,
    coverr_api_keys,
    subtitle_provider: s("subtitle_provider") || "edge",
    video_codec: s("video_codec") || "libx264",
    ofox_api_key,
    ofox_text_to_video_model: s("ofox_text_to_video_model") || OFOX_MODEL_PRESETS[0].model,
    ofox_min_duration: Number(getRaw(cfg, "ofox_min_duration")) || OFOX_MODEL_PRESETS[0].minDuration,
    ofox_max_duration: Number(getRaw(cfg, "ofox_max_duration")) || OFOX_MODEL_PRESETS[0].maxDuration,
    ofox_resolution: s("ofox_resolution") || OFOX_MODEL_PRESETS[0].resolution,
  };
}

export interface EngineConfigPatch {
  llm_provider?: string;
  /** key → value for the selected provider only; unlisted providers untouched */
  providerValues?: Record<string, string>;
  video_source?: string;
  pexels_api_keys?: string;
  pixabay_api_keys?: string;
  coverr_api_keys?: string;
  subtitle_provider?: string;
  video_codec?: string;
  /** OFox AI generation source. The model/bounds/resolution trio is written
   *  as a whole preset (see ofoxPresetPatch) — never independently. */
  ofox_api_key?: string;
  ofox_text_to_video_model?: string;
  ofox_min_duration?: number;
  ofox_max_duration?: number;
  ofox_resolution?: string;
}

export async function writeEngineConfig(patch: EngineConfigPatch): Promise<void> {
  const raw = await readFile(configTomlPath, "utf8");
  const cfg = parse(raw) as Toml;

  if (patch.llm_provider !== undefined) setRaw(cfg, "llm_provider", patch.llm_provider);
  if (patch.providerValues) {
    const selected = patch.llm_provider ?? asString(getRaw(cfg, "llm_provider"));
    const p = LLM_PROVIDERS.find((x) => x.id === selected);
    const keys = p
      ? [p.key, ...(p.base_url ? [p.base_url] : []), ...(p.model ? [p.model] : [])]
      : Object.keys(patch.providerValues);
    for (const k of keys) {
      if (patch.providerValues[k] !== undefined) setRaw(cfg, k, patch.providerValues[k]);
    }
  }
  if (patch.video_source !== undefined) setRaw(cfg, "video_source", patch.video_source);
  if (patch.pexels_api_keys !== undefined)
    setRaw(cfg, "pexels_api_keys", strToKeys(patch.pexels_api_keys));
  if (patch.pixabay_api_keys !== undefined)
    setRaw(cfg, "pixabay_api_keys", strToKeys(patch.pixabay_api_keys));
  if (patch.coverr_api_keys !== undefined)
    setRaw(cfg, "coverr_api_keys", strToKeys(patch.coverr_api_keys));
  if (patch.subtitle_provider !== undefined)
    setRaw(cfg, "subtitle_provider", patch.subtitle_provider);
  if (patch.video_codec !== undefined) setRaw(cfg, "video_codec", patch.video_codec);
  if (patch.ofox_api_key !== undefined) setRaw(cfg, "ofox_api_key", patch.ofox_api_key);
  if (patch.ofox_text_to_video_model !== undefined)
    setRaw(cfg, "ofox_text_to_video_model", patch.ofox_text_to_video_model);
  if (patch.ofox_min_duration !== undefined) setRaw(cfg, "ofox_min_duration", patch.ofox_min_duration);
  if (patch.ofox_max_duration !== undefined) setRaw(cfg, "ofox_max_duration", patch.ofox_max_duration);
  if (patch.ofox_resolution !== undefined) setRaw(cfg, "ofox_resolution", patch.ofox_resolution);

  await writeFile(configTomlPath, stringify(cfg), "utf8");
}

// ── Monetization-safety settings (all user-adjustable, defaulted here) ──────

/** Channel-similarity preflight knobs. Defaults are the product decision:
 *  ON and warn-only — the check never surprises-blocks until the user opts
 *  into blocking. */
export interface SimilaritySettings {
  enabled: boolean;
  mode: "warn" | "block";
  maxOverlapPct: number;
  windowSize: number;
}

export interface SafetySettings {
  similarity: SimilaritySettings;
  /** Auto-enable research grounding when the topic classifier flags a risky
   *  domain (health/crime/money/danger/conflict). */
  grounding_auto_risky: boolean;
  /** Channel visual-repetition threshold (footage terms). Warn-only — the
   *  visual half of the template-farm tell, surfaced in the submit preflight.
   *  Window size is shared with `similarity.windowSize`. */
  visualRepeatPct: number;
}

/** Merge user overrides over defaults — tolerant of partial/partially-old
 *  webui.json blobs. Numbers are clamped to sane ranges. */
export function safetySettingsFrom(raw: unknown): SafetySettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const sim = (o.similarity ?? {}) as Record<string, unknown>;
  const mode = sim.mode === "block" ? "block" : "warn";
  const maxOverlap = Number(sim.maxOverlapPct);
  const windowSize = Number(sim.windowSize);
  return {
    similarity: {
      enabled: sim.enabled !== false,
      mode,
      maxOverlapPct: Number.isFinite(maxOverlap)
        ? Math.min(Math.max(Math.round(maxOverlap), 5), 100)
        : DEFAULT_MAX_OVERLAP_PCT,
      windowSize: Number.isFinite(windowSize)
        ? Math.min(Math.max(Math.round(windowSize), 3), 100)
        : DEFAULT_WINDOW_SIZE,
    },
    grounding_auto_risky: o.grounding_auto_risky !== false,
    visualRepeatPct: Number.isFinite(Number(o.visualRepeatPct))
      ? Math.min(Math.max(Math.round(Number(o.visualRepeatPct)), 0), 100)
      : DEFAULT_VISUAL_REPEAT_PCT,
  };
}

/** Social-metadata platform default. The request can still override per call;
 *  this is what the TaskCard's on-demand generation uses when it doesn't. */
export function socialPlatformFrom(raw: unknown): string {
  const o = (raw ?? {}) as Record<string, unknown>;
  const p = String(o.social_platform ?? "");
  return (SOCIAL_PLATFORMS as readonly string[]).includes(p) ? p : SOCIAL_PLATFORM_DEFAULT;
}

/** Fused script generation toggle: default on (SCRIPT_FUSION_DEFAULT), a
 *  `script_fusion: false` in webui.json opts back into the engine's
 *  two-call path. */
export function scriptFusionEnabled(raw: unknown): boolean {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.script_fusion === undefined) return SCRIPT_FUSION_DEFAULT;
  return o.script_fusion !== false;
}

/** webui.json: settings only our routes consume (MPT ignores this file). */
export interface WebUiSettings {
  serper_api_key: string;
  /** Channel persona (scriptSafety W1) — structured profile or the legacy
   *  v1 freeform string. Empty = feature off. */
  persona?: unknown;
  /** Monetization-safety knobs (similarity preflight, auto-grounding). */
  safety?: unknown;
  /** Default platform for social metadata (TaskCard on-demand generation). */
  social_platform?: string;
  /** Fused script+terms+titles generation toggle (default on). */
  script_fusion?: boolean;
}

export async function readWebUiSettings(): Promise<WebUiSettings> {
  try {
    const raw = await readFile(webuiJsonPath, "utf8");
    return { persona: "", safety: {}, ...((JSON.parse(raw) as WebUiSettings) ?? {}) };
  } catch {
    return { serper_api_key: "", persona: "", safety: {} };
  }
}

export async function writeWebUiSettings(patch: Partial<WebUiSettings>): Promise<WebUiSettings> {
  const current = await readWebUiSettings();
  const next = { ...current, ...patch };
  await writeFile(webuiJsonPath, JSON.stringify(next, null, 2), "utf8");
  return next;
}

/**
 * Resolve the active LLM endpoint from config.toml so our own LLM calls
 * (topic enhancer, research grounding) reuse the exact provider MPT uses.
 * Mirrors the agent-foundation pattern: model id + optional base_url over the
 * OpenAI-compatible protocol.
 */
export interface LlmEndpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
}

const PROVIDER_DEFAULT_BASES: Record<string, string | null> = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com/v1",
  moonshot: "https://api.moonshot.cn/v1",
  gemini: null, // native protocol, not OpenAI-compatible — unsupported for our helpers
};

export async function resolveLlmEndpoint(): Promise<LlmEndpoint | null> {
  try {
    const raw = await readFile(configTomlPath, "utf8");
    const cfg = parse(raw) as Toml;
    const provider = asString(getRaw(cfg, "llm_provider"), "openai");
    const p = LLM_PROVIDERS.find((x) => x.id === provider);
    if (!p) return null;
    const key = asString(getRaw(cfg, p.key));
    const model = p.model ? asString(getRaw(cfg, p.model)) : "";
    const baseUrl =
      (p.base_url ? asString(getRaw(cfg, p.base_url)) : "") ||
      PROVIDER_DEFAULT_BASES[provider] ||
      "";
    if (!key || !baseUrl) return null;
    if (provider === "openai" && !model) return null; // gateway mode needs an explicit model id
    return { baseUrl, apiKey: key, model: model || "default" };
  } catch {
    return null;
  }
}

/**
 * Key status for a material source — the single source of truth consumed by
 * the submit preflight, the footage probe, and the settings badges, so all
 * three can never disagree about which source is usable.
 */
export interface SourceKeyStatus {
  ok: boolean;
  /** False only for the three stock sources the UI offers (others ungated). */
  gated: boolean;
  keyPresent: boolean;
  /** First configured alternative stock source, if any. */
  alternative: string | null;
}

const SOURCE_KEY_FIELDS = {
  pexels: "pexels_api_keys",
  pixabay: "pixabay_api_keys",
  coverr: "coverr_api_keys",
  ofox: "ofox_api_key",
} as const;

type GatedSource = keyof typeof SOURCE_KEY_FIELDS;
type GatedKeyField = (typeof SOURCE_KEY_FIELDS)[GatedSource];

/** Pure core — tests drive it without touching config.toml. */
export function sourceKeyStatusFrom(
  cfg: Pick<EngineConfigView, GatedKeyField>,
  source: string,
): SourceKeyStatus {
  const field = SOURCE_KEY_FIELDS[source as GatedSource];
  if (!field) return { ok: true, gated: false, keyPresent: false, alternative: null };
  const keyPresent = ((cfg[field] as string | undefined) ?? "").trim().length > 0;
  const alternative =
    (Object.keys(SOURCE_KEY_FIELDS) as GatedSource[]).find(
      (s) => s !== source && ((cfg[SOURCE_KEY_FIELDS[s]] as string | undefined) ?? "").trim().length > 0,
    ) ?? null;
  return { ok: keyPresent, gated: true, keyPresent, alternative };
}

export async function sourceKeyStatus(source: string): Promise<SourceKeyStatus> {
  return sourceKeyStatusFrom(await readEngineConfig(), source);
}

/** The config.toml key field a source is gated on (undefined = ungated).
 *  Note the naming asymmetry: stock sources use plural arrays, ofox uses a
 *  singular string — always resolve through this map, never by template. */
export function sourceKeyField(source: string): string | undefined {
  return SOURCE_KEY_FIELDS[source as GatedSource];
}

/**
 * First stock source with a key, in preference order (constants:
 * STOCK_SOURCE_PREFERENCE). Pure. Paid sources (ofox) are NEVER
 * auto-selected — cost decisions must stay opt-in. Returns null when
 * nothing is keyed; callers fall back to DEFAULT_VIDEO_SOURCE.
 */
export function resolveDefaultSource(
  cfg: Pick<EngineConfigView, GatedKeyField>,
): string | null {
  for (const source of STOCK_SOURCE_PREFERENCE) {
    const field = SOURCE_KEY_FIELDS[source];
    if (((cfg[field] as string | undefined) ?? "").trim().length > 0) return source;
  }
  return null;
}

/**
 * The material source everything downstream should actually use. Pure.
 * An explicit source whose key is missing is unusable — badges, probes and
 * renders would all target a dead source — so it falls back to the first
 * keyed stock source. resolveDefaultSource never returns ofox, so paid
 * auto-selection stays impossible. With nothing keyed at all, the explicit
 * value is kept and the badge reports it honestly.
 */
export function effectiveVideoSource(
  explicitSource: string,
  keyed: Pick<EngineConfigView, GatedKeyField>,
): string {
  if (!explicitSource) return resolveDefaultSource(keyed) ?? DEFAULT_VIDEO_SOURCE;
  const field = SOURCE_KEY_FIELDS[explicitSource as GatedSource];
  if (!field) return explicitSource; // ungated source — always usable
  const present = ((keyed[field] as string | undefined) ?? "").trim().length > 0;
  if (present) return explicitSource;
  return resolveDefaultSource(keyed) ?? explicitSource;
}

/** Shape of the health/config badges consumed by the create page banner. */
export interface ConfigBadge {
  name: string;
  ok: boolean;
  hint: string;
  /** One-click fix target: a configured alternative source. Absent when the
   *  fix requires the settings page (adding a key). */
  action?: { source: string };
}

/**
 * Pure core for the video-source badge — configBadges drives it, tests verify
 * it without touching config.toml. Reads the (already resolved) video_source
 * and turns sourceKeyStatusFrom into user-facing hint + optional action.
 */
export function videoSourceBadgeFrom(cfg: EngineConfigView): ConfigBadge {
  const status = sourceKeyStatusFrom(cfg, cfg.video_source);
  if (!status.gated) {
    return { name: "Video material source", ok: true, hint: `source "${cfg.video_source}" (ungated)` };
  }
  if (status.keyPresent) {
    const fallbackNote =
      cfg.video_source_fallback && cfg.video_source_requested
        ? ` (config asks for "${cfg.video_source_requested}", which has no key)`
        : "";
    return {
      name: "Video material source",
      ok: true,
      hint: `source "${cfg.video_source}" key configured${fallbackNote}`,
    };
  }
  const alt = status.alternative;
  return {
    name: "Video material source",
    ok: false,
    hint: `source "${cfg.video_source}" needs its API key in settings${
      alt
        ? ` — or switch to ${SOURCE_LABELS[alt] ?? alt}, which is configured`
        : " — add a free Pixabay or Coverr key"
    }`,
    ...(alt ? { action: { source: alt } } : {}),
  };
}

/** Settings-driven validation used for health/preflight badges. */
export async function configBadges(): Promise<ConfigBadge[]> {
  const cfg = await readEngineConfig();
  const llmEndpoint = await resolveLlmEndpoint();
  return [
    {
      name: "LLM provider",
      ok: llmEndpoint !== null,
      hint: `provider "${cfg.llm_provider}" needs API key${cfg.llm_provider === "openai" ? " + model id (e.g. openai/zai/glm-5.3-flash via Vercel gateway)" : ""}`,
    },
    videoSourceBadgeFrom(cfg),
    {
      name: "Voiceover (Edge TTS)",
      ok: true,
      hint: "free, no API key required",
    },
  ];
}
