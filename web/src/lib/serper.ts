// Serper.dev helper: Google search / news / autocomplete, used for topic
// discovery and research grounding. Optional feature — degrades gracefully.

import { readWebUiSettings } from "./config";
import { chat } from "./llm";
import { record } from "./costServer";

const SERPER_URL = "https://google.serper.dev";
const SERPER_PRICE_PER_QUERY = 1 / 1000; // fallback; ledger uses pricing.json

export interface SerperResult {
  title: string;
  link: string;
  snippet: string;
  date?: string;
}

export interface SerperPaa {
  question: string;
  snippet: string;
}

async function serperPost<T>(
  endpoint: string,
  body: Record<string, unknown>,
): Promise<T> {
  const { serper_api_key } = await readWebUiSettings();
  if (!serper_api_key) {
    throw Object.assign(new Error("Serper API key not configured"), {
      code: "serper_not_configured",
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(`${SERPER_URL}${endpoint}`, {
      method: "POST",
      headers: {
        "X-API-KEY": serper_api_key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await res.json()) as Record<string, unknown> & {
      message?: string;
    };
    if (!res.ok) {
      throw new Error(json?.message ?? `Serper returned ${res.status}`);
    }
    // One billable query (best effort)
    const { readPricing } = await import("./costServer");
    const pricing = await readPricing();
    await record({
      ts: Date.now(),
      kind: "serper",
      measured: true,
      queries: 1,
      cost: Math.round((pricing.serper_per_1k_queries / 1000) * 1e6) / 1e6,
    });
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function search(
  q: string,
  opts?: { type?: "search" | "news"; num?: number; when?: string },
): Promise<{ organic: SerperResult[]; peopleAlsoAsk: SerperPaa[]; relatedSearches: string[] }> {
  const json = await serperPost<{
    organic?: SerperResult[];
    news?: (SerperResult & { date?: string })[];
    peopleAlsoAsk?: SerperPaa[];
    relatedSearches?: { query: string }[];
  }>(`/${opts?.type ?? "search"}`, {
    q,
    num: opts?.num ?? 10,
    ...(opts?.when ? { when: opts.when } : {}),
    gl: "us",
    hl: "en",
  });
  return {
    organic: opts?.type === "news" ? (json.news ?? []) : (json.organic ?? []),
    peopleAlsoAsk: json.peopleAlsoAsk ?? [],
    relatedSearches: (json.relatedSearches ?? []).map((r) => r.query),
  };
}

export async function autocomplete(q: string): Promise<string[]> {
  const json = await serperPost<{ suggestions?: { value: string }[] }>(
    "/autocomplete",
    { q },
  );
  return (json.suggestions ?? []).map((s) => s.value);
}

export interface Discovery {
  subject: string;
  angle: string;
  heat: string;
}

/**
 * Turn Serper signals (recent news + autocomplete + related searches) into
 * concrete short-video subject ideas via the configured LLM.
 */
export async function discover(niche: string): Promise<Discovery[]> {
  const { serper_api_key } = await readWebUiSettings();
  if (!serper_api_key) {
    throw Object.assign(new Error("Serper API key not configured"), {
      code: "serper_not_configured",
    });
  }
  const [news, ac] = await Promise.all([
    search(niche, { type: "news", num: 8, when: "7d" }).catch(() => ({
      organic: [] as SerperResult[],
      peopleAlsoAsk: [] as SerperPaa[],
      relatedSearches: [] as string[],
    })),
    autocomplete(niche).catch(() => [] as string[]),
  ]);
  const factBlock = [
    "RECENT NEWS:",
    ...news.organic.slice(0, 8).map(
      (r) => `- ${r.title}${r.date ? ` (${r.date})` : ""}: ${r.snippet}`,
    ),
    "PEOPLE ALSO ASK:",
    ...news.peopleAlsoAsk.slice(0, 6).map((p) => `- ${p.question}`),
    "AUTOCOMPLETE QUERIES:",
    ...ac.map((s) => `- ${s}`),
  ].join("\n");

  const out = await chat(
    [
      {
        role: "system",
        content:
          "You turn live search signals into short-video topics. Reply ONLY with a JSON array of objects: [{\"subject\": \"...\", \"angle\": \"...\", \"heat\": \"why now\"}]. 6 items. Subjects must be specific, hook-ready, under 80 characters.",
      },
      {
        role: "user",
        content: `Niche: "${niche}"\n\n${factBlock}\n\nGenerate 6 short-video topic ideas grounded in these signals.`,
      },
    ],
    { temperature: 0.9, maxTokens: 1200 },
  );
  const parsed = JSON.parse(
    (() => {
      const s = out.replace(/```(?:json)?/g, "").trim();
      const a = s.indexOf("[");
      const b = s.lastIndexOf("]");
      return a !== -1 && b !== -1 ? s.slice(a, b + 1) : "[]";
    })(),
  ) as Discovery[];
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Research grounding for script generation: snippets + PAA questions as
 * prompt context so scripts reference current facts and real questions.
 */
export async function researchContext(
  topic: string,
): Promise<{ block: string; asOf: string } | null> {
  try {
    const r = await search(topic, { num: 8 });
    const lines = [
      "CURRENT WEB CONTEXT (verify facts, use what is relevant, ignore the rest):",
      ...r.organic
        .slice(0, 8)
        .map((x) => `- ${x.title}: ${x.snippet}`),
      ...(r.peopleAlsoAsk.length
        ? [
            "QUESTIONS PEOPLE ASK:",
            ...r.peopleAlsoAsk.slice(0, 5).map((p) => `- ${p.question}`),
          ]
        : []),
    ].join("\n");
    return { block: lines, asOf: new Date().toISOString() };
  } catch {
    return null; // graceful: no Serper key or transient failure → LLM-only
  }
}
