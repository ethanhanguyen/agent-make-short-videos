// Pure discovery logic: evidence matching, scoring, ranking, dedupe.
// No I/O here — the research route feeds it Serper signals and the discovery
// LLM's ideas; every score the UI shows is reproducible from the logged meta.

import {
  DISCOVERY_DEMAND_FULL_SCALE,
  DISCOVERY_FRESHNESS_FULL_DAYS,
  DISCOVERY_FRESHNESS_MAX_AGE_DAYS,
  DISCOVERY_FRESHNESS_UNKNOWN,
  DISCOVERY_WEIGHTS,
} from "./constants";

import type { DiscoveryType } from "./serper";

export interface NewsItem {
  title: string;
  snippet: string;
  date?: string;
}

/** The four Serper signal pools a discovery run collects. */
export interface DiscoverySignals {
  news: NewsItem[];
  paa: string[];
  autocomplete: string[];
  related: string[];
}

export interface DiscoveryIdea {
  /** Hook-ready title — informs the script, never the footage search. */
  subject: string;
  /** Searchable topic phrase — what goes into video_subject / Pexels. */
  keyword: string;
  angle: string;
  heat: string;
  /** Content shape the idea promises — routes the script contract. */
  type?: DiscoveryType;
  /** Exact news titles (from the signals) the idea is grounded in. */
  sources?: string[];
}

export type FootageState = "unknown" | "ok" | "empty" | "nokey" | "gen";

/** A ranked, evidence-backed candidate the UI can render without a single
 *  clamped line: every string here is shown in full on expand. */
export interface ScoredIdea {
  idea: DiscoveryIdea;
  rank: number;
  /** 0-100 composite; breakdown sums × weights. */
  score: number;
  breakdown: { demand: number; freshness: number; specificity: number };
  evidence: {
    /** Cited news titles that actually matched the signal pool. */
    news: string[];
    /** Autocomplete/related queries that matched the idea's keyword. */
    queries: string[];
    /** Age in days of the newest matched news item (null = no date). */
    newestNewsAgeDays: number | null;
  };
  footage: FootageState;
  footageClips: number;
  /** When the selected source came up empty but another configured source
   *  has clips — the UI surfaces it as a switch suggestion. */
  footageAlt: { source: string; clips: number } | null;
  /** True when a previously submitted task already covers this topic. */
  covered: boolean;
}

/** Word tokens long enough to be meaningful signal matches. Two chars keeps
 *  versioned terms like "v4" / "gpt" usable as signal tokens. */
const MIN_TOKEN_LEN = 2;

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((t) => t.length >= MIN_TOKEN_LEN);
}

/** A query matches an idea's keyword when the whole keyword appears in it
 *  (order-free) or they share ≥2 significant tokens — "deepseek vs chatgpt"
 *  must NOT match a "deepseek v4 pricing" idea (1 shared token), while
 *  "deepseek v4 cost" must (2 shared tokens). */
function queryMatchesIdea(query: string, keywordTokens: string[]): boolean {
  if (keywordTokens.length === 0) return false;
  const q = tokenize(query);
  if (q.length === 0) return false;
  const shared = keywordTokens.filter((t) => q.includes(t)).length;
  if (shared >= 2) return true;
  return keywordTokens.every((t) => q.includes(t));
}

/** Days since `date` (Serper date strings parse via Date); null when absent
 *  or unparseable — callers treat null as "unknown", never as "fresh". */
export function ageInDays(date: string | undefined, now: number): number | null {
  if (!date) return null;
  const t = Date.parse(date);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (now - t) / 86_400_000);
}

function freshnessScore(ageDays: number | null): number {
  if (ageDays === null) return DISCOVERY_FRESHNESS_UNKNOWN;
  if (ageDays <= DISCOVERY_FRESHNESS_FULL_DAYS) return 1;
  if (ageDays >= DISCOVERY_FRESHNESS_MAX_AGE_DAYS) return 0;
  const span = DISCOVERY_FRESHNESS_MAX_AGE_DAYS - DISCOVERY_FRESHNESS_FULL_DAYS;
  return 1 - (ageDays - DISCOVERY_FRESHNESS_FULL_DAYS) / span;
}

/** Specificity rewards 2-5 word keywords: long enough to be a real search
 *  phrase, short enough to stay a phrase. One word = too broad, 6+ = drifts
 *  back into a sentence. */
function specificityScore(keyword: string): number {
  const words = keyword.trim().split(/\s+/).filter(Boolean).length;
  if (words >= 2 && words <= 5) return 1;
  if (words === 1) return 0.4;
  return 0.6;
}

/** Match the idea's cited sources back against the real news pool. Citations
 *  that match nothing are LLM hallucinations and are dropped, never shown. */
function matchCitations(
  idea: DiscoveryIdea,
  news: NewsItem[],
  now: number,
): { matched: string[]; newestAgeDays: number | null } {
  const matched: string[] = [];
  let newestAgeDays: number | null = null;
  for (const cited of idea.sources ?? []) {
    const hit = news.find(
      (n) =>
        n.title.toLowerCase().includes(cited.toLowerCase()) ||
        cited.toLowerCase().includes(n.title.toLowerCase()),
    );
    if (hit && !matched.includes(hit.title)) {
      matched.push(hit.title);
      const age = ageInDays(hit.date, now);
      if (age !== null && (newestAgeDays === null || age < newestAgeDays)) {
        newestAgeDays = age;
      }
    }
  }
  return { matched, newestAgeDays };
}

/** Dedupe ideas by normalized keyword — a niche that keeps surfacing the same
 *  query should not crowd out six distinct bets. Keeps the first occurrence
 *  (the LLM's lead framing for that keyword). */
export function dedupeIdeas(ideas: DiscoveryIdea[]): DiscoveryIdea[] {
  const seen = new Set<string>();
  const out: DiscoveryIdea[] = [];
  for (const idea of ideas) {
    const key = idea.keyword.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(idea);
  }
  return out;
}

/** True when a submitted task already covers the idea: normalized-substring
 *  match in either direction (task subjects are freeform, ideas are terse). */
export function isCovered(keyword: string, subjects: string[]): boolean {
  const k = keyword.trim().toLowerCase();
  if (!k) return false;
  return subjects.some((s) => {
    const sub = s.trim().toLowerCase();
    return sub.includes(k) || k.includes(sub);
  });
}

/** Score and rank ideas against measured signals. Deterministic and pure:
 *  the same inputs always produce the same ranking (auditable via activity). */
export function scoreIdeas(
  ideas: DiscoveryIdea[],
  signals: DiscoverySignals,
  coveredSubjects: string[],
  now: number = Date.now(),
): ScoredIdea[] {
  const queryPools = [...signals.autocomplete, ...signals.related];
  const ranked = dedupeIdeas(ideas).map((idea) => {
    const keywordTokens = tokenize(idea.keyword);
    const matchedQueries = queryPools.filter((q) => queryMatchesIdea(q, keywordTokens));
    const { matched, newestAgeDays } = matchCitations(idea, signals.news, now);

    const demand = Math.min(1, matchedQueries.length / DISCOVERY_DEMAND_FULL_SCALE);
    const freshness = freshnessScore(newestAgeDays);
    const specificity = specificityScore(idea.keyword);
    const score = Math.round(
      100 *
        (DISCOVERY_WEIGHTS.demand * demand +
          DISCOVERY_WEIGHTS.freshness * freshness +
          DISCOVERY_WEIGHTS.specificity * specificity),
    );

    return {
      idea,
      rank: 0,
      score,
      breakdown: { demand, freshness, specificity },
      evidence: {
        news: matched,
        queries: matchedQueries,
        newestNewsAgeDays: newestAgeDays,
      },
      footage: "unknown" as FootageState,
      footageClips: 0,
      footageAlt: null,
      covered: isCovered(idea.keyword, coveredSubjects),
    } satisfies ScoredIdea;
  });

  ranked.sort((a, b) => b.score - a.score || a.idea.keyword.localeCompare(b.idea.keyword));
  return ranked.map((r, i) => ({ ...r, rank: i + 1 }));
}
