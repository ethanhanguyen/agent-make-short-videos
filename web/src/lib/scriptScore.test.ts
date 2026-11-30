import { describe, expect, it } from "vitest";
import { SCRIPT_SCORE_ACCEPT, scoreScriptCandidate } from "./scriptScore";

// The audited failure, verbatim: "The best AI tools ranked" topic generated
// through the story contract with grounding off. If this script ever scores
// above 40 again, a gate regressed — the whole point of the scorecard is that
// this shape can never pass silently again.
const AUDITED_FAILURE = [
  "I tested seven of the most popular AI tools for thirty days and timed every minute they saved me, and one result genuinely surprised me. The most hyped tool on my list actually cost me time, while a quiet little app nobody talks about gave back four hours a week. Want to guess which one flopped?",
  "I started with ChatGPT, the obvious heavyweight. On a Tuesday morning I pasted in a messy client email, asked for a rewrite, and had a clean draft in under two minutes. Over the month it reliably cut my writing time roughly in half, saving me about three hours a week. Then I tried an AI video generator everyone kept raving about online.",
  "Here is where it got interesting. That flashy video tool ate forty minutes of prompt tweaking to produce a clip I threw away, and I watched my timer keep climbing. The real sleeper turned out to be an AI meeting notetaker that wrote my summaries while I just talked. In my opinion that is the whole secret: the boring tools that handle repetitive chores beat the flashy ones every time. So check your own week and time what you actually use.",
].join("\n\n");

const AUDITED_SUBJECT = "The best AI tools ranked: which ones actually save you time";

// A contract-clean ranking script: count + criterion in the hook, ordered
// named entries, #1 payoff, ~60s spoken — all five dimensions pass.
const CLEAN_RANKING = [
  "Five AI tools, ranked by the hours they actually give back, not by hype. I judged each one on the same boring test: how much repetitive weekly work it removes, and whether the setup eats the time it saves. The winner is not the one trending.",
  "Coming in last is the AI video generator everyone posts about. It wins on spectacle and loses on the calendar: prompt tweaking eats far more time than the clip is worth for a weekly workload. At number four, the general chatbot: reliable drafting help, but most people already use it, so the marginal hours are thin.",
  "That brings us to number one: the meeting notetaker. It writes the summary while you just talk, so the saving repeats every single week with zero effort. Pick your most repetitive chore this Monday, hand it to the boring tool, and time it yourself.",
].join("\n\n");

const base = {
  subject: AUDITED_SUBJECT,
  grounded: false,
  groundingBlock: "",
  requestedParagraphs: 3,
};

describe("scoreScriptCandidate", () => {
  it("scores the audited failure script 20/100 — every blind spot named", () => {
    const s = scoreScriptCandidate({ ...base, script: AUDITED_FAILURE, mode: "narrative" });
    // Only duration passes: promise (no ordering under a "ranked" title),
    // fabrication (the invented 30-day experiment), structure (beat 3 runs
    // 81 words — one over the budget) and style (three filler tells) fail.
    expect(s.score).toBe(20);
    const failed = s.dims.filter((d) => !d.pass).map((d) => d.id);
    expect(failed).toEqual(
      expect.arrayContaining(["promise", "fabrication", "style", "structure"]),
    );
    expect(failed).not.toContain("duration");
    // every failure names a fix, never just the problem
    for (const f of s.failures) expect(f.length).toBeGreaterThan(20);
  });

  it("scores a contract-clean ranking script 100/100", () => {
    const s = scoreScriptCandidate({
      ...base,
      script: CLEAN_RANKING,
      subject: "Five AI tools ranked by hours saved",
      mode: "ranking",
    });
    expect(s.score).toBe(100);
    expect(s.failures).toEqual([]);
  });

  it("with grounding, untraced specifics fail fabrication; without it, persona claims do", () => {
    const fabricated = "I tested seven AI tools for thirty days and the notetaker saved me four hours a week.";
    expect(
      scoreScriptCandidate({ ...base, script: fabricated, mode: "narrative" }).dims.find(
        (d) => d.id === "fabrication",
      )?.pass,
    ).toBe(false);
    // Grounded: the same sentence fails through fact-lint when the pack
    // doesn't contain the numbers, and passes when it backs them. (An empty
    // pack verifies nothing by design — factLint no-ops on it.)
    const groundedInput = { ...base, script: fabricated, mode: "narrative" as const, grounded: true };
    expect(
      scoreScriptCandidate({
        ...groundedInput,
        groundingBlock: "CURRENT WEB CONTEXT: - Unrelated snippet about something else entirely.",
      }).dims.find((d) => d.id === "fabrication")?.pass,
    ).toBe(false);
    expect(
      scoreScriptCandidate({
        ...groundedInput,
        groundingBlock: "Testers used seven AI tools for thirty days and saved four hours a week.",
      }).dims.find((d) => d.id === "fabrication")?.pass,
    ).toBe(true);
  });

  it("explainer mode skips the structure contract but keeps the other four dims", () => {
    const s = scoreScriptCandidate({ ...base, script: AUDITED_FAILURE, mode: "explainer" });
    const structure = s.dims.find((d) => d.id === "structure");
    expect(structure?.pass).toBe(true);
    expect(s.score).toBe(40); // fabrication + promise + style still fail
  });

  it("scores empty scripts 0 with the sentinel note", () => {
    const s = scoreScriptCandidate({ ...base, script: "   ", mode: "narrative" });
    expect(s.score).toBe(0);
    expect(s.failures.filter((f) => f === "Script is empty.")).toHaveLength(5);
  });

  it("keeps the accept threshold at one-dim-tolerant (80)", () => {
    expect(SCRIPT_SCORE_ACCEPT).toBe(80);
  });
});
