import { describe, expect, it } from "vitest";
import {
  AVOID_RULES_PREFIX,
  BANNED_STYLE_RULE,
  composeUserScriptPrompt,
  NARRATIVE_SYSTEM_PROMPT,
  QUALITY_CRITERIA,
  SAFETY_FRAMING_RULES,
} from "./scriptPrompts";
import { ENGINE_MAX_SYSTEM_PROMPT_CHARS } from "./constants";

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

describe("NARRATIVE_SYSTEM_PROMPT — safety contract", () => {
  it("carries the monetization-safety framing rules in the system layer", () => {
    // Safety must live in the system prompt (never the droppable user block).
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(SAFETY_FRAMING_RULES);
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("alleged");
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("history, stories or what people believed");
  });

  it("bans the AI-tell lexicon in the prompt (scanner is the backstop)", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(BANNED_STYLE_RULE);
    for (const word of ["delve", "tapestry", "testament", "em dashes"]) {
      expect(NARRATIVE_SYSTEM_PROMPT).toContain(word);
    }
  });

  it("requires real specifics and one owned opinion (authenticity fix)", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("names, dates and numbers");
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("opinion");
  });

  it("stays inside the engine's 8000-char system-prompt cap even with persona headroom", () => {
    expect(NARRATIVE_SYSTEM_PROMPT.length).toBeLessThan(ENGINE_MAX_SYSTEM_PROMPT_CHARS - 1500);
  });
});
