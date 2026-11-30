"use client";

// Discover trending topics — ranked bet cards. The section's job: convert
// live attention signals into a committed, renderable topic with minimal
// effort and zero dead ends. Every idea arrives pre-validated (measured
// signals, footage feasibility) so the user judges bets on full evidence,
// never on clamped text.

import { useEffect, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Spinner,
  TextInput,
  describeHelperError,
} from "@/components/ui";
import type { ScoredIdea } from "@/lib/discovery";
import { DISCOVERY_LIST_MAX_HEIGHT, SOURCE_LABELS } from "@/lib/constants";

/** Local persistence of the last discovery session: a reload must not throw
 *  away a ranked list the user paid Serper queries for. */
const LAST_RESULTS_KEY = "discover:last-v1";

interface StoredResults {
  ideas: ScoredIdea[];
  degraded: string[];
  asOf: string;
}

export type { StoredResults };

const DEGRADED_LABELS: Record<string, string> = {
  news: "news headlines",
  related_searches: "related searches",
  autocomplete: "autocomplete",
  footage: "footage probe",
  footage_alt: "alternate-source probe",
  source_key: "material source key",
};

/** Human labels for the discovery idea's content shape (serper DiscoveryType). */
const DISCOVERY_TYPE_LABELS: Record<string, string> = {
  ranking: "ranking",
  story: "story",
  howto: "how-to",
  news: "news",
};

function scoreTone(score: number): "ok" | "neutral" | "warn" {
  if (score >= 70) return "ok";
  if (score >= 40) return "neutral";
  return "warn";
}

function FootageBadge({ idea }: { idea: ScoredIdea }) {
  if (idea.footage === "ok")
    return <Badge tone="ok">✓ {idea.footageClips}+ stock clips</Badge>;
  if (idea.footage === "empty")
    return (
      <span className="inline-flex items-center gap-1">
        <Badge tone="warn">⚠ 0 stock clips</Badge>
        {idea.footageAlt && (
          <Badge tone="accent">
            ✓ {idea.footageAlt.clips}+ on {SOURCE_LABELS[idea.footageAlt.source] ?? idea.footageAlt.source} — switch source
          </Badge>
        )}
      </span>
    );
  if (idea.footage === "nokey")
    return (
      <a
        href="/settings"
        className="inline-flex items-center rounded-md border border-warn/30 bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn hover:underline"
        title="Add the key in Settings, then re-run discovery"
      >
        ⚠ source key missing
      </a>
    );
  if (idea.footage === "gen")
    return <Badge tone="accent">✦ AI-generated</Badge>;
  return <Badge>footage unverified</Badge>;
}

export function DiscoverPanel({
  serperOk,
  appliedKeyword,
  source,
  aspect,
  onApply,
  embedded = false,
}: {
  /** null = health check still loading; false = key missing (alert + fix). */
  serperOk: boolean | null;
  /** Keyword currently applied to the topic field (highlights its card). */
  appliedKeyword: string | null;
  /** The material source the submit will use — probes mirror it. */
  source: string;
  aspect: string;
  onApply: (idea: ScoredIdea, asOf: string) => void;
  /** true = render without the outer card chrome (lives inside a
   *  StepAccordion step); false = standalone card (default). */
  embedded?: boolean;
}) {
  const [niche, setNiche] = useState("");
  const [results, setResults] = useState<StoredResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);

  // Hydrate the last session so a reload keeps the ranked list visible.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LAST_RESULTS_KEY);
      if (raw) setResults(JSON.parse(raw) as StoredResults);
    } catch {
      localStorage.removeItem(LAST_RESULTS_KEY); // corrupted → honest empty
    }
  }, []);

  const run = async () => {
    if (!niche.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/mpt/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ niche, source, aspect }),
      });
      const json = await r.json();
      if (json.error) {
        setError(json.error);
        return;
      }
      const next: StoredResults = {
        ideas: json.ideas ?? [],
        degraded: json.degraded ?? [],
        asOf: json.asOf ?? "",
      };
      setResults(next);
      setExpanded(null);
      try {
        localStorage.setItem(LAST_RESULTS_KEY, JSON.stringify(next));
      } catch {
        // Private mode / quota — results stay in memory for this session.
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "network error");
    } finally {
      setLoading(false);
    }
  };

  const ideas = results?.ideas ?? [];

  return (
    <div className={embedded ? "" : "rounded-xl border border-border bg-surface p-4"}>
      <div className="mb-2 flex items-center justify-between">
        {/* Standalone mode shows the card title; embedded (inside a
            StepAccordion) the accordion header already names the step. */}
        {!embedded && <span className="text-[13px] font-medium">Discover trending topics</span>}
        <Badge tone={serperOk === false ? "warn" : "neutral"}>
          {serperOk === false ? "Serper key missing" : "Serper"}
        </Badge>
      </div>
      {serperOk === false && (
        <Alert tone="warn" action={{ label: "Fix in Settings", href: "/settings" }} className="mb-2">
          Topic discovery needs a free Serper API key (2,500 free queries at serper.dev).
        </Alert>
      )}
      <div className="flex gap-2">
        <TextInput
          placeholder="Your niche, e.g. AI tools"
          value={niche}
          onChange={(e) => setNiche(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && run()}
          aria-label="Discovery niche"
        />
        <Button onClick={run} disabled={loading || !niche.trim()}>
          {loading ? <Spinner /> : "Find"}
        </Button>
      </div>
      {error && (
        <Alert
          tone="error"
          className="mt-2"
          action={error.includes("Serper") ? { label: "Fix in Settings", href: "/settings" } : undefined}
        >
          {describeHelperError(error).message}
        </Alert>
      )}
      {results && results.degraded.length > 0 && !error && (
        <Alert tone="warn" className="mt-2">
          Partial signals: {results.degraded.map((d) => DEGRADED_LABELS[d] ?? d).join(", ")}{" "}
          unavailable this run — footage feasibility wasn't verified for these ideas
          (ranking itself is unaffected).
        </Alert>
      )}
      {ideas.length > 0 && (
        <div
          className="mt-3 space-y-1.5 overflow-y-auto pr-1"
          style={{ maxHeight: DISCOVERY_LIST_MAX_HEIGHT }}
          role="list"
          aria-label="Ranked topic ideas"
        >
          {ideas.map((scored) => {
            const applied = appliedKeyword === scored.idea.keyword;
            const open = expanded === scored.rank;
            return (
              <div
                key={scored.rank}
                className={`rounded-lg border px-3 py-2 transition-colors ${
                  applied
                    ? "border-accent/60 bg-accent/5"
                    : "border-border bg-surface2 hover:border-accent/40"
                }`}
              >
                <div className="flex items-start gap-2">
                  <span
                    className="mt-px w-5 shrink-0 text-center text-[11px] font-semibold text-faint"
                    aria-label={`Rank ${scored.rank}`}
                  >
                    {scored.rank}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium leading-snug">{scored.idea.subject}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone={scoreTone(scored.score)}>{scored.score}</Badge>
                      {scored.idea.type && (
                        <Badge tone="neutral">{DISCOVERY_TYPE_LABELS[scored.idea.type]}</Badge>
                      )}
                      <span className="rounded-md bg-surface px-2 py-0.5 font-mono text-[11px] text-muted">
                        {scored.idea.keyword}
                      </span>
                      <FootageBadge idea={scored} />
                      {scored.covered && <Badge tone="warn">already made</Badge>}
                      {applied && <Badge tone="accent">Applied</Badge>}
                    </div>
                  </div>
                </div>
                <div className="mt-1.5 flex items-center gap-3">
                  <button
                    onClick={() => setExpanded(open ? null : scored.rank)}
                    aria-expanded={open}
                    className="text-[11px] text-muted underline-offset-2 hover:text-text hover:underline"
                  >
                    {open ? "▾ Hide evidence" : "▸ Evidence"}
                  </button>
                  <button
                    onClick={() => onApply(scored, results?.asOf ?? "")}
                    className="ml-auto text-[12px] font-medium text-accent hover:underline"
                  >
                    Use this topic →
                  </button>
                </div>
                {open && (
                  <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-[11px] leading-relaxed text-muted">
                    <div>
                      <span className="font-medium text-text">Angle:</span> {scored.idea.angle || "—"}
                    </div>
                    <div>
                      <span className="font-medium text-text">Why now:</span> {scored.idea.heat || "—"}
                    </div>
                    <div>
                      <span className="font-medium text-text">Score:</span> demand{" "}
                      {Math.round(scored.breakdown.demand * 100)} · freshness{" "}
                      {Math.round(scored.breakdown.freshness * 100)} · specificity{" "}
                      {Math.round(scored.breakdown.specificity * 100)}
                      {scored.evidence.newestNewsAgeDays !== null &&
                        ` · newest source ${Math.round(scored.evidence.newestNewsAgeDays)}d old`}
                    </div>
                    {scored.evidence.news.length > 0 && (
                      <div>
                        <span className="font-medium text-text">Grounded in:</span>
                        <ul className="ml-3 list-disc">
                          {scored.evidence.news.map((t) => (
                            <li key={t}>{t}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {scored.evidence.queries.length > 0 && (
                      <div>
                        <span className="font-medium text-text">Matching searches:</span>{" "}
                        {scored.evidence.queries.join(" · ")}
                      </div>
                    )}
                    {scored.evidence.news.length === 0 && scored.evidence.queries.length === 0 && (
                      <div className="text-warn">
                        No measured signal matched this idea — score is mostly specificity.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {results?.asOf && (
            <div className="text-right text-[10px] text-faint">
              search signals as of {new Date(results.asOf).toLocaleTimeString()}
            </div>
          )}
        </div>
      )}
      {results && ideas.length === 0 && !error && (
        <div className="mt-2 text-[11px] text-muted">No ideas surfaced — try a broader niche.</div>
      )}
    </div>
  );
}