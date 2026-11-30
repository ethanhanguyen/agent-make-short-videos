// Serper.dev helper: Google search / news / autocomplete, used for topic
// discovery and research grounding. Optional feature — degrades gracefully.

import { readWebUiSettings } from "./config";
import { chat, parseJsonArrayLenient } from "./llm";
import { record } from "./costServer";
import { logActivity } from "./activity";
import {
  DISCOVERY_LLM_MAX_TOKENS,
  DISCOVERY_LLM_RETRIES,
  DISCOVERY_MAX_IDEAS,
  DISCOVERY_NEWS_RESULTS,
  DISCOVERY_NEWS_WINDOW,
  DISCOVERY_PAA_RESULTS,
  DISCOVERY_WEB_RESULTS,
  LLM_RAW_EXCERPT_CHARS,
} from "./constants";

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

export type DiscoveryType = "ranking" | "story" | "howto" | "news";

/** Allowlist mirroring DiscoveryType — toIdeas validates against it. */
const DISCOVERY_TYPES: DiscoveryType[] = ["ranking", "story", "howto", "news"];

export interface Discovery {
  subject: string;
  keyword: string;
  angle: string;
  heat: string;
  /** Shape of the content the idea promises — routes the script contract
   *  (ranking ideas get the ranking contract, the rest the story contract)
   *  so the user never has to know the modes exist. Absent on ideas from
   *  older discovery runs. */
  type?: DiscoveryType;
  /** Exact news titles (verbatim from RECENT NEWS) grounding this idea. */
  sources?: string[];
}

/** Which Serper signal pools a discovery run collected, for logging + UI. */
export interface DiscoverySignals {
  news: { title: string; snippet: string; date?: string }[];
  paa: string[];
  autocomplete: string[];
  related: string[];
}

export interface DiscoveryRun {
  ideas: Discovery[];
  /** Signal pools that failed this run — surfaced in the UI, never silent. */
  degraded: string[];
  signals: DiscoverySignals;
}

/**
 * Turn Serper signals (news + web related-searches + autocomplete) into
 * concrete short-video ideas via the configured LLM. Each idea must cite the
 * news titles it is grounded in; citations that match nothing are dropped
 * downstream (hallucination guard). Failing signal pools degrade the run and
 * are reported — they never fail the whole discovery.
 */
export async function discover(niche: string): Promise<DiscoveryRun> {
  const { serper_api_key } = await readWebUiSettings();
  if (!serper_api_key) {
    throw Object.assign(new Error("Serper API key not configured"), {
      code: "serper_not_configured",
    });
  }

  // Three parallel lanes; each failure degrades instead of throwing.
  type Lane<T> = { ok: true; value: T } | { ok: false; error: Error };
  const [news, web, ac] = await Promise.all([
    search(niche, { type: "news", num: DISCOVERY_NEWS_RESULTS, when: DISCOVERY_NEWS_WINDOW })
      .then((r): Lane<Awaited<ReturnType<typeof search>>> => ({ ok: true, value: r }))
      .catch((err): Lane<never> => ({ ok: false, error: err as Error })),
    search(niche, { num: DISCOVERY_WEB_RESULTS })
      .then((r): Lane<Awaited<ReturnType<typeof search>>> => ({ ok: true, value: r }))
      .catch((err): Lane<never> => ({ ok: false, error: err as Error })),
    autocomplete(niche)
      .then((ac): Lane<string[]> => ({ ok: true, value: ac }))
      .catch((err): Lane<never> => ({ ok: false, error: err as Error })),
  ]);

  const degraded: string[] = [];
  const newsItems: DiscoverySignals["news"] = news.ok ? news.value.organic : [];
  const paa: string[] = news.ok ? news.value.peopleAlsoAsk.map((p) => p.question) : [];
  const autocompleteQueries = ac.ok ? ac.value : [];
  // Related searches come from the web lane (the news endpoint does not
  // return them) — the demand-side keyword signal most worth surfacing.
  const related = web.ok ? web.value.relatedSearches : [];
  if (!news.ok) degraded.push("news");
  if (!web.ok) degraded.push("related_searches");
  if (!ac.ok) degraded.push("autocomplete");
  for (const lane of [
    ["news", news],
    ["related_searches", web],
    ["autocomplete", ac],
  ] as const) {
    if (!lane[1].ok) {
      await logActivity({
        kind: "discover",
        input: niche.slice(0, 120),
        ok: false,
        ms: 0,
        error: `signal lane "${lane[0]}" failed: ${lane[1].error.message}`,
      });
    }
  }

  const factBlock = [
    "RECENT NEWS:",
    ...newsItems.map((r) => `- ${r.title}${r.date ? ` (${r.date})` : ""}: ${r.snippet}`),
    "PEOPLE ALSO ASK:",
    ...paa.slice(0, DISCOVERY_PAA_RESULTS).map((p) => `- ${p}`),
    "AUTOCOMPLETE QUERIES:",
    ...autocompleteQueries.map((s) => `- ${s}`),
    "RELATED SEARCHES:",
    ...related.map((s) => `- ${s}`),
  ].join("\n");

  const systemPrompt =
    'You turn live search signals into short-video topics. Reply ONLY with a JSON array of objects: [{"subject": "...", "keyword": "...", "angle": "...", "heat": "why now", "type": "...", "sources": ["exact news title from RECENT NEWS"]}]. '
    + `${DISCOVERY_MAX_IDEAS} items. "subject" is a specific hook-ready title under 80 characters. "keyword" is a 2-5 word searchable phrase someone would actually type (this drives stock-footage search — concrete, not clickbait). "type" is the content shape the idea promises: "ranking" (a ranked or compared list of items), "howto" (teaches a skill), "story" (a narrative event or person), or "news" (reacts to a specific news item). "sources" lists 1-3 news titles copied verbatim from the RECENT NEWS block that support the idea; use an empty array when the idea rests on autocomplete/related signals instead. Ideas must be grounded in the signals, never invented.`;
  const baseMessages = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: `Niche: "${niche}"\n\n${factBlock}\n\nGenerate ${DISCOVERY_MAX_IDEAS} short-video topic ideas grounded in these signals.`,
    },
  ];

  /** Validate one LLM reply into usable ideas; [] when unusable. */
  const toIdeas = (out: string): Discovery[] =>
    parseJsonArrayLenient<Discovery>(out)
      .filter((i) => typeof i.keyword === "string" && i.keyword.trim() && typeof i.subject === "string" && i.subject.trim())
      .map((i) => ({
        subject: i.subject.trim(),
        keyword: i.keyword.trim(),
        angle: String(i.angle ?? "").trim(),
        heat: String(i.heat ?? "").trim(),
        // Type is validated against the allowlist — a drifting LLM reply must
        // not smuggle an unknown shape into the script-contract router.
        ...(DISCOVERY_TYPES.includes(i.type as DiscoveryType)
          ? { type: i.type as DiscoveryType }
          : {}),
        ...(Array.isArray(i.sources) ? { sources: i.sources.map(String) } : {}),
      }));

  let ideas: Discovery[] = [];
  for (let attempt = 0; attempt <= DISCOVERY_LLM_RETRIES; attempt++) {
    const messages =
      attempt === 0
        ? baseMessages
        : [
            ...baseMessages,
            {
              role: "user",
              content:
                "Your previous reply could not be parsed as a JSON array (it may have been cut off mid-array or wrapped in prose). Reply again with ONLY the JSON array of idea objects — no prose, no code fences, complete brackets.",
            },
          ];
    const out = await chat(messages, {
      temperature: 0.9,
      maxTokens: DISCOVERY_LLM_MAX_TOKENS,
    });
    ideas = toIdeas(out);
    if (ideas.length > 0) break;
    // Parse failure — never silent: log the raw excerpt (LLM output only, no
    // secrets) so any future occurrence is diagnosable from the activity log.
    const excerpt = out.trim().slice(0, LLM_RAW_EXCERPT_CHARS);
    await logActivity({
      kind: "discover",
      input: niche.slice(0, 120),
      ok: false,
      ms: 0,
      error:
        excerpt.length > 0
          ? `discovery LLM reply unparseable (attempt ${attempt + 1}/${DISCOVERY_LLM_RETRIES + 1}); raw: ${excerpt}`
          : `discovery LLM returned empty content (attempt ${attempt + 1}/${DISCOVERY_LLM_RETRIES + 1}) — model may be a reasoning variant or unavailable`,
      meta: { attempt: attempt + 1 },
    });
  }
  if (ideas.length === 0) {
    throw new Error(
      "discovery LLM returned no parseable ideas after retry — see the activity log for the raw reply",
    );
  }
  return { ideas, degraded, signals: { news: newsItems, paa, autocomplete: autocompleteQueries, related } };
}

/**
 * Research grounding for script generation: snippets + PAA questions as
 * prompt context so scripts reference current facts and real questions.
 * `extraQueries` (e.g. the discovery idea's searchable keyword for
 * claim-dense topics) run in parallel with the primary query; each query
 * degrades independently — one lane failing never kills the pack. Results
 * are merged and deduplicated by link. Sources are returned separately
 * (title+link) so they can be persisted with the task — the provenance trail
 * a monetization review may ask for.
 */
export interface ResearchContextResult {
  block: string;
  asOf: string;
  sources: { title: string; link: string }[];
}

/** Hard cap on merged organic results across queries — the grounding block
 *  is capped downstream too; more lines would only be truncated away. */
const RESEARCH_MAX_RESULTS = 12;

export async function researchContext(
  topic: string,
  extraQueries: string[] = [],
): Promise<ResearchContextResult | null> {
  const queries = [topic, ...extraQueries.map((q) => q.trim())]
    .filter((q) => q.length > 0)
    .slice(0, 3);
  const lanes = await Promise.all(
    queries.map((q) =>
      search(q, { num: 8 })
        .then((r) => ({ q, r }))
        .catch(() => null), // graceful per query: no key or transient failure
    ),
  );
  const ok = lanes.filter((l): l is { q: string; r: Awaited<ReturnType<typeof search>> } => l !== null);
  if (ok.length === 0) return null; // every lane failed → LLM-only script
  // Merge across lanes, dedupe by link (the same result often answers two
  // phrasings), keep the primary query's hits first — they anchor the topic.
  const seen = new Set<string>();
  const kept: SerperResult[] = [];
  for (const lane of ok) {
    for (const x of lane.r.organic) {
      if (seen.has(x.link)) continue;
      seen.add(x.link);
      kept.push(x);
      if (kept.length >= RESEARCH_MAX_RESULTS) break;
    }
    if (kept.length >= RESEARCH_MAX_RESULTS) break;
  }
  // PAA questions from the primary lane only — they frame the topic itself,
  // and merging PAA from every query would dilute them.
  const paa = ok[0].r.peopleAlsoAsk;
  const lines = [
    "CURRENT WEB CONTEXT (verify facts, use what is relevant, ignore the rest):",
    ...kept.map((x) => `- ${x.title}: ${x.snippet}`),
    ...(paa.length
      ? [
          "QUESTIONS PEOPLE ASK:",
          ...paa.slice(0, 5).map((p) => `- ${p.question}`),
        ]
      : []),
  ].join("\n");
  return {
    block: lines,
    asOf: new Date().toISOString(),
    sources: kept.map((x) => ({ title: x.title, link: x.link })),
  };
}
