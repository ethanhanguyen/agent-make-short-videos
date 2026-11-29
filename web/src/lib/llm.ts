// Minimal OpenAI-compatible chat call, used by our helper routes (topic
// enhancer, research grounding). Endpoint + key + model are resolved from the
// engine's config.toml, so our helper layer uses the exact provider MPT uses.

import { resolveLlmEndpoint } from "./config";
import { record } from "./costServer";

export async function chat(
  messages: { role: string; content: string }[],
  opts?: { temperature?: number; maxTokens?: number },
): Promise<string> {
  const ep = await resolveLlmEndpoint();
  if (!ep) {
    throw Object.assign(
      new Error(
        "LLM is not configured. Add your provider API key (+ model id) in Settings.",
      ),
      { code: "llm_not_configured" },
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const res = await fetch(`${ep.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ep.apiKey}`,
      },
      body: JSON.stringify({
        model: ep.model,
        messages,
        temperature: opts?.temperature ?? 0.8,
        max_tokens: opts?.maxTokens ?? 2000,
      }),
      signal: controller.signal,
    });
    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `LLM returned ${res.status}`);
    }
    // Measured cost (best effort — must never break the call)
    if (json.usage) {
      const { readPricing } = await import("./costServer");
      const pricing = await readPricing();
      const p =
        pricing.llm_per_1m_tokens[ep.model] ?? pricing.llm_per_1m_tokens.default;
      const cost =
        ((json.usage.prompt_tokens ?? 0) / 1e6) * p.input +
        ((json.usage.completion_tokens ?? 0) / 1e6) * p.output;
      await record({
        ts: Date.now(),
        kind: "llm",
        measured: true,
        model: ep.model,
        input_tokens: json.usage.prompt_tokens ?? 0,
        output_tokens: json.usage.completion_tokens ?? 0,
        cost: Math.round(cost * 1e6) / 1e6,
      });
    }
    return json.choices?.[0]?.message?.content?.trim() ?? "";
  } finally {
    clearTimeout(timer);
  }
}

/** Strip code fences and slice to the outermost JSON object/array bounds. */
function sliceJson(text: string, open: string, close: string): string {
  const cleaned = text.replace(/```(?:json)?/g, "").trim();
  const a = cleaned.indexOf(open);
  const b = cleaned.lastIndexOf(close);
  return a !== -1 && b !== -1 ? cleaned.slice(a, b + 1) : "";
}

/** Parse a JSON object out of an LLM response (tolerates code fences). */
export function parseJsonObject<T extends Record<string, unknown>>(text: string): T {
  const s = sliceJson(text, "{", "}");
  if (!s) return {} as T;
  try {
    return JSON.parse(s) as T;
  } catch {
    return {} as T;
  }
}

/** Parse a JSON array out of an LLM response (tolerates code fences / prose). */
export function parseJsonArray(text: string): string[] {
  const s = sliceJson(text, "[", "]");
  if (s) {
    try {
      const arr = JSON.parse(s);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch {
      /* fall through to line parsing */
    }
  }
  // No valid JSON array — treat non-empty lines as list items (prose fallback).
  return text
    .replace(/```(?:json)?/g, "")
    .split("\n")
    .map((l) => l.replace(/^[-*\d.\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, 12);
}

/** Parse a JSON array of objects out of an LLM response (code-fence tolerant). */
export function parseJsonObjectArray<T>(text: string): T[] {
  const s = sliceJson(text, "[", "]");
  if (!s) return [];
  try {
    const arr = JSON.parse(s);
    return Array.isArray(arr) ? (arr as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * Lenient JSON-array extraction for LLM replies, in escalating order:
 * 1. direct JSON.parse of the whole reply (the well-behaved case);
 * 2. code-fence/first-[-to-last-] slice (existing parseJsonObjectArray);
 * 3. truncation repair — models that hit the token budget sever the closing
 *    `]` and often the tail object; drop trailing commas and incomplete
 *    trailing objects, then close the array. Every other failure mode
 *    (prose-only, empty) returns [] and the caller decides what to log.
 */
export function parseJsonArrayLenient<T>(text: string): T[] {
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const direct = JSON.parse(trimmed);
      if (Array.isArray(direct)) return direct as T[];
      if (direct && typeof direct === "object") {
        // Object-wrapped replies ({"ideas": [...]}): any array-valued key.
        for (const v of Object.values(direct as Record<string, unknown>)) {
          if (Array.isArray(v)) return v as T[];
        }
      }
    } catch {
      /* fall through to slicing/repair */
    }
  }
  const sliced = parseJsonObjectArray<T>(trimmed);
  if (sliced.length > 0) return sliced;

  // Truncation repair: from the first "[", trim back to the last complete
  // object and close the array. Bounded attempts, never throws.
  const start = trimmed.indexOf("[");
  if (start === -1) return [];
  let body = trimmed.slice(start + 1).replace(/,\s*$/, "");
  for (let tries = 0; tries < 12; tries++) {
    try {
      const arr = JSON.parse(`[${body}]`);
      if (Array.isArray(arr)) return arr as T[];
    } catch {
      // Keep everything through the last complete object's closing brace.
      const lastBrace = body.lastIndexOf("}");
      if (lastBrace === -1) return [];
      body = body.slice(0, lastBrace + 1);
    }
  }
  return [];
}
