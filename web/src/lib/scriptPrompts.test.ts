import { describe, expect, it } from "vitest";
import {
  AVOID_RULES_PREFIX,
  BANNED_STYLE_RULE,
  composePromptBlocks,
  composeUserScriptPrompt,
  autoModeForTopic,
  discoveryModeFor,
  NARRATIVE_SYSTEM_PROMPT,
  QUALITY_CRITERIA,
  RANKING_SYSTEM_PROMPT,
  rankingShapeBlockFor,
  SAFETY_FRAMING_RULES,
  SCRIPT_MODE_HINTS,
} from "./scriptPrompts";
import { ENGINE_MAX_SYSTEM_PROMPT_CHARS, ENGINE_MAX_SCRIPT_PROMPT_CHARS, USER_PROMPT_BUDGET_CHARS } from "./constants";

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

  it("carries the anti-fabrication rule (invented measurements are banned)", () => {
    expect(SAFETY_FRAMING_RULES).toContain("never present invented specifics as real measurements");
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("never present invented specifics as real measurements");
    // The rule names the exact failure shape it bans — the invented experiment.
    expect(SAFETY_FRAMING_RULES).toContain("I tested X for 30 days");
  });

  it("carries the ranking contract for listicle topics", () => {
    expect(RANKING_SYSTEM_PROMPT).toContain("Short-Form Ranking Script Writer");
    // the deliverable structure: count + criterion in the hook, named entries,
    // #1 payoff — the exact shape the story contract could not express
    expect(RANKING_SYSTEM_PROMPT).toContain("how many items are ranked AND the criterion");
    expect(RANKING_SYSTEM_PROMPT).toContain("NAMES its items");
    expect(RANKING_SYSTEM_PROMPT).toContain("reveal the #1 item");
    // the entry rule must be COMPATIBLE with the 40–80-word budget: the old
    // "one paragraph per entry" instruction crammed 5 entries into one
    // 100+-word paragraph at paragraphs=3 (the audited 60/100 structure hit)
    expect(RANKING_SYSTEM_PROMPT).toContain("group the ranked items");
    expect(RANKING_SYSTEM_PROMPT).toContain("Roughly two entries per paragraph");
    expect(RANKING_SYSTEM_PROMPT).not.toContain("one paragraph per entry");
    // the broken merge rule ("drop middle entries" → zero entries at 3
    // paragraphs) is replaced by an honest count adjustment
    expect(RANKING_SYSTEM_PROMPT).toContain("rank fewer items");
    expect(RANKING_SYSTEM_PROMPT).not.toContain("drop middle entries");
    // never invent rankings/test results — the fabricated-persona guard at
    // the prompt layer, tuned to the ranking shape
    expect(RANKING_SYSTEM_PROMPT).toContain("never invent test results, measurements or rankings");
    // pipeline-safe constraints mirrored from the engine default
    expect(RANKING_SYSTEM_PROMPT).toContain(SAFETY_FRAMING_RULES);
    expect(RANKING_SYSTEM_PROMPT).toContain(BANNED_STYLE_RULE);
  });

  it("backs the ranking deliverable server-side when narrative mode runs a claim-dense topic", () => {
    // the audited 60/100 case: client routing stale → story contract ran a
    // ranking topic with no deliverable pressure anywhere
    const block = rankingShapeBlockFor(true, "narrative");
    expect(block).toContain("This topic promises a ranking");
    expect(block).toContain("order the entries");
    expect(block).toContain("40–80 spoken words");
    // the ranking contract IS the deliverable — no duplicate pressure
    expect(rankingShapeBlockFor(true, "ranking")).toBe("");
    // non-claim-dense topics keep the story contract untouched; explainer
    // gets the pressure too (a "ranked" explainer must still deliver one)
    expect(rankingShapeBlockFor(false, "narrative")).toBe("");
    expect(rankingShapeBlockFor(false, "ranking")).toBe("");
    expect(rankingShapeBlockFor(false, "explainer")).toBe("");
    expect(rankingShapeBlockFor(true, "explainer")).toContain("This topic promises a ranking");
  });

  it("keeps every mode prompt inside the engine's system-prompt cap", () => {
    for (const prompt of [NARRATIVE_SYSTEM_PROMPT, RANKING_SYSTEM_PROMPT]) {
      expect(prompt.length).toBeLessThan(ENGINE_MAX_SYSTEM_PROMPT_CHARS - 1500);
    }
  });

  it("routes discovery types to the right script contract", () => {
    // ranking ideas get the ranking contract; everything else — including
    // unknown/absent types from older discovery runs — keeps the story one
    expect(discoveryModeFor("ranking")).toBe("ranking");
    expect(discoveryModeFor("story")).toBe("narrative");
    expect(discoveryModeFor("howto")).toBe("narrative");
    expect(discoveryModeFor("news")).toBe("narrative");
    expect(discoveryModeFor(undefined)).toBe("narrative");
    expect(discoveryModeFor("garbage")).toBe("narrative");
  });

  it("documents every script mode for the picker", () => {
    for (const mode of ["narrative", "ranking", "explainer"] as const) {
      expect(SCRIPT_MODE_HINTS[mode].length).toBeGreaterThan(20);
    }
  });

  it("routes manually typed topics by claim density (the invisible-story fix)", () => {
    // The audited case: a ranking topic typed manually stayed narrative —
    // the story contract produced anecdote mush wearing a ranking title.
    expect(autoModeForTopic("The best AI tools ranked: which ones actually save you time")).toBe("ranking");
    expect(autoModeForTopic("5 best travel apps for solo trips")).toBe("ranking");
    // narrative topics keep the story contract
    expect(autoModeForTopic("How the Titanic sank in 1912")).toBe("narrative");
    expect(autoModeForTopic("The heist that fooled the police")).toBe("narrative");
    // non-Latin + empty topics never route to ranking (scope rule)
    expect(autoModeForTopic("十大最佳AI工具排名")).toBe("narrative");
    expect(autoModeForTopic("")).toBe("narrative");
  });

  it("stays inside the engine's 8000-char system-prompt cap even with persona headroom", () => {
    expect(NARRATIVE_SYSTEM_PROMPT.length).toBeLessThan(ENGINE_MAX_SYSTEM_PROMPT_CHARS - 1500);
  });
});

describe("composePromptBlocks", () => {
  it("joins blocks in the fixed display order, nothing dropped when it fits", () => {
    const { prompt, droppedBlocks, hardClamped } = composePromptBlocks({
      contracts: [{ id: "delivery", text: "DELIVERY" }],
      user: "USER",
      grounding: "GROUNDING",
      context: "CONTEXT",
      variant: "VARIANT",
    });
    expect(prompt).toBe(["DELIVERY", "USER", "GROUNDING", "CONTEXT", "VARIANT"].join("\n\n"));
    expect(droppedBlocks).toEqual([]);
    expect(hardClamped).toBe(false);
  });

  it("drops lowest-priority first: variant → context → grounding, never contracts", () => {
    const { prompt, droppedBlocks } = composePromptBlocks({
      contracts: [{ id: "delivery", text: "DELIVERY" }],
      user: "u".repeat(USER_PROMPT_BUDGET_CHARS),
      grounding: "g".repeat(700),
      context: "c".repeat(600),
      variant: "v".repeat(400),
    });
    expect(prompt.startsWith("DELIVERY")).toBe(true);
    expect(prompt).toContain("u"); // user survives
    expect(prompt).not.toContain("vvv");
    expect(prompt).not.toContain("ccc");
    expect(prompt).not.toContain("ggg"); // grounding is the last droppable — also cut here
    expect(droppedBlocks).toEqual(["variant", "context", "grounding"]);
  });

  it("hard-clamps only when the never-droppable contracts alone overflow the cap", () => {
    const { prompt, hardClamped, droppedBlocks } = composePromptBlocks({
      contracts: [{ id: "delivery", text: "D".repeat(ENGINE_MAX_SCRIPT_PROMPT_CHARS) }],
      user: "u".repeat(USER_PROMPT_BUDGET_CHARS),
    });
    expect(droppedBlocks).toEqual([]); // nothing droppable was present
    expect(hardClamped).toBe(true);
    expect(prompt.length).toBe(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
  });

  it("skips empty blocks entirely (no stray separators)", () => {
    const { prompt } = composePromptBlocks({ user: "only", context: "" });
    expect(prompt).toBe("only");
  });
});
