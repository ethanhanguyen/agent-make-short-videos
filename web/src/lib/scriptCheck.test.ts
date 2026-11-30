import { describe, expect, it } from "vitest";
import {
  checkNarrativeScript,
  checkRankingScript,
  isHookOnlyScript,
  scriptStartsWithHook,
} from "./scriptCheck";

const HOOK = "The best AI tools ranked: which ones actually save you time";

describe("scriptStartsWithHook", () => {
  it("matches the exact hook", () => {
    expect(scriptStartsWithHook(HOOK, HOOK)).toBe(true);
  });

  it("matches across case and punctuation differences", () => {
    expect(scriptStartsWithHook("the best ai tools ranked which ones actually save you time", HOOK)).toBe(true);
    expect(scriptStartsWithHook("THE BEST AI TOOLS RANKED — which ones ACTUALLY save you time!", HOOK)).toBe(true);
  });

  it("matches when the hook is followed by more beats", () => {
    expect(scriptStartsWithHook(`${HOOK}\n\nSome setup beat.`, HOOK)).toBe(true);
  });

  it("does not match a paraphrase", () => {
    expect(scriptStartsWithHook("Here's the truth about the best AI tools.", HOOK)).toBe(false);
  });

  it("does not match an unrelated script", () => {
    expect(scriptStartsWithHook("Some narration body.", HOOK)).toBe(false);
  });

  it("does not match an empty script or empty hook", () => {
    expect(scriptStartsWithHook("", HOOK)).toBe(false);
    expect(scriptStartsWithHook("Any script", "")).toBe(false);
  });
});

describe("isHookOnlyScript", () => {
  it("is true when the script is exactly the hook", () => {
    expect(isHookOnlyScript(HOOK, HOOK)).toBe(true);
  });

  it("survives case and punctuation drift", () => {
    expect(isHookOnlyScript("The best AI tools ranked which ones actually save you time", HOOK)).toBe(true);
  });

  it("is false once any other content exists (extra beat)", () => {
    expect(isHookOnlyScript(`${HOOK}\n\nSetup beat.`, HOOK)).toBe(false);
  });

  it("is false when the beat extends the hook", () => {
    expect(isHookOnlyScript(`${HOOK} and more words`, HOOK)).toBe(false);
  });

  it("is false for an empty hook", () => {
    expect(isHookOnlyScript(HOOK, "")).toBe(false);
  });
});

describe("checkNarrativeScript regression guard", () => {
  // The hook-only swap happens in page.tsx, not in the gate itself — the gate
  // must keep scoring a short single-beat script exactly as before.
  it("still warns on a single short beat", () => {
    const issues = checkNarrativeScript({ script: HOOK, requestedParagraphs: 3 });
    expect(issues.length).toBeGreaterThanOrEqual(2);
    expect(issues.some((i) => i.includes("3 beats requested"))).toBe(true);
  });
});

describe("checkRankingScript", () => {
  // 46 + 56 + 44 words ≈ 60s spoken — inside the 40–80 per-beat budget and
  // the 40–90s duration window, so only the ranking-specific checks decide.
  const GOOD = [
    "Five AI tools, ranked by the hours they actually give back, not by hype. I judged each one on the same boring test: how much repetitive weekly work it removes, and whether the setup eats the time it saves. The winner is not the one trending.",
    "Coming in last is the AI video generator everyone posts about. It wins on spectacle and loses on the calendar: prompt tweaking eats far more time than the clip is worth for a weekly workload. At number four, the general chatbot: reliable drafting help, but most people already use it, so the marginal hours are thin.",
    "That brings us to number one: the meeting notetaker. It writes the summary while you just talk, so the saving repeats every single week with zero effort. Pick your most repetitive chore this Monday, hand it to the boring tool, and time it yourself.",
  ].join("\n\n");

  it("passes a script that states the count, orders the entries and lands #1", () => {
    expect(checkRankingScript({ script: GOOD, requestedParagraphs: 3 })).toEqual([]);
  });

  it("flags a hook that never states the count or criterion", () => {
    const script = [
      "Let me tell you about my month with software. It was a journey with ups and downs and lessons about work, time, attention and the strange economics of modern productivity tools.",
      GOOD.split("\n\n")[1],
      GOOD.split("\n\n")[2],
    ].join("\n\n");
    const issues = checkRankingScript({ script, requestedParagraphs: 3 });
    expect(issues.some((i) => i.includes("never states what is ranked"))).toBe(true);
  });

  it("flags a body with no ordering under a ranking contract", () => {
    const script = [
      GOOD.split("\n\n")[0],
      "One tool writes clean drafts in minutes and never complains, which makes the writing half of the job feel lighter and leaves the afternoon free for everything else on the list.",
      "Another tool handles the meeting notes quietly in the background, so the action items exist before the coffee is even cold and nobody argues about who said what.",
    ].join("\n\n");
    const issues = checkRankingScript({ script, requestedParagraphs: 3 });
    expect(issues.some((i) => i.includes("No ranking order in the body"))).toBe(true);
  });

  it("keeps the shared beat hygiene (count, budget, duration)", () => {
    const issues = checkRankingScript({ script: "One ranked item only.", requestedParagraphs: 3 });
    expect(issues.some((i) => i.includes("3 beats requested"))).toBe(true);
    expect(issues.some((i) => i.includes("under 40 words"))).toBe(true);
  });

  it("returns the empty-script sentinel", () => {
    expect(checkRankingScript({ script: "" })).toEqual(["Script is empty."]);
  });
});
