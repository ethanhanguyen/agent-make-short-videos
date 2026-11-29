import { describe, expect, it } from "vitest";
import {
  hashText,
  hoursSince,
  relativeAge,
  snapshotCopilotInputs,
  stalenessIssues,
  type CopilotInputs,
  type CopilotProvenance,
} from "./provenance";

// Freshness contract for the co-pilot: every generated artifact records which
// inputs produced it, and stalenessIssues() names exactly what drifted. The
// key set is deliberately narrow (voiceRate/groundContext excluded — see
// provenance.ts) so the warning stays trustworthy.

const inputs = (over: Partial<CopilotInputs> = {}): CopilotInputs => ({
  topic: "Black Friday AI deals are mostly fake",
  appliedKeyword: "ai subscription deals",
  appliedSubject: "Black Friday AI deals are mostly fake",
  evidenceTitles: ["Deal sites exaggerate discounts"],
  language: "en",
  scriptMode: "narrative",
  paragraphNumber: 3,
  promptHash: "abc",
  ...over,
});

const snap = (over: Partial<CopilotProvenance> = {}): CopilotProvenance => ({
  ...inputs(),
  at: 1_000,
  source: "generate",
  ...over,
});

describe("hashText", () => {
  it("is stable and input-sensitive", () => {
    expect(hashText("hello")).toBe(hashText("hello"));
    expect(hashText("hello")).not.toBe(hashText("hellp"));
    expect(hashText("")).not.toBe(hashText("x"));
  });
});

describe("relativeAge / hoursSince", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  it("formats compact ages; null on unparsable input", () => {
    expect(relativeAge("2026-11-29T12:00:30Z", now)).toBe("just now");
    expect(relativeAge("2026-11-29T11:30:00Z", now)).toBe("30m ago");
    expect(relativeAge("2026-11-29T10:00:00Z", now)).toBe("2h ago");
    expect(relativeAge("2026-11-27T12:00:00Z", now)).toBe("2d ago");
    expect(relativeAge("not-a-date", now)).toBeNull();
  });
  it("hoursSince never goes negative; null on garbage", () => {
    expect(hoursSince("2026-11-30T12:00:00Z", now)).toBe(0);
    expect(hoursSince("2026-11-28T12:00:00Z", now)).toBe(24);
    expect(hoursSince("garbage", now)).toBeNull();
  });
});

describe("stalenessIssues", () => {
  it("is empty when nothing drifted", () => {
    expect(stalenessIssues(inputs(), snap())).toEqual([]);
  });

  it("names a topic change", () => {
    const issues = stalenessIssues(inputs({ topic: "A different topic entirely" }), snap());
    expect(issues.length).toBe(1);
    expect(issues[0]).toMatch(/topic changed/);
  });

  it("treats whitespace-only topic differences as fresh", () => {
    expect(stalenessIssues(inputs({ topic: "  Black Friday AI deals are mostly fake " }), snap())).toEqual([]);
  });

  it("names a context change for keyword, subject and evidence drift", () => {
    expect(stalenessIssues(inputs({ appliedKeyword: "other" }), snap())[0]).toMatch(/discovery context/);
    expect(stalenessIssues(inputs({ appliedSubject: "other" }), snap())[0]).toMatch(/discovery context/);
    expect(
      stalenessIssues(inputs({ evidenceTitles: ["New headline"] }), snap())[0],
    ).toMatch(/discovery context/);
  });

  it("names language, mode, paragraph-count and prompt drift", () => {
    const issues = stalenessIssues(
      inputs({
        language: "de",
        scriptMode: "explainer",
        paragraphNumber: 5,
        promptHash: "zzz",
      }),
      snap(),
    );
    expect(issues).toEqual([
      expect.stringMatching(/language/),
      expect.stringMatching(/mode/),
      expect.stringMatching(/paragraph count/),
      expect.stringMatching(/instructions/),
    ]);
  });

  it("never flags a reedit snapshot — the user explicitly chose that task", () => {
    expect(
      stalenessIssues(inputs({ topic: "totally different", language: "de" }), snap({ source: "reedit" })),
    ).toEqual([]);
  });

  it("records the snapshot source and time", () => {
    const s = snapshotCopilotInputs(inputs(), "variant", 1234);
    expect(s.source).toBe("variant");
    expect(s.at).toBe(1234);
    // evidenceTitles are copied, not aliased — later mutation of the source
    // array must not corrupt the snapshot.
    const src = inputs();
    const copied = snapshotCopilotInputs(src, "generate");
    src.evidenceTitles.push("late headline");
    expect(copied.evidenceTitles).toHaveLength(1);
  });
});
