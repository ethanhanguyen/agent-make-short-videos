import { describe, expect, it } from "vitest";
import { classifyTopicRisk } from "./topicRisk";

describe("classifyTopicRisk", () => {
  it("flags health subjects", () => {
    const r = classifyTopicRisk("The vitamin that doctors said was useless");
    expect(r.risky).toBe(true);
    expect(r.domains).toContain("health");
  });

  it("flags crime, money, danger and conflict subjects", () => {
    expect(classifyTopicRisk("The heist that fooled the police").domains).toContain("crime");
    expect(classifyTopicRisk("How crypto made strangers rich overnight").domains).toContain("money");
    expect(classifyTopicRisk("Survival story: lost in the wilderness for 9 days").domains).toContain("danger");
    expect(classifyTopicRisk("The ceasefire nobody saw coming").domains).toContain("conflict");
  });

  it("lists multiple domains for multi-domain subjects", () => {
    const r = classifyTopicRisk("The crypto scam that ended in arrest");
    expect(r.domains).toEqual(expect.arrayContaining(["money", "crime"]));
  });

  it("passes ordinary safe topics", () => {
    const r = classifyTopicRisk("How the Titanic sank in 1912");
    expect(r.risky).toBe(false);
    expect(r.domains).toEqual([]);
  });

  it("stays safe on false-positive-prone phrasing", () => {
    // "drug" alone must not flag a story about drugstore history
    expect(classifyTopicRisk("The history of the drugstore counter").risky).toBe(false);
  });

  it("treats non-Latin subjects as safe (scope rule)", () => {
    expect(classifyTopicRisk("癌症治疗的历史").risky).toBe(false);
  });

  it("handles empty input", () => {
    expect(classifyTopicRisk("")).toEqual({ risky: false, domains: [] });
  });
});
