import { describe, expect, it } from "vitest";

// Fused-reply parser contract. The fused call replaces two engine round trips
// (scripts → terms) and adds title candidates; a reply the parser rejects must
// degrade to the engine path with a NAMED reason — these tests pin both the
// acceptance envelope and every rejection reason.

import {
  FUSED_OUTPUT_CONTRACT,
  beatsOutsideWordBudget,
  joinBeats,
  parseFusedReply,
} from "./scriptFusion";
import {
  FUSED_TITLE_MAX_CHARS,
  MAX_TERMS_UI,
  TITLE_CANDIDATE_COUNT,
} from "./constants";

const GOOD_REPLY = JSON.stringify({
  beats: [
    { text: "In 1912 the Titanic hit an iceberg at full speed.", term: "ocean liner night" },
    { text: "Water poured into the lower decks within minutes.", term: "ship engine room" },
    { text: "Three hours later the greatest ship was gone.", term: "ocean waves storm" },
  ],
  titles: ["The 1912 error that sank the Titanic", "Why the unsinkable ship sank", "Titanic: three hours to zero"],
});

describe("parseFusedReply — acceptance", () => {
  it("parses a well-formed reply into beats, terms and titles", () => {
    const r = parseFusedReply(GOOD_REPLY, 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.beats).toHaveLength(3);
    expect(r.beats[0]).toEqual({
      text: "In 1912 the Titanic hit an iceberg at full speed.",
      term: "ocean liner night",
    });
    expect(r.terms).toEqual(["ocean liner night", "ship engine room", "ocean waves storm"]);
    expect(r.titles).toHaveLength(3);
  });

  it("parses a code-fenced reply (```json … ```)", () => {
    const r = parseFusedReply(`\`\`\`json\n${GOOD_REPLY}\n\`\`\``, 3);
    expect(r.ok).toBe(true);
  });

  it("parses a reply wrapped in prose around the JSON object", () => {
    const r = parseFusedReply(`Here you go:\n${GOOD_REPLY}\nDone.`, 3);
    expect(r.ok).toBe(true);
  });

  it("clips beats to the requested paragraph count", () => {
    const r = parseFusedReply(GOOD_REPLY, 2);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.beats).toHaveLength(2);
    expect(r.terms).toHaveLength(2);
  });

  it("sanitizes terms: commas stripped (the engine splits on commas), brackets stripped, capped at 80 chars", () => {
    const raw = JSON.stringify({
      beats: [
        { text: "Beat one text here.", term: "city, skyline [day] (drone) " + "x".repeat(90) },
      ],
      titles: [],
    });
    const r = parseFusedReply(raw, 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.terms[0]).not.toMatch(/,/);
    expect(r.terms[0]).not.toMatch(/[[\]()]/);
    expect(r.terms[0].length).toBeLessThanOrEqual(80);
  });

  it("caps terms at MAX_TERMS_UI and titles at TITLE_CANDIDATE_COUNT / FUSED_TITLE_MAX_CHARS", () => {
    const beats = Array.from({ length: 60 }, (_, i) => ({
      text: `Beat number ${i} with enough words to be plausible narration.`,
      term: `term number ${i}`,
    }));
    const titles = Array.from({ length: 10 }, (_, i) => `Title candidate ${i} ` + "t".repeat(120));
    const r = parseFusedReply(JSON.stringify({ beats, titles }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.terms.length).toBeLessThanOrEqual(MAX_TERMS_UI);
    expect(r.titles.length).toBeLessThanOrEqual(TITLE_CANDIDATE_COUNT);
    for (const t of r.titles) expect(t.length).toBeLessThanOrEqual(FUSED_TITLE_MAX_CHARS);
  });

  it("drops beats whose text cleans to empty and keeps the usable ones", () => {
    const raw = JSON.stringify({
      beats: [
        { text: "[stage direction]", term: "nothing" },
        { text: "Real narration survives the bracket strip.", term: "real term" },
      ],
      titles: [],
    });
    const r = parseFusedReply(raw, 2);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.beats).toHaveLength(1);
    expect(r.beats[0].term).toBe("real term");
  });
});

describe("parseFusedReply — rejection reasons (the fallback's audit trail)", () => {
  it("empty reply → empty_reply", () => {
    expect(parseFusedReply("")).toEqual({ ok: false, reason: "empty_reply" });
  });

  it("prose-only reply → no_beats_array", () => {
    expect(parseFusedReply("Once upon a time there was no JSON.")).toEqual({
      ok: false,
      reason: "no_beats_array",
    });
  });

  it("JSON without beats → no_beats_array", () => {
    expect(parseFusedReply('{"titles":["a"]}')).toEqual({ ok: false, reason: "no_beats_array" });
  });

  it("beats all cleaning to empty → no_usable_beats", () => {
    const raw = JSON.stringify({ beats: [{ text: "(paren only)", term: "t" }], titles: [] });
    expect(parseFusedReply(raw)).toEqual({ ok: false, reason: "no_usable_beats" });
  });

  it("truncated JSON (severed titles array) still parses when beats survive", () => {
    // Simulates the token-budget truncation mode: the titles array (last key)
    // is severed mid-reply; the beats object must still parse.
    const idx = GOOD_REPLY.indexOf('"titles"');
    const truncated = GOOD_REPLY.slice(0, idx - 2) + "]}";
    const r = parseFusedReply(truncated, 3);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.beats).toHaveLength(3);
  });
});

describe("joinBeats / beatsOutsideWordBudget / contract", () => {
  it("joins beats with the pipeline's blank-line paragraph separator", () => {
    expect(joinBeats([
      { text: "A", term: "t1" },
      { text: "B", term: "t2" },
    ])).toBe("A\n\nB");
  });

  it("counts beats far outside the 40–80-word contract", () => {
    expect(beatsOutsideWordBudget([
      { text: "too short", term: "t" },
      { text: Array.from({ length: 130 }, (_, i) => `w${i}`).join(" "), term: "t" },
      { text: Array.from({ length: 60 }, (_, i) => `w${i}`).join(" "), term: "t" },
    ])).toBe(2);
  });

  it("the output contract names the term rules and the title cap", () => {
    expect(FUSED_OUTPUT_CONTRACT).toContain('"term"');
    expect(FUSED_OUTPUT_CONTRACT).toContain("2-6 words");
    expect(FUSED_OUTPUT_CONTRACT).toContain(String(FUSED_TITLE_MAX_CHARS));
    expect(FUSED_OUTPUT_CONTRACT).toContain(String(TITLE_CANDIDATE_COUNT));
  });
});
