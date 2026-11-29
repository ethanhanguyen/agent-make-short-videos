import { describe, expect, it } from "vitest";
import {
  checkNarrativeScript,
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
