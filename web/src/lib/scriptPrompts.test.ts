import { describe, expect, it } from "vitest";
import {
  AVOID_RULES_PREFIX,
  composeUserScriptPrompt,
  QUALITY_CRITERIA,
} from "./scriptPrompts";

describe("composeUserScriptPrompt", () => {
  it("returns empty when nothing is set", () => {
    expect(composeUserScriptPrompt("", "", [])).toBe("");
  });

  it("keeps only the free-text override when set alone", () => {
    expect(composeUserScriptPrompt("punchy hooks", "", [])).toBe("punchy hooks");
  });

  it("appends the not-to-do list with the declared prefix", () => {
    const out = composeUserScriptPrompt("punchy hooks", "no clichés", []);
    expect(out).toBe(`punchy hooks\n${AVOID_RULES_PREFIX}no clichés`);
  });

  it("appends only the selected quality bars, in declared order", () => {
    const out = composeUserScriptPrompt("", "", ["viral", "factual"]);
    const lines = out.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(QUALITY_CRITERIA[0].block); // factual first (declared order)
    expect(lines[1]).toBe(QUALITY_CRITERIA[2].block); // viral second
  });

  it("composes all three add-on kinds", () => {
    const out = composeUserScriptPrompt("override", "no filler", ["authentic"]);
    expect(out.split("\n")).toEqual([
      "override",
      `${AVOID_RULES_PREFIX}no filler`,
      QUALITY_CRITERIA[1].block,
    ]);
  });

  it("ignores whitespace-only input", () => {
    expect(composeUserScriptPrompt("  ", "  ", [])).toBe("");
  });
});
