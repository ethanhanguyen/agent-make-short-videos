import { describe, expect, it } from "vitest";
import { classifyTopicClaimDensity, classifyTopicRisk } from "./topicRisk";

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

describe("classifyTopicClaimDensity", () => {
  it("flags the exact failure case: a ranking topic", () => {
    expect(
      classifyTopicClaimDensity("The best AI tools ranked: which ones actually save you time"),
    ).toBe(true);
  });

  it("flags comparisons, reviews and listicles", () => {
    expect(classifyTopicClaimDensity("Notion vs Obsidian: which one is better")).toBe(true);
    expect(classifyTopicClaimDensity("5 best travel apps for solo trips")).toBe(true);
    expect(classifyTopicClaimDensity("We reviewed the top robot vacuums")).toBe(true);
    expect(classifyTopicClaimDensity("7 reasons your codewords keep failing")).toBe(true);
  });

  it("passes narrative and historical topics", () => {
    expect(classifyTopicClaimDensity("How the Titanic sank in 1912")).toBe(false);
    expect(classifyTopicClaimDensity("The heist that fooled the police")).toBe(false);
    expect(classifyTopicClaimDensity("The vitamin that doctors said was useless")).toBe(false);
  });

  it("treats non-Latin and empty subjects as not claim-dense (scope rule)", () => {
    expect(classifyTopicClaimDensity("十大最佳AI工具排名")).toBe(false);
    expect(classifyTopicClaimDensity("")).toBe(false);
  });
});
