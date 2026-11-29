import { describe, expect, it } from "vitest";
import {
  checkPersonaAdherence,
  composePersonaBlock,
  composeSystemPrompt,
  isEmptyPersona,
  parsePersona,
  personaValidationError,
  PERSONA_MIN_TAKES,
  PERSONA_TAKE_MAX_CHARS,
} from "./persona";

const FULL: { voice: string; takes: string[]; signature: string } = {
  voice: "Deadpan, present tense, second person, sentences under 12 words.",
  takes: [
    "Hype culture is a scam sold to desperate beginners",
    "Cheap tools beat expensive gear every single time",
    "Nobody reads manuals and everybody should",
  ],
  signature: "Anyway, that's the uncomfortable question.",
};

describe("parsePersona", () => {
  it("parses a v2 object", () => {
    const p = parsePersona(FULL);
    expect(p.voice).toBe(FULL.voice);
    expect(p.takes).toEqual(FULL.takes);
    expect(p.signature).toBe(FULL.signature);
  });

  it("migrates a legacy freeform string into the voice field", () => {
    expect(parsePersona("Old freeform persona")).toEqual({
      voice: "Old freeform persona",
      takes: [],
      signature: "",
    });
  });

  it("degrades malformed input to empty, never throws", () => {
    expect(parsePersona(null)).toEqual({ voice: "", takes: [], signature: "" });
    expect(parsePersona(42)).toEqual({ voice: "", takes: [], signature: "" });
    expect(parsePersona({ takes: "not-an-array" })).toEqual({ voice: "", takes: [], signature: "" });
  });

  it("clamps takes count and length", () => {
    const p = parsePersona({
      ...FULL,
      takes: [...FULL.takes, "t".repeat(PERSONA_TAKE_MAX_CHARS + 100), "extra1", "extra2"],
    });
    expect(p.takes).toHaveLength(6);
    expect(p.takes[3].length).toBe(PERSONA_TAKE_MAX_CHARS);
  });

  it("strips empty takes", () => {
    expect(parsePersona({ ...FULL, takes: ["  ", "real take"] }).takes).toEqual(["real take"]);
  });
});

describe("isEmptyPersona / personaValidationError", () => {
  it("treats the empty persona as feature-off (always valid)", () => {
    expect(isEmptyPersona(parsePersona({}))).toBe(true);
    expect(personaValidationError(parsePersona({}))).toBeNull();
    expect(personaValidationError(parsePersona(""))).toBeNull();
  });

  it("rejects 1–2 takes with the fix named", () => {
    const err = personaValidationError({ ...FULL, takes: FULL.takes.slice(0, 2) });
    expect(err).toContain(`at least ${PERSONA_MIN_TAKES} standing takes`);
  });

  it("accepts the full persona", () => {
    expect(personaValidationError(FULL)).toBeNull();
  });

  it("rejects takes without a voice description", () => {
    const err = personaValidationError({ voice: "", takes: FULL.takes, signature: "" });
    expect(err).toContain("voice description");
  });
});

describe("composePersonaBlock", () => {
  it("returns empty for empty personas", () => {
    expect(composePersonaBlock(parsePersona({}))).toBe("");
    expect(composePersonaBlock(parsePersona(""))).toBe("");
  });

  it("wraps voice, numbered takes and the signature instruction", () => {
    const block = composePersonaBlock(parsePersona(FULL));
    expect(block).toContain("CHANNEL VOICE");
    expect(block).toContain(`Voice: ${FULL.voice}`);
    expect(block).toContain("1. Hype culture is a scam sold to desperate beginners");
    expect(block).toContain('Signature: end the script with this exact ritual line:');
    expect(block).toContain(FULL.signature);
  });
});

describe("composeSystemPrompt", () => {
  it("returns the base unchanged when no persona is set", () => {
    expect(composeSystemPrompt("BASE", {})).toBe("BASE");
    expect(composeSystemPrompt("BASE", "")).toBe("BASE");
  });

  it("appends the persona block after the base", () => {
    const out = composeSystemPrompt("BASE", FULL);
    expect(out.startsWith("BASE\n\nCHANNEL VOICE")).toBe(true);
    expect(out.endsWith(`${FULL.signature}"`)).toBe(true);
  });

  it("never exceeds the engine system-prompt cap", () => {
    const base = "B".repeat(7000);
    const out = composeSystemPrompt(base, { ...FULL, voice: "v".repeat(1500) }, 8000);
    expect(out.length).toBeLessThanOrEqual(8000);
  });
});

describe("checkPersonaAdherence", () => {
  const scriptWithTake =
    "Hype culture is a scam sold to desperate beginners, and the receipts prove it. The gear list cost forty dollars and beat the studio rig. Anyway, that's the uncomfortable question.";

  it("passes a script that cites a take and lands the signature", () => {
    expect(checkPersonaAdherence(scriptWithTake, FULL)).toEqual([]);
  });

  it("flags when no standing take surfaced", () => {
    const findings = checkPersonaAdherence(
      "The old mill stood empty for thirty years. One morning the lights returned.",
      FULL,
    );
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain("persona-take-missing");
    expect(rules).toContain("persona-signature-missing");
  });

  it("is paraphrase-tolerant (take reworded still counts)", () => {
    const reworded =
      "Hype culture is basically a scam for desperate beginners, and the cheap tools proved it. Anyway, that's the uncomfortable question.";
    expect(checkPersonaAdherence(reworded, FULL)).toEqual([]);
  });

  it("stays silent when the persona is empty", () => {
    expect(checkPersonaAdherence("Any script at all.", {})).toEqual([]);
    expect(checkPersonaAdherence("", FULL)).toEqual([]);
  });
});
