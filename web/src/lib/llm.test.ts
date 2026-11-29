import { describe, expect, it } from "vitest";
import { parseJsonArrayLenient } from "./llm";

interface Item {
  subject: string;
  keyword: string;
}

const good = '[{"subject":"a","keyword":"b"}]';

describe("parseJsonArrayLenient", () => {
  it("parses a clean array directly", () => {
    expect(parseJsonArrayLenient<Item>(good)).toEqual([{ subject: "a", keyword: "b" }]);
  });

  it("parses fenced and prose-wrapped arrays", () => {
    expect(parseJsonArrayLenient<Item>(`Sure! Here you go:\n\`\`\`json\n${good}\n\`\`\``)).toEqual([
      { subject: "a", keyword: "b" },
    ]);
  });

  it("unwraps object-wrapped replies (any array-valued key)", () => {
    expect(parseJsonArrayLenient<Item>(`{"ideas": ${good}}`)).toEqual([{ subject: "a", keyword: "b" }]);
    expect(parseJsonArrayLenient<Item>(`{"results": ${good}, "note": "x"}`)).toEqual([
      { subject: "a", keyword: "b" },
    ]);
  });

  it("repairs a truncated array (severed tail object, no closing bracket)", () => {
    const truncated =
      '[{"subject":"a","keyword":"b"},{"subject":"c","keyword":"d"},{"subje';
    expect(parseJsonArrayLenient<Item>(truncated)).toEqual([
      { subject: "a", keyword: "b" },
      { subject: "c", keyword: "d" },
    ]);
  });

  it("repairs a truncated array cut right after a comma", () => {
    const truncated = '[{"subject":"a","keyword":"b"}, {"sub';
    expect(parseJsonArrayLenient<Item>(truncated)).toEqual([{ subject: "a", keyword: "b" }]);
  });

  it("repairs truncation inside a nested array (sources)", () => {
    const truncated =
      '[{"subject":"a","keyword":"b","sources":["T1","T2"]},{"subject":"c","keyword":"d","sources":["T';
    const out = parseJsonArrayLenient<{ subject: string; keyword: string; sources?: string[] }>(truncated);
    expect(out).toEqual([{ subject: "a", keyword: "b", sources: ["T1", "T2"] }]);
  });

  it("returns [] for prose-only or empty replies", () => {
    expect(parseJsonArrayLenient<Item>("no json here at all")).toEqual([]);
    expect(parseJsonArrayLenient<Item>("")).toEqual([]);
  });

  it("never throws, even on adversarial input", () => {
    expect(parseJsonArrayLenient<Item>("[[[[[[[[[[")).toEqual([]);
    expect(parseJsonArrayLenient<Item>('{"a": "unclosed')).toEqual([]);
  });
});
