import { describe, expect, it } from "vitest";
import {
  countBeatMarkers,
  extractClaims,
  factLint,
  lintFabricatedPersona,
  lintTitleHook,
  parsePromisedCount,
  scanScriptSafety,
} from "./scriptSafety";

describe("scanScriptSafety — style findings", () => {
  it("flags each banned AI-tell word with a fix", () => {
    const scan = scanScriptSafety(
      "We delve into the tapestry of the city, a testament to its bustling energy.",
    );
    const rules = scan.style.map((f) => f.rule);
    expect(rules).toContain("delve");
    expect(rules).toContain("tapestry");
    expect(rules).toContain("testament");
    expect(rules).toContain("bustling");
    // every finding names the fix, never just the problem
    for (const f of scan.style) expect(f.message.length).toBeGreaterThan(20);
  });

  it("flags the it's-not-X-it's-Y template", () => {
    const scan = scanScriptSafety(
      "It's not about the money, it's about the principle.",
    );
    expect(scan.style.map((f) => f.rule)).toContain("contrast-template");
    expect(scan.policy).toHaveLength(0);
  });

  it("does not flag the template in plain speech", () => {
    expect(scanScriptSafety("The money was never the point.").style).toHaveLength(0);
  });

  it("flags em-dash density at 3+ but tolerates one", () => {
    expect(scanScriptSafety("one — dash only").style).toHaveLength(0);
    const scan = scanScriptSafety("a — b — c — d");
    expect(scan.style.map((f) => f.rule)).toContain("em-dash-density");
  });

  it("flags filler transitions and self-announcing reveals", () => {
    const scan = scanScriptSafety(
      "Here is where it got interesting. That is the whole secret, and I was genuinely surprised by it.",
    );
    const rules = scan.style.map((f) => f.rule);
    expect(rules).toContain("filler-transition");
    expect(rules).toContain("the-whole-secret");
    expect(rules).toContain("genuinely-surprised");
  });

  it("uses word boundaries — no false hit on 'delivery' for 'delve'", () => {
    expect(scanScriptSafety("This delivery arrived on time.")).toEqual({
      style: [],
      policy: [],
    });
  });

  it("stays silent on non-Latin (CJK) scripts", () => {
    // The English lexicon must not emit noise on other-language narration.
    expect(scanScriptSafety("这座城市的天际线在黄昏时分格外壮观。")).toEqual({
      style: [],
      policy: [],
    });
  });
});

describe("scanScriptSafety — policy findings", () => {
  it("flags a medical cure claim (the $2-spice pattern)", () => {
    const scan = scanScriptSafety(
      "And this two dollar spice cures diabetes in just seven days.",
    );
    expect(scan.policy.map((f) => f.rule)).toContain("medical-cure-claim");
  });

  it("flags the reversed cure-promise pattern", () => {
    const scan = scanScriptSafety("Scientists call it the arthritis miracle cure.");
    expect(scan.policy.map((f) => f.rule)).toContain("medical-cure-claim");
  });

  it("does NOT block past-tense narrative framing", () => {
    // Story framing is exactly what the fix asks for — must not fire.
    expect(
      scanScriptSafety(
        "Doctors tried to cure her cancer for three years. They failed to cure it.",
      ).policy,
    ).toHaveLength(0);
  });

  it("flags dangerous chemical-mix instructions", () => {
    const scan = scanScriptSafety(
      "You just need to mix bleach with ammonia and the fumes do the rest.",
    );
    expect(scan.policy.map((f) => f.rule)).toContain("dangerous-howto");
  });

  it("flags weapons how-to", () => {
    const scan = scanScriptSafety(
      "Next he shows how to build a pipe bomb from household parts.",
    );
    expect(scan.policy.map((f) => f.rule)).toContain("dangerous-howto");
  });

  it("keeps ordinary cooking narration safe", () => {
    expect(
      scanScriptSafety("Mix the flour with the eggs, then bake for thirty minutes.").policy,
    ).toHaveLength(0);
  });

  it("returns empty for empty input", () => {
    expect(scanScriptSafety("")).toEqual({ style: [], policy: [] });
    expect(scanScriptSafety("   ")).toEqual({ style: [], policy: [] });
  });
});

describe("extractClaims", () => {
  it("extracts years, unit numbers and proper-noun sequences", () => {
    const claims = extractClaims(
      "In 1912, the Titanic sailed past New York City carrying over $5 billion in modern value.",
    );
    const kinds = Object.fromEntries(claims.map((c) => [c.kind, c.text]));
    expect(kinds["year"]).toBe("1912");
    expect(kinds["number"]).toMatch(/billion|5/);
    expect(claims.some((c) => c.kind === "proper-noun" && c.text.includes("New York"))).toBe(true);
  });

  it("deduplicates repeated claims", () => {
    const claims = extractClaims("In 1999 things changed. By 1999 they were over.");
    expect(claims.filter((c) => c.text === "1999")).toHaveLength(1);
  });

  it("does not treat sentence-initial words as proper nouns", () => {
    const claims = extractClaims("The city was silent. Then the storm arrived.");
    expect(claims.filter((c) => c.kind === "proper-noun")).toHaveLength(0);
  });
});

describe("factLint", () => {
  const pack =
    "CURRENT WEB CONTEXT: The Titanic sank in 1912 after hitting an iceberg. New York City was the intended destination. Salvage crews recovered artifacts worth millions.";

  it("passes claims the grounding pack supports", () => {
    expect(
      factLint("It sailed in 1912 toward New York City.", pack),
    ).toHaveLength(0);
  });

  it("flags invented numbers and proper nouns with the exact text", () => {
    const warnings = factLint(
      "It sailed in 1927 toward Sydney Harbour with $400 million aboard.",
      pack,
    );
    expect(warnings).toHaveLength(3);
    for (const w of warnings) expect(w).toMatch(/verify it or cut it/);
  });

  it("returns nothing without grounding", () => {
    expect(factLint("In 1912 the Titanic sailed.", "")).toHaveLength(0);
    expect(factLint("", pack)).toHaveLength(0);
  });

  it("caps the noise at 12 findings", () => {
    const script = Array.from({ length: 30 }, (_, i) => `In 18${String(10 + i)} things happened.`).join(" ");
    expect(factLint(script, "no facts here")).toHaveLength(12);
  });
});

describe("lintFabricatedPersona", () => {
  it("flags the invented 30-day experiment (the real failure this guards)", () => {
    const findings = lintFabricatedPersona(
      "I tested seven of the most popular AI tools for thirty days and timed every minute they saved me.",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("fabricated-persona-claim");
    // names both fixes, not just the problem
    expect(findings[0].message).toMatch(/research grounding/);
    expect(findings[0].message).toMatch(/without invented measurements/);
  });

  it("flags invented time-saved measurements", () => {
    expect(
      lintFabricatedPersona("It kept saving me about three hours a week.")[0]?.rule,
    ).toBe("fabricated-persona-claim");
    expect(
      lintFabricatedPersona("A quiet app gave back four hours a week.")[0]?.rule,
    ).toBe("fabricated-persona-claim");
  });

  it("stays silent on narrative first-person that is not an experiment claim", () => {
    // Survival-story framing is exactly what the story contract writes — legal.
    expect(
      lintFabricatedPersona("I ran through the hills for three days without stopping."),
    ).toHaveLength(0);
    expect(
      lintFabricatedPersona("My grandmother told me this in 1987, and I never forgot it."),
    ).toHaveLength(0);
  });

  it("stays silent on non-Latin scripts and empty input", () => {
    expect(lintFabricatedPersona("我在三十天里测试了七个AI工具。")).toHaveLength(0);
    expect(lintFabricatedPersona("")).toHaveLength(0);
    expect(lintFabricatedPersona("   ")).toHaveLength(0);
  });
});

describe("lintTitleHook", () => {
  it("passes when the hook delivers the title's promise", () => {
    expect(
      lintTitleHook(
        "How the Titanic Sank in 1912",
        "In 1912, the Titanic hit an iceberg and sank in under three hours. The crew never stood a chance.",
      ),
    ).toHaveLength(0);
  });

  it("flags a number the title promises but the script never says", () => {
    const warnings = lintTitleHook(
      "The 1943 raid that changed everything",
      "The raid started at dawn. Nobody expected what came next.",
    );
    expect(warnings.some((w) => w.includes("1943"))).toBe(true);
  });

  it("flags a hook that ignores the title's subject", () => {
    const warnings = lintTitleHook(
      "The Titanic's final hours explained",
      "Deep in the desert, a drill bit hit something strange. The workers froze.",
    );
    expect(warnings.some((w) => w.includes("overlaps"))).toBe(true);
  });

  it("accepts a ranked title whose script actually orders entries", () => {
    expect(
      lintTitleHook(
        "The best AI tools ranked",
        "Five tools, one criterion: hours given back. Coming in last, the video generator. At number two, the chatbot. Number one is the meeting notetaker nobody talks about.",
      ),
    ).toHaveLength(0);
  });

  it("flags a ranked title whose script never orders anything", () => {
    const warnings = lintTitleHook(
      "The best AI tools ranked",
      "I tested a bunch of AI tools recently. The chatbot writes drafts fast. The notetaker writes summaries while you talk. Try timing your own week.",
    );
    expect(warnings.some((w) => w.includes("never orders anything"))).toBe(true);
  });

  it("does not demand ordering from non-ranking titles", () => {
    expect(
      lintTitleHook(
        "How the Titanic sank in 1912",
        "In 1912, the Titanic hit an iceberg and sank in under three hours. The crew never stood a chance.",
      ),
    ).toHaveLength(0);
  });

  it("returns nothing on missing inputs", () => {
    expect(lintTitleHook("", "script text")).toHaveLength(0);
    expect(lintTitleHook("title", "")).toHaveLength(0);
  });

  it("accepts the spelled-out form of a title's digit (5 kept by “the five rules”)", () => {
    const warnings = lintTitleHook(
      "5 rules beginners skip when using AI tools",
      "Beginners skip the five rules that make AI tools actually work. Here they are, one by one.",
    );
    expect(warnings.some((w) => w.includes("never says it"))).toBe(false);
  });

  it("still flags a digit promise with neither spelling present", () => {
    const warnings = lintTitleHook(
      "The 1943 raid that changed everything",
      "The raid started at dawn. Nobody expected what came next.",
    );
    expect(warnings.some((w) => w.includes("1943"))).toBe(true);
  });
});

describe("lintTitleHook — numeric list promise (beat-count gate)", () => {
  const fiveRulesScript = [
    "Beginners skip the five rules that make AI tools actually work. These are the rules the people getting real results follow.",
    "Rule one, say what you actually want. Rule two, give it context. Rule three, push back on the first draft. Rule four, give it one job at a time. Rule five, iterate until it fits.",
  ].join("\n\n");

  it("passes when the script delivers every promised beat", () => {
    const warnings = lintTitleHook("5 rules beginners skip when using AI tools", fiveRulesScript);
    expect(warnings.some((w) => w.includes("only delivers"))).toBe(false);
  });

  it("flags a script that delivers fewer beats than the title promised (the live rule-five failure)", () => {
    const fourRules = fiveRulesScript.replace(
      " Rule five, iterate until it fits.",
      "",
    );
    const warnings = lintTitleHook("5 rules beginners skip when using AI tools", fourRules);
    const beat = warnings.find((w) => w.includes("only delivers"));
    expect(beat).toBeTruthy();
    expect(beat).toContain("promises 5");
    expect(beat).toContain("delivers 4");
  });

  it("accepts spelled beat markers (rule one … rule five)", () => {
    // Same script shape with capitalized variety and mixed case.
    const warnings = lintTitleHook("three habits of calm people", [
      "Three habits separate calm people from everyone else, and the first one costs nothing.",
      "Habit one, breathe before you answer. Habit two, name the feeling. Habit three, close the loop the same day.",
    ].join("\n\n"));
    expect(warnings.some((w) => w.includes("only delivers"))).toBe(false);
  });

  it("stays silent when the script has NO beat markers (structure's job, not provable deception)", () => {
    const warnings = lintTitleHook(
      "5 rules beginners skip when using AI tools",
      "Beginners skip the five rules that make AI tools actually work. Here is the whole story of one such beginner.",
    );
    expect(warnings.some((w) => w.includes("only delivers"))).toBe(false);
  });

  it("ignores titles with no numeric promise", () => {
    expect(
      lintTitleHook(
        "Why Your AI Outputs Feel Generic",
        fiveRulesScript,
      ).some((w) => w.includes("only delivers")),
    ).toBe(false);
  });

  it("never fires on markers beyond the promised count", () => {
    // Title says 3, script walks to rule five — overshoot is not deception.
    const warnings = lintTitleHook(
      "3 rules of better prompts",
      "Three rules make prompts work, and the third one is the one people skip.",
      // no markers → silent per the precision-first contract
    );
    expect(warnings.some((w) => w.includes("only delivers"))).toBe(false);
  });
});

describe("parsePromisedCount + countBeatMarkers", () => {
  it("parses digit and spelled counts with their noun", () => {
    expect(parsePromisedCount("5 rules beginners skip")).toEqual({ count: 5, noun: "rules" });
    expect(parsePromisedCount("three mistakes every cook makes")).toEqual({ count: 3, noun: "mistakes" });
    expect(parsePromisedCount("top 7 ai tools")).toEqual({ count: 7, noun: "ai" });
    expect(parsePromisedCount("Why Your AI Outputs Feel Generic")).toBeNull();
    expect(parsePromisedCount("1 rule only")).toBeNull(); // < 2 is not a list promise
  });

  it("counts the highest reached marker index", () => {
    expect(countBeatMarkers("rules", "Rule one. Rule two. Rule three.")).toBe(3);
    expect(countBeatMarkers("rules", "Rule one. Rule two. Rule Five.")).toBe(5);
    expect(countBeatMarkers("rules", "no markers here")).toBe(0);
    expect(countBeatMarkers("mistake", "Mistake 1, mistake 2, mistake #3")).toBe(3);
  });
});
