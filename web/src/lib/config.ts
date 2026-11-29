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
import { MATERIAL_SOURCES, sourceKeysConfigured } from "./sources";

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

/** Keys we manage, with their TOML location resolved on read. Material-source
 *  keys come from the registry (lib/sources.ts) so the two lists can't drift. */
const MANAGED_KEYS = [
  "llm_provider",
  "openai_api_key", "openai_base_url", "openai_model_name",
  "openrouter_api_key", "openrouter_base_url", "openrouter_model_name",
  "deepseek_api_key", "deepseek_base_url", "deepseek_model_name",
  "moonshot_api_key", "moonshot_base_url", "moonshot_model_name",
  "gemini_api_key", "gemini_model_name",
  "video_source",
  "subtitle_provider", "video_codec",
  ...new Set(MATERIAL_SOURCES.flatMap((s) => s.requiredKeys)),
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
  video_source: string;
  /** Every registry-managed source key, read from config.toml (comma-joined
   *  for array keys). Drives the settings form and the validation badges. */
  sourceKeys: Record<string, string>;
  subtitle_provider: string;
  video_codec: string;
}

export async function readEngineConfig(): Promise<EngineConfigView> {
  const raw = await readFile(configTomlPath, "utf8");
  const cfg = parse(raw) as Toml;
  const s = (k: ManagedKey) => asString(getRaw(cfg, k));
  const sourceKeyNames = [...new Set(MATERIAL_SOURCES.flatMap((p) => p.requiredKeys))];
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
    video_source: s("video_source") || "pexels",
    sourceKeys: Object.fromEntries(sourceKeyNames.map((k) => [k, keysToString(getRaw(cfg, k))])),
    subtitle_provider: s("subtitle_provider") || "edge",
    video_codec: s("video_codec") || "libx264",
  };
}

export interface EngineConfigPatch {
  llm_provider?: string;
  /** key → value for the selected provider only; unlisted providers untouched */
  providerValues?: Record<string, string>;
  video_source?: string;
  /** source config key → raw string (comma-separated for array keys) */
  sourceKeys?: Record<string, string>;
  subtitle_provider?: string;
  video_codec?: string;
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
  // Array keys (comma-separated in the UI) are written back as real TOML
  // arrays so key rotation keeps working engine-side.
  if (patch.sourceKeys) {
    const arrayKeys = new Set(
      MATERIAL_SOURCES.flatMap((p) => p.requiredKeys).filter((k) => k.endsWith("_api_keys")),
    );
    for (const [key, value] of Object.entries(patch.sourceKeys)) {
      if (value === undefined) continue;
      setRaw(cfg, key, arrayKeys.has(key) ? strToKeys(value) : value);
    }
  }
  if (patch.subtitle_provider !== undefined)
    setRaw(cfg, "subtitle_provider", patch.subtitle_provider);
  if (patch.video_codec !== undefined) setRaw(cfg, "video_codec", patch.video_codec);

  await writeFile(configTomlPath, stringify(cfg), "utf8");
}

/** webui.json: settings only our routes consume (MPT ignores this file). */
export interface WebUiSettings {
  serper_api_key: string;
}

export async function readWebUiSettings(): Promise<WebUiSettings> {
  try {
    const raw = await readFile(webuiJsonPath, "utf8");
    return JSON.parse(raw) as WebUiSettings;
  } catch {
    return { serper_api_key: "" };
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

/** Settings-driven validation used for health/preflight badges. */
export async function configBadges(): Promise<
  { name: string; ok: boolean; hint: string }[]
> {
  const cfg = await readEngineConfig();
  const llmEndpoint = await resolveLlmEndpoint();
  const configured = sourceKeysConfigured(cfg.video_source, cfg.sourceKeys);
  const source = MATERIAL_SOURCES.find((s) => s.id === cfg.video_source);
  return [
    {
      name: "LLM provider",
      ok: llmEndpoint !== null,
      hint: `provider "${cfg.llm_provider}" needs API key${cfg.llm_provider === "openai" ? " + model id (e.g. openai/zai/glm-5.3-flash via Vercel gateway)" : ""}`,
    },
    {
      name: "Video material source",
      ok: configured,
      hint: !source
        ? `unknown source "${cfg.video_source}"`
        : source.kind === "local"
          ? "upload clips on the Create page"
          : source.requiredKeys
              .filter((k) => !(cfg.sourceKeys[k] ?? "").trim())
              .map((k) => `set "${k}" in settings`)
              .join(", ") || source.hint,
    },
    {
      name: "Voiceover (Edge TTS)",
      ok: true,
      hint: "free, no API key required",
    },
  ];
}
