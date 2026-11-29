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

/** Parse a JSON array out of an LLM response (tolerates code fences / prose). */
export function parseJsonArray(text: string): string[] {
  const cleaned = text.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1) {
    return cleaned
      .split("\n")
      .map((l) => l.replace(/^[-*\d.\s]+/, "").trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}
