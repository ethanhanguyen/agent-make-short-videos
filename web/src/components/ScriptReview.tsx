"use client";

// Script review: ONE consolidated list for every deterministic + audited
// script finding, replacing the four stacked alert boxes (structure issues,
// policy, style, fact warnings, LLM audit) that made the co-pilot read like a
// log dump. Order = severity: render-blocking first, then structure, facts,
// style, opinion. A clean script gets one green line instead of silence —
// positive feedback the old layout never gave.

import type { SafetyFinding } from "@/lib/scriptSafety";

export interface ScriptReviewProps {
  /** Structural-gate issues (beat contract, word budget, ordering). */
  issues: string[];
  /** Title↔script promise warnings (hook overlap, undelivered "ranked") —
   *  the scorecard's promise dimension, computed live so an edit re-checks. */
  promiseWarnings: string[];
  /** Policy hits — these BLOCK the render in the generate route. */
  policy: SafetyFinding[];
  /** Style hits (AI-tell lexicon, persona adherence, filler). */
  style: SafetyFinding[];
  /** Fact-lint warnings: specifics the research pack doesn't support. */
  factWarnings: string[];
  /** Tier-2 LLM audit findings (soft verdicts). */
  audit: { findings: { category: string; note: string }[] } | null;
  groundingSourceCount: number;
  /** Deterministic scorecard score (0–100); null = not scored yet. */
  score: number | null;
  /** "Fix flagged issues" — present only when the parent can run a fix
   *  round; hidden on a clean script (nothing to fix). */
  onFix?: () => void;
  /** True while the fix round runs — the button spins and locks. */
  fixing?: boolean;
  /** Verdict of the last fix round (route `fix_error`): null = clean. */
  fixError?: string | null;
}

function List({
  heading,
  tone,
  items,
}: {
  heading: string;
  tone: "err" | "warn" | "muted";
  items: string[];
}) {
  const toneClass = tone === "err" ? "text-err" : tone === "warn" ? "text-warn" : "text-muted";
  return (
    <div className="mt-1.5">
      <div className={`text-[11px] font-medium ${toneClass}`}>{heading}</div>
      <ul className={`list-disc pl-4 text-[11px] leading-relaxed ${toneClass}`}>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function ScriptReview({
  issues,
  promiseWarnings,
  policy,
  style,
  factWarnings,
  audit,
  groundingSourceCount,
  score,
  onFix,
  fixing,
  fixError,
}: ScriptReviewProps) {
  const clean =
    issues.length === 0 &&
    promiseWarnings.length === 0 &&
    policy.length === 0 &&
    style.length === 0 &&
    factWarnings.length === 0 &&
    (!audit || audit.findings.length === 0);
  // Actionable = findings the fix round can actually be seeded with: every
  // deterministic list, plus audit findings in the revise-loop categories
  // (soft opinion notes are display-only and don't earn an LLM round).
  const actionable =
    issues.length > 0 ||
    promiseWarnings.length > 0 ||
    policy.length > 0 ||
    style.length > 0 ||
    factWarnings.length > 0 ||
    (audit?.findings.some((f) => f.category === "fabricated" || f.category === "deception") ??
      false);
  return (
    <div className="mt-2 rounded-lg border border-border bg-surface2 px-3 py-2" data-testid="script-review">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-medium">Script review</span>
        {score !== null && (
          <span className={`text-[11px] ${score >= 80 ? "text-ok" : "text-warn"}`}>
            score {score}/100
          </span>
        )}
        {clean && (
          <span className="text-[11px] text-ok">✓ passed every check</span>
        )}
        {actionable && onFix && (
          <button
            onClick={onFix}
            disabled={fixing}
            data-testid="fix-issues"
            className="ml-auto rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-text disabled:opacity-50"
          >
            {fixing ? "fixing…" : "🔧 Fix flagged issues"}
          </button>
        )}
      </div>
      {fixError && <div className="mt-1 text-[11px] text-warn">Fix attempt: {fixError}</div>}
      {policy.length > 0 && (
        <List
          heading="Blocks the render until fixed"
          tone="err"
          items={policy.map((f) => f.message)}
        />
      )}
      {issues.length > 0 && <List heading="Structure" tone="warn" items={issues} />}
      {promiseWarnings.length > 0 && (
        <List
          heading="Title promise (deceptive-practices risk)"
          tone="warn"
          items={promiseWarnings}
        />
      )}
      {factWarnings.length > 0 && (
        <List heading="Facts your research sources don't support" tone="warn" items={factWarnings} />
      )}
      {style.length > 0 && (
        <List heading="Writing tells (inauthentic-content risk)" tone="warn" items={style.map((f) => f.message)} />
      )}
      {audit && audit.findings.length > 0 && (
        <List
          heading={`Opinion audit (at generation${groundingSourceCount > 0 ? `, ${groundingSourceCount} research sources` : ""})`}
          tone="muted"
          items={audit.findings.map((f) => `${f.category}: ${f.note}`)}
        />
      )}
    </div>
  );
}