// Pure cost math — safe to import from client and server code.
// Prices live in web/data/pricing.json (editable in Settings); all $/unit.

export interface Pricing {
  llm_per_1m_tokens: Record<string, { input: number; output: number }>;
  video_sources_per_second: Record<string, number>;
  tts_per_1k_chars: Record<string, number>;
  serper_per_1k_queries: number;
}

export const DEFAULT_PRICING: Pricing = {
  // Editable in Settings — gateway prices vary; these are honest defaults.
  llm_per_1m_tokens: {
    "zai/glm-5.3-flash": { input: 0.2, output: 0.6 },
    default: { input: 0.5, output: 1.5 },
  },
  // Free stock/local sources are $0; AI-generation sources bill per second of
  // clip (estimates — editable in Settings; an unknown source yields a $0
  // estimate plus a warning note, never a silent cost).
  video_sources_per_second: {
    pexels: 0,
    pixabay: 0,
    coverr: 0,
    local: 0,
    aigei: 0,
    openai_image: 0.04,
    wavespeed: 0.06,
    ofox: 0.08,
    volcengine_seedance: 0.1,
    muapi: 0.1,
    metaso_minimax: 0.1,
    infistar: 0.08,
    jalapeno: 0.1,
    useapi: 0.05,
  },
  tts_per_1k_chars: {
    edge: 0,
    azure: 0.016,
    siliconflow: 0.02,
    elevenlabs: 0.1,
  },
  serper_per_1k_queries: 1.0,
};

export interface EstimateInput {
  video_source?: string;
  video_clip_duration?: number;
  paragraph_number?: number;
  video_count?: number;
  script_chars?: number; // 0/undefined = engine will write the script
  /** Preferred: measured narration seconds (language/pause/pace aware). */
  narration_seconds?: number;
  voice_provider?: string; // best-effort; "edge" default
}

export interface CostBreakdown {
  llm: number;
  materials: number;
  tts: number;
  total: number;
  notes: string[];
}

const CHARS_PER_WORD = 5.5;
const CHARS_PER_TOKEN = 4;
/** Rough spoken seconds per script paragraph when no narration estimate is
 *  available (engine-written scripts; ≈55 words at 2.6 words/s). */
const SECONDS_PER_PARAGRAPH_FALLBACK = 22;

function llmPrice(pricing: Pricing, model: string) {
  return (
    pricing.llm_per_1m_tokens[model] ?? pricing.llm_per_1m_tokens.default ?? { input: 0, output: 0 }
  );
}

/** Pre-flight cost estimate for a generation request. */
export function estimateTaskCost(
  input: EstimateInput,
  pricing: Pricing,
  model: string,
): CostBreakdown {
  const notes: string[] = [];
  const customScript = (input.script_chars ?? 0) > 0;

  // --- LLM (script + terms; engine-side, estimated from artifact sizes) ---
  let llm = 0;
  if (!customScript) {
    const outChars = 700 * (input.paragraph_number ?? 1); // narration length
    const inChars = 1500; // prompt + subject + scaffolding
    const p = llmPrice(pricing, model);
    llm += (inChars / CHARS_PER_TOKEN / 1e6) * p.input + (outChars / CHARS_PER_TOKEN / 1e6) * p.output;
  } else {
    notes.push("custom script — LLM only used for footage terms");
    const p = llmPrice(pricing, model);
    llm += (400 / CHARS_PER_TOKEN / 1e6) * p.input + (60 / CHARS_PER_TOKEN / 1e6) * p.output;
  }

  // --- Materials ---
  const seconds =
    input.narration_seconds ??
    SECONDS_PER_PARAGRAPH_FALLBACK * (input.paragraph_number ?? 1);
  const clips = Math.max(1, Math.ceil(seconds / (input.video_clip_duration ?? 4)));
  const perSecond = pricing.video_sources_per_second[input.video_source ?? "pexels"] ?? 0;
  const materials = perSecond * (input.video_clip_duration ?? 4) * clips * (input.video_count ?? 1);
  if (perSecond > 0) {
    notes.push(
      `~${clips} clip${clips > 1 ? "s" : ""} × ${(input.video_clip_duration ?? 4)}s × $${perSecond.toFixed(2)}/s (AI source)`,
    );
  }
  if (input.video_source && !(input.video_source in pricing.video_sources_per_second)) {
    // Unknown source: the honest default is "not priced", surfaced, never a
    // silent $0 — paid sources must not hide behind a missing pricing entry.
    notes.push(`source "${input.video_source}" has no price entry — set one in Settings`);
  }

  // --- TTS ---
  const chars = customScript ? (input.script_chars ?? 0) : seconds * CHARS_PER_WORD;
  const ttsPerK = pricing.tts_per_1k_chars[input.voice_provider ?? "edge"] ?? 0;
  const tts = (chars / 1000) * ttsPerK * (input.video_count ?? 1);

  const total = llm + materials + tts;
  return { llm, materials, tts, total, notes };
}

export function formatCost(usd: number): string {
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `<$0.01`;
  if (usd < 1) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(2)}`;
}

/** Ledger record types (web/data/ledger.jsonl). */
export type LedgerRecord =
  | { ts: number; kind: "llm"; measured: true; model: string; input_tokens: number; output_tokens: number; cost: number }
  | { ts: number; kind: "serper"; measured: true; queries: number; cost: number }
  | { ts: number; kind: "task"; measured: false; task_id: string; subject: string; source: string; clips: number; cost: number };

export interface LedgerAggregate {
  month: { llm: number; serper: number; tasks: number; total: number };
  allTime: { llm: number; serper: number; tasks: number; total: number };
  recordsThisMonth: number;
}
