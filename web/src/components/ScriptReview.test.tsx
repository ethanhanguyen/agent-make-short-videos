import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { ScriptReview } from "./ScriptReview";
import type { SafetyFinding } from "@/lib/scriptSafety";

afterEach(cleanup);

const finding = (rule: string, message: string): SafetyFinding => ({ rule, message });

const baseProps = {
  issues: [],
  promiseWarnings: [],
  policy: [],
  style: [],
  factWarnings: [],
  audit: null,
  groundingSourceCount: 0,
  score: 80,
};

describe("ScriptReview", () => {
  it("pins render-blocking policy findings above everything else", () => {
    render(
      <ScriptReview
        issues={["2 paragraphs but 3 beats requested"]}
        promiseWarnings={[]}
        policy={[finding("dangerous-howto", "Reads as instructions for a dangerous chemical mix.")]}
        style={[finding("delve", "“delve” is an AI-writing tell.")]}
        factWarnings={["“1912” doesn't appear in your research."]}
        audit={null}
        groundingSourceCount={0}
        score={40}
      />,
    );
    const review = screen.getByTestId("script-review");
    // severity order: blocking heading appears before structure/facts/style
    const blockingPos = review.innerHTML.indexOf("Blocks the render");
    const structurePos = review.innerHTML.indexOf("Structure");
    const factsPos = review.innerHTML.indexOf("Facts your research");
    const stylePos = review.innerHTML.indexOf("Writing tells");
    expect(blockingPos).toBeGreaterThan(-1);
    expect(blockingPos).toBeLessThan(structurePos);
    expect(structurePos).toBeLessThan(factsPos);
    expect(factsPos).toBeLessThan(stylePos);
    expect(screen.getByText("score 40/100")).toHaveClass("text-warn");
  });

  it("shows one green line for a clean scored script instead of silence", () => {
    render(
      <ScriptReview
        issues={[]}
        promiseWarnings={[]}
        policy={[]}
        style={[]}
        factWarnings={[]}
        audit={null}
        groundingSourceCount={0}
        score={100}
      />,
    );
    expect(screen.getByText("✓ passed every check")).toBeInTheDocument();
    expect(screen.getByText("score 100/100")).toHaveClass("text-ok");
  });

  it("labels the opinion audit with the research-source count", () => {
    render(
      <ScriptReview
        issues={[]}
        promiseWarnings={[]}
        policy={[]}
        style={[]}
        factWarnings={[]}
        audit={{ findings: [{ category: "fabricated", note: "The 30-day test claim is invented." }] }}
        groundingSourceCount={9}
        score={80}
      />,
    );
    expect(screen.getByText(/Opinion audit \(at generation, 9 research sources\)/)).toBeInTheDocument();
    expect(screen.getByText(/fabricated: The 30-day test claim is invented\./)).toBeInTheDocument();
  });

  it("hides the score line when nothing was scored", () => {
    render(
      <ScriptReview
        issues={[]}
        promiseWarnings={[]}
        policy={[]}
        style={[]}
        factWarnings={[]}
        audit={null}
        groundingSourceCount={0}
        score={null}
      />,
    );
    expect(screen.queryByText(/score \d+\/100/)).toBeNull();
    expect(screen.getByText("✓ passed every check")).toBeInTheDocument();
  });

  it("shows undelivered promise warnings as their own row (the invisible-80 fix)", () => {
    // The audited case: score 80, promise dim failed, nothing on screen said
    // why. The promise row must exist and sit before the fact/style rows.
    render(
      <ScriptReview
        issues={[]}
        promiseWarnings={[
          "Hook barely overlaps the title (1/4 content words).",
          "Title promises a ranking, but the script never orders anything.",
        ]}
        policy={[]}
        style={[]}
        factWarnings={["“1912” doesn't appear in your research."]}
        audit={null}
        groundingSourceCount={0}
        score={80}
      />,
    );
    const review = screen.getByTestId("script-review");
    expect(screen.getByText("Title promises a ranking, but the script never orders anything.")).toBeInTheDocument();
    const promisePos = review.innerHTML.indexOf("Title promise");
    expect(promisePos).toBeGreaterThan(-1);
    expect(promisePos).toBeLessThan(review.innerHTML.indexOf("Facts your research"));
    // a promise failure is not a clean script even with everything else green
    expect(screen.queryByText("✓ passed every check")).toBeNull();
  });
});

// ── "Fix flagged issues" button ─────────────────────────────────────────────
// The fix button is the action surface for every finding the panel lists:
// visible only when the parent can run a fix round AND something actionable
// exists, locked while the round runs, and never silent about its verdict.

describe("ScriptReview fix button", () => {
  it("shows the fix button when there are actionable findings and a handler", () => {
    render(
      <ScriptReview
        {...baseProps}
        factWarnings={["“2019” doesn't appear in your research."]}
        onFix={() => {}}
      />,
    );
    expect(screen.getByTestId("fix-issues")).toBeInTheDocument();
  });

  it("is hidden on a clean script even when a handler is wired", () => {
    render(<ScriptReview {...baseProps} score={100} onFix={() => {}} />);
    expect(screen.getByText("✓ passed every check")).toBeInTheDocument();
    expect(screen.queryByTestId("fix-issues")).toBeNull();
  });

  it("is hidden when the parent offers no handler (display-only contexts)", () => {
    render(
      <ScriptReview
        {...baseProps}
        factWarnings={["“2019” doesn't appear in your research."]}
      />,
    );
    expect(screen.queryByTestId("fix-issues")).toBeNull();
  });

  it("soft opinion-only audit findings do NOT earn the button (display-only categories)", () => {
    render(
      <ScriptReview
        {...baseProps}
        audit={{ findings: [{ category: "tone", note: "Reads a bit dry." }] }}
        onFix={() => {}}
      />,
    );
    expect(screen.queryByTestId("fix-issues")).toBeNull();
  });

  it("revise-loop audit categories (fabricated/deception) DO earn the button", () => {
    render(
      <ScriptReview
        {...baseProps}
        audit={{ findings: [{ category: "deception", note: "Title promises 5, script delivers 4." }] }}
        onFix={() => {}}
      />,
    );
    expect(screen.getByTestId("fix-issues")).toBeInTheDocument();
  });

  it("clicking calls onFix exactly once", () => {
    const onFix = vi.fn();
    render(
      <ScriptReview
        {...baseProps}
        factWarnings={["“2019” doesn't appear in your research."]}
        onFix={onFix}
      />,
    );
    fireEvent.click(screen.getByTestId("fix-issues"));
    expect(onFix).toHaveBeenCalledTimes(1);
  });

  it("locks and shows 'fixing…' while the round runs", () => {
    const onFix = vi.fn();
    render(
      <ScriptReview
        {...baseProps}
        factWarnings={["“2019” doesn't appear in your research."]}
        onFix={onFix}
        fixing
      />,
    );
    const btn = screen.getByTestId("fix-issues") as HTMLButtonElement;
    expect(btn).toBeDisabled();
    expect(btn.textContent).toContain("fixing…");
    fireEvent.click(btn);
    expect(onFix).not.toHaveBeenCalled(); // disabled buttons don't fire
  });

  it("renders the fix verdict so a failed round is never silent", () => {
    render(
      <ScriptReview
        {...baseProps}
        factWarnings={["“2019” doesn't appear in your research."]}
        onFix={() => {}}
        fixError="revision kept — no improvement over the current draft"
      />,
    );
    expect(screen.getByText(/Fix attempt: revision kept — no improvement/)).toBeInTheDocument();
  });

  it("shows no verdict line when the fix ran clean", () => {
    render(
      <ScriptReview
        {...baseProps}
        factWarnings={["“2019” doesn't appear in your research."]}
        onFix={() => {}}
        fixError={null}
      />,
    );
    expect(screen.queryByText(/Fix attempt:/)).toBeNull();
  });
});
