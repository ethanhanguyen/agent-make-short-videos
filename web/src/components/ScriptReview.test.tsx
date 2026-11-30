import { afterEach, describe, expect, it } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ScriptReview } from "./ScriptReview";
import type { SafetyFinding } from "@/lib/scriptSafety";

afterEach(cleanup);

const finding = (rule: string, message: string): SafetyFinding => ({ rule, message });

describe("ScriptReview", () => {
  it("pins render-blocking policy findings above everything else", () => {
    render(
      <ScriptReview
        issues={["2 paragraphs but 3 beats requested"]}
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
});
