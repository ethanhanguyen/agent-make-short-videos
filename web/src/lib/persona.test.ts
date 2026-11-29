import { describe, expect, it } from "vitest";
import {
  composePersonaBlock,
  composeSystemPrompt,
  PERSONA_MAX_CHARS,
} from "./persona";

describe("composePersonaBlock", () => {
  it("returns empty string for blank personas", () => {
    expect(composePersonaBlock("")).toBe("");
    expect(composePersonaBlock("   \n  ")).toBe("");
  });

  it("wraps the persona with usage instructions and trims", () => {
    const block = composePersonaBlock("  Deadpan, skeptical, hates hype.  ");
    expect(block).toContain("CHANNEL VOICE");
    expect(block).toContain("Deadpan, skeptical, hates hype.");
    // instructions exist so the model knows the takes must surface as opinion
    expect(block).toContain("opinion");
  });

  it("clamps an overlong persona to the declared cap", () => {
    const block = composePersonaBlock("x".repeat(PERSONA_MAX_CHARS + 500));
    const personaLine = block.split("\n").at(-1)!;
    expect(personaLine.length).toBe(PERSONA_MAX_CHARS);
  });
});

describe("composeSystemPrompt", () => {
  it("returns the base unchanged when no persona is set", () => {
    expect(composeSystemPrompt("BASE", "")).toBe("BASE");
    expect(composeSystemPrompt("BASE", "   ")).toBe("BASE");
  });

  it("appends the persona block after the base", () => {
    const out = composeSystemPrompt("BASE", "grumpy historian");
    expect(out.startsWith("BASE\n\nCHANNEL VOICE")).toBe(true);
    expect(out.endsWith("grumpy historian")).toBe(true);
  });

  it("never exceeds the engine system-prompt cap", () => {
    const base = "B".repeat(7000);
    const out = composeSystemPrompt(base, "p".repeat(PERSONA_MAX_CHARS), 8000);
    expect(out.length).toBeLessThanOrEqual(8000);
  });
});
