import { beforeEach, describe, expect, it, vi } from "vitest";

// Script-route prompt budget test: the engine SILENTLY truncates overlong
// prompts at 2000 chars (app/services/llm.py:860) — the route must compose
// the blocks itself and drop lowest-priority blocks first, logging the drop.

vi.mock("@/lib/mpt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mpt")>()),
  mpt: {
    generateScript: vi.fn().mockResolvedValue({ data: { video_script: "A.\n\nB." } }),
  },
}));
vi.mock("@/lib/serper", () => ({
  researchContext: vi.fn().mockResolvedValue({
    block: "x".repeat(700),
    asOf: "2026-01-01T00:00:00Z",
    sources: [{ title: "t", link: "https://example.com" }],
  }),
}));
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  readWebUiSettings: vi.fn().mockResolvedValue({ serper_api_key: "k", persona: "" }),
  // Fusion off in these tests: no LLM endpoint → the fused path degrades to
  // the engine script path (the exact pre-fusion behavior these tests pin).
  resolveLlmEndpoint: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/costServer", () => ({
  readPricing: vi.fn().mockResolvedValue({
    llm_per_1m_tokens: { default: { input: 0, output: 0 } },
  }),
  record: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/audit", () => ({
  auditScript: vi.fn().mockResolvedValue({ verdict: "ok", findings: [] }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  chat: vi.fn().mockResolvedValue(""),
}));

import { POST } from "./route";
import type { NextRequest } from "next/server";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";
import { auditScript } from "@/lib/audit";
import { readWebUiSettings, resolveLlmEndpoint } from "@/lib/config";
import { chat } from "@/lib/llm";
import { record } from "@/lib/costServer";
import { researchContext } from "@/lib/serper";
import { ENGINE_MAX_SCRIPT_PROMPT_CHARS } from "@/lib/constants";

const generateScript = vi.mocked(mpt.generateScript);
const log = vi.mocked(logActivity);
const audit = vi.mocked(auditScript);
const chatMock = vi.mocked(chat);
const endpointMock = vi.mocked(resolveLlmEndpoint);
const researchMock = vi.mocked(researchContext);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/script", {
    method: "POST",
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  generateScript.mockResolvedValue({ data: { video_script: "A.\n\nB." } });
  audit.mockResolvedValue({ verdict: "ok", findings: [] });
  endpointMock.mockResolvedValue(null); // fusion off by default in these tests
});

describe("script route prompt budget", () => {
  it("passes all blocks through when the total fits", async () => {
    const res = await POST(req({
      video_subject: "t",
      video_script_prompt: "short",
      context_hint: "hook: h",
      ground_context: true,
    }));
    expect(res.status).toBe(200);
    const sent = generateScript.mock.calls[0][0].video_script_prompt as string;
    expect(sent).toContain("short");
    expect(sent).toContain("Why-now framing: hook: h");
    expect(sent).toContain("x");
    expect(sent.length).toBeLessThanOrEqual(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.prompt_dropped).toBeUndefined();
  });

  it("drops lowest-priority blocks first: variant → why-now → grounding", async () => {
    const { VARIANT_HINTS } = await import("@/lib/scriptPrompts");
    const res = await POST(req({
      video_subject: "t",
      // User prompt near the cap: variant + grounding + hint cannot all fit.
      video_script_prompt: "u".repeat(1700),
      context_hint: "hook: h",
      ground_context: true,
      variant_hint: VARIANT_HINTS[0].id,
    }));
    expect(res.status).toBe(200);
    const sent = generateScript.mock.calls[0][0].video_script_prompt as string;
    expect(sent).toContain("u"); // user prompt always survives
    expect(sent).not.toContain("Version angle"); // variant dropped first
    expect(sent).not.toContain("Why-now framing");
    expect(sent).not.toContain("x"); // grounding dropped last of the three
    expect(sent.length).toBeLessThanOrEqual(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(String(meta.prompt_dropped)).toBe("variant,context,grounding");
  });

  it("never lets the sent prompt exceed the engine cap (grounding clamped)", async () => {
    const res = await POST(req({
      video_subject: "t",
      video_script_prompt: "u".repeat(1200),
      ground_context: true,
      context_hint: "h".repeat(600),
    }));
    expect(res.status).toBe(200);
    const sent = generateScript.mock.calls[0][0].video_script_prompt as string;
    expect(sent.length).toBeLessThanOrEqual(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
  });

  it("returns the prompt audit (chars + drops) so the UI can surface budget cuts", async () => {
    const { VARIANT_HINTS } = await import("@/lib/scriptPrompts");
    const res = await POST(req({
      video_subject: "t",
      video_script_prompt: "u".repeat(1700),
      context_hint: "hook: h",
      ground_context: true,
      variant_hint: VARIANT_HINTS[0].id,
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.prompt_chars).toBeLessThanOrEqual(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
    expect(json.context_hint_chars).toBe(7); // "hook: h"
    // Same 1700-char user prompt + grounding + variant as the drop test:
    // variant, then why-now, then grounding all get cut to fit.
    expect(json.dropped_blocks).toEqual(["variant", "context", "grounding"]);
    expect(json.hard_clamped).toBe(false);
  });

  it("reports an empty audit when everything fits", async () => {
    const res = await POST(req({
      video_subject: "t",
      video_script_prompt: "short",
      context_hint: "hook: h",
    }));
    const json = await res.json();
    expect(json.dropped_blocks).toEqual([]);
    expect(json.hard_clamped).toBe(false);
    expect(json.prompt_chars).toBeGreaterThan(0);
  });
});

describe("script route safety layer", () => {
  it("returns the tier-1 scan, fact warnings, audit and sources", async () => {
    const res = await POST(req({
      video_subject: "t",
      ground_context: true,
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.safety).toEqual({ style: [], policy: [] });
    expect(json.audit).toEqual({ verdict: "ok", findings: [] });
    expect(json.grounded).toBe(true);
    expect(json.sources).toEqual([{ title: "t", link: "https://example.com" }]);
  });

  it("skips fact warnings when not grounded, skips audit when asked", async () => {
    const res = await POST(req({ video_subject: "t", audit: false }));
    const json = await res.json();
    expect(json.factWarnings).toEqual([]);
    expect(json.audit).toBeNull();
    expect(audit).not.toHaveBeenCalled();
  });

  it("skips the LLM audit when the deterministic scan finds a policy hit", async () => {
    generateScript.mockResolvedValue({
      data: { video_script: "This spice cures diabetes overnight." },
    });
    const res = await POST(req({ video_subject: "t" }));
    const json = await res.json();
    expect(json.safety.policy.length).toBeGreaterThan(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("injects the persona into the narrative system prompt", async () => {
    const { readWebUiSettings } = await import("@/lib/config");
    vi.mocked(readWebUiSettings).mockResolvedValue({
      serper_api_key: "k",
      persona: "Deadpan skeptic.",
    });
    await POST(req({ video_subject: "t" }));
    const sent = generateScript.mock.calls[0][0];
    const sys = sent.custom_system_prompt as string;
    expect(sys).toContain("CHANNEL VOICE");
    expect(sys).toContain("Deadpan skeptic.");
    // user-level prompt must NOT duplicate the persona for narrative mode
    expect(sent.video_script_prompt as string).not.toContain("CHANNEL VOICE");
  });

  it("carries persona + safety as never-dropped user blocks in explainer mode", async () => {
    const { readWebUiSettings } = await import("@/lib/config");
    vi.mocked(readWebUiSettings).mockResolvedValue({
      serper_api_key: "k",
      persona: "Deadpan skeptic.",
    });
    const res = await POST(req({
      video_subject: "t",
      mode: "explainer",
      video_script_prompt: "u".repeat(1700),
      ground_context: true,
    }));
    expect(res.status).toBe(200);
    const sent = generateScript.mock.calls[0][0];
    const prompt = sent.video_script_prompt as string;
    // contracts survive even a worst-case user prompt
    expect(prompt).toContain("CHANNEL VOICE");
    expect(prompt).toContain("never state that anything cures");
    expect(prompt).toContain("u");
    expect(prompt.length).toBeLessThanOrEqual(ENGINE_MAX_SCRIPT_PROMPT_CHARS);
    // engine default system prompt untouched for explainer
    expect(sent.custom_system_prompt).toBeUndefined();
  });
});

describe("script route auto-grounding + persona adherence", () => {
  beforeEach(() => {
    vi.mocked(readWebUiSettings).mockResolvedValue({ serper_api_key: "k", persona: "" });
  });

  it("auto-enables grounding for risky topics when the toggle is unset (auto)", async () => {
    const res = await POST(req({ video_subject: "The crypto scam that ended in arrest" }));
    const json = await res.json();
    expect(json.grounded).toBe(true);
    expect(json.ground_auto).toBe(true);
    expect(json.risk_domains).toContain("money");
    expect(json.sources.length).toBeGreaterThan(0);
  });

  it("does NOT auto-ground safe topics, and reports ground_auto=false", async () => {
    const res = await POST(req({ video_subject: "How the Titanic sank in 1912" }));
    const json = await res.json();
    expect(json.grounded).toBe(false);
    expect(json.ground_auto).toBe(false);
  });

  it("explicit client choices always win over auto-grounding", async () => {
    const off = await POST(req({
      video_subject: "The crypto scam that ended in arrest",
      ground_context: false,
    }));
    expect((await off.json()).grounded).toBe(false);
    const on = await POST(req({
      video_subject: "How the Titanic sank in 1912",
      ground_context: true,
    }));
    expect((await on.json()).grounded).toBe(true);
  });

  it("surfaces persona-adherence findings as style warnings", async () => {
    vi.mocked(readWebUiSettings).mockResolvedValue({
      serper_api_key: "k",
      persona: {
        voice: "Deadpan.",
        takes: [
          "Hype culture is a scam sold to desperate beginners",
          "Cheap tools beat expensive gear every time",
          "Nobody reads manuals and everybody should",
        ],
        signature: "Anyway, that's the uncomfortable question.",
      },
    });
    // Script without any take content or the signature → both findings fire.
    generateScript.mockResolvedValue({
      data: { video_script: "The old mill stood empty for thirty years." },
    });
    const res = await POST(req({ video_subject: "t" }));
    const json = await res.json();
    const rules = json.safety.style.map((f: { rule: string }) => f.rule);
    expect(rules).toContain("persona-take-missing");
    expect(rules).toContain("persona-signature-missing");
  });

  it("does not flag persona adherence when the script cites a take + signature", async () => {
    vi.mocked(readWebUiSettings).mockResolvedValue({
      serper_api_key: "k",
      persona: {
        voice: "Deadpan.",
        takes: [
          "Hype culture is a scam sold to desperate beginners",
          "Cheap tools beat expensive gear every time",
          "Nobody reads manuals and everybody should",
        ],
        signature: "Anyway, that's the uncomfortable question.",
      },
    });
    generateScript.mockResolvedValue({
      data: {
        video_script:
          "Hype culture is a scam sold to desperate beginners, and this is the receipt.\n\nThe forty dollar gear beat the studio rig.\n\nAnyway, that's the uncomfortable question.",
      },
    });
    const json = await (await POST(req({ video_subject: "t" }))).json();
    const rules = json.safety.style.map((f: { rule: string }) => f.rule);
    expect(rules).not.toContain("persona-take-missing");
    expect(rules).not.toContain("persona-signature-missing");
  });
});

// ── Fused generation (script + terms + titles in one call) ──────────────────

const FUSED_REPLY = JSON.stringify({
  beats: [
    {
      text: "In 1912 the Titanic hit an iceberg at full speed and the unthinkable began.",
      term: "ocean liner night",
    },
  ],
  titles: ["How the Titanic Sank in 1912", "The 1943 raid that changed everything"],
});

describe("script route fused generation", () => {
  it("fused path: one chat call returns script + terms + linted titles; the engine call never runs", async () => {
    endpointMock.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m1" });
    chatMock.mockResolvedValue(FUSED_REPLY);
    const res = await POST(req({
      video_subject: "t",
      video_script_prompt: "p",
      ground_context: true,
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    // Beats joined into the pipeline's paragraph shape.
    expect(json.script).toContain("1912 the Titanic hit an iceberg");
    expect(json.terms).toEqual(["ocean liner night"]);
    // Titles ride the response, linted against the shipped script: the 1912
    // title's number appears in the script (no warning); the 1943 title
    // promises a number the script never says (warning).
    expect(json.titles[0].warnings).toEqual([]);
    expect(json.titles[1].warnings.length).toBeGreaterThan(0);
    expect(json.titles[1].warnings[0]).toContain("1943");
    expect(generateScript).not.toHaveBeenCalled();
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.fused).toBe(true);
    expect(meta.via).toBe("fused");
  });

  it("unusable fused reply degrades to the engine path with the reason logged", async () => {
    endpointMock.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m1" });
    chatMock.mockResolvedValue("Once upon a time there was no JSON here.");
    const res = await POST(req({ video_subject: "t", video_script_prompt: "p" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.script).toBe("A.\n\n[pause: 0.6s]\n\nB.");
    expect(json.terms).toEqual([]); // engine fallback → terms come from the terms route
    expect(json.titles).toEqual([]);
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.via).toBe("engine");
    expect(meta.fusion_fallback).toBe("no_beats_array");
  });

  it("no LLM endpoint configured → fusion skipped (named in the log), engine path runs", async () => {
    // beforeEach leaves resolveLlmEndpoint → null.
    const res = await POST(req({ video_subject: "t", video_script_prompt: "p" }));
    expect(res.status).toBe(200);
    expect(chatMock).not.toHaveBeenCalled();
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.fused).toBe(false);
    expect(meta.fusion_skipped).toBe("llm_not_configured");
  });

  it("records an ESTIMATED ledger entry for the unmeasured engine-path LLM call", async () => {
    const res = await POST(req({ video_subject: "t", video_script_prompt: "p" }));
    expect(res.status).toBe(200);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "llm", measured: false, estimated: true, model: "default" }),
    );
  });

  it("client-provided grounding_block skips the route's own research (variant-run dedup)", async () => {
    const res = await POST(req({
      video_subject: "t",
      video_script_prompt: "p",
      grounding_block: "pre-fetched evidence block",
      grounding_sources: [{ title: "Source", link: "https://example.com" }],
    }));
    expect(res.status).toBe(200);
    expect(researchMock).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.grounded).toBe(true);
    expect(json.sources).toEqual([{ title: "Source", link: "https://example.com" }]);
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.grounding_source).toBe("client");
  });

  it("a failed revise round is LOGGED (revise_error), never silently swallowed", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: "A.\n\nB." } });
    generateScript.mockRejectedValueOnce(new Error("engine exploded mid-revise"));
    audit.mockResolvedValue({
      verdict: "warn",
      findings: [{ category: "fabricated", note: "invented a 30-day experiment" }],
    });
    const res = await POST(req({ video_subject: "t", video_script_prompt: "p" }));
    expect(res.status).toBe(200);
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(String(meta.revise_error)).toContain("engine exploded");
    expect(meta.revised).toBeUndefined(); // winner ships unchanged
  });
});

// ── Revise-loop triggers (the live "rule five missing" failure) ─────────────
// Paragraph shapes honor the narrative structure gate: 3 beats × 40–80 words,
// 40–90s narration, hook ≤ 140 chars, and the first two sentences overlap the
// subject's content words so the ONLY promise failure is the missing rule.

const FOUR_RULE_PARAGRAPHS = [
  "Beginners skip the five rules that make AI tools actually work, and then they close the tab calling the tool overhyped. These are the rules the people getting real results follow, and almost every beginner skips at least three of them on day one.",
  "Rule one, say what you actually want. Not write about marketing, but write a short email to my landlord asking for two extra weeks on rent. The model cannot see your head, so vague prompts get you vague text. Rule two, give it context. Tell it who you are, who is reading, and what good looks like.",
  "Rule three is where most people quit. The first answer is a draft, not a final product. Push back on it and ask for shorter, warmer, more specific. Rule four, give it one job at a time, because five asks in one prompt get five mediocre things.",
];
const FOUR_RULE_SUBJECT = "5 rules beginners skip when using AI tools";
const FOUR_RULE_SCRIPT = FOUR_RULE_PARAGRAPHS.join("\n\n");
const FIVE_RULE_SCRIPT = FOUR_RULE_SCRIPT.replace(
  "get five mediocre things.",
  "get five mediocre things. Rule five, iterate until it fits, because the second draft is where the results start.",
);
// Equal-score revision: fixes the promise dim but adds 3 em dashes (style
// dim fails) → still exactly 80 — isolates the equal-score ship rule.
const FIVE_RULE_STYLE_HIT = FIVE_RULE_SCRIPT.replace(
  "the second draft is where the results start.",
  "the second draft is where — again — and again — the results start.",
);

describe("script route revise-loop triggers", () => {
  beforeEach(() => {
    audit.mockResolvedValue({ verdict: "ok", findings: [] });
  });

  it("a deception audit finding triggers the revise round even at the accept threshold", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: FOUR_RULE_SCRIPT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    audit.mockResolvedValue({
      verdict: "warn",
      findings: [
        { category: "deception", note: "The title promises five rules, but the script delivers only four." },
      ],
    });
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, paragraph_number: 3 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.revised).toBe(true); // the deception fix was adopted
    expect(generateScript).toHaveBeenCalledTimes(2); // candidate + revise
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.audit_revise).toBe(true);
    expect(meta.audit_revise_findings).toBe(1);
  });

  it("a failed promise dimension triggers revise at score 80 (deceptive-practices risk)", async () => {
    // Subject promises 5 rules; script delivers beat markers up to "rule
    // four" → the deterministic beat-count gate fails the promise dim at a
    // score of exactly 80 — the old threshold shipped this unchanged.
    generateScript.mockResolvedValueOnce({ data: { video_script: FOUR_RULE_SCRIPT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, paragraph_number: 3 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.revised).toBe(true);
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.promise_dim_failed).toBe(true);
    expect(meta.revised_for_promise).toBe(true);
    // The adopted revision actually delivers five beat markers.
    expect(json.script).toContain("Rule five");
  });

  it("an equal-score revision that fixes the promise dim IS adopted", async () => {
    // Revision scores 80 as well (promise fixed, style dim now failing):
    // equal score + promise dim passing → adopted. The old ship-rule kept
    // the first winner at equal scores, shipping the broken promise anyway.
    generateScript.mockResolvedValueOnce({ data: { video_script: FOUR_RULE_SCRIPT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_STYLE_HIT } });
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, paragraph_number: 3 }));
    const json = await res.json();
    expect(json.revised).toBe(true);
    expect(json.script).toContain("Rule five");
    expect(json.scorecard.score).toBe(80);
    const promiseDim = json.scorecard.dims.find((d: { id: string }) => d.id === "promise");
    expect(promiseDim.pass).toBe(true);
  });

  it("a strictly worse revision does not ship (the winner stays)", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: FOUR_RULE_SCRIPT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: "A.\n\nB." } });
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, paragraph_number: 3 }));
    const json = await res.json();
    expect(json.revised).toBe(false);
    // The route inserts the deterministic breath pauses between beats.
    expect(json.script).toBe(FOUR_RULE_PARAGRAPHS.join("\n\n[pause: 0.6s]\n\n"));
  });

  it("a passing script with no promise problems ships without a revise round", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, paragraph_number: 3 }));
    const json = await res.json();
    expect(generateScript).toHaveBeenCalledTimes(1);
    expect(json.revised).toBe(false);
    expect(json.scorecard.score).toBe(100);
  });
});

// ── Title quality: pass-first ordering + regeneration (B4) ──────────────────

describe("script route title candidates", () => {
  beforeEach(() => {
    audit.mockResolvedValue({ verdict: "ok", findings: [] });
  });

  // A 5-rule script that passes every deterministic dim — no revise round
  // (which would consume the regen reply). The fused titles BOTH promise
  // numbers the script never says → every candidate fails the lint.
  const PASSING_BEATS = [
    FOUR_RULE_PARAGRAPHS[0],
    FOUR_RULE_PARAGRAPHS[1],
    `${FOUR_RULE_PARAGRAPHS[2]} Rule five, iterate until it fits, because the second draft is where the results start.`,
  ];

  it("titles are sorted passing-first so the first suggestion is copy-safe", async () => {
    endpointMock.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m1" });
    chatMock.mockResolvedValue(FUSED_REPLY); // title[0] passes, title[1] fails
    const res = await POST(req({ video_subject: "t", video_script_prompt: "p" }));
    const json = await res.json();
    expect(json.titles[0].warnings).toEqual([]);
    expect(json.titles[1].warnings.length).toBeGreaterThan(0);
    expect(json.titles_regenerated).toBe(false);
  });

  it("when EVERY fused title fails the lint, one regen call fixes them with the named failures", async () => {
    endpointMock.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m1" });
    // A 3-beat script that passes every deterministic dim (no revise round —
    // it would consume the regen reply) whose fused titles BOTH promise
    // numbers the script never says → every candidate fails the lint.
    chatMock.mockResolvedValueOnce(
      JSON.stringify({
        beats: PASSING_BEATS.map((text) => ({ text, term: "hands typing laptop" })),
        titles: ["The 1943 raid that changed everything", "The 1944 raid nobody saw coming"],
      }),
    );
    // The regeneration call returns titles that pass against THIS script.
    chatMock.mockResolvedValueOnce(
      JSON.stringify({
        titles: [
          "5 Rules Beginners Skip When Using AI Tools",
          "How Beginners Actually Use AI Tools",
          "The Rules That Make AI Tools Work",
        ],
      }),
    );
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, video_script_prompt: "p", paragraph_number: 3 }));
    const json = await res.json();
    expect(json.titles_regenerated).toBe(true);
    expect(json.titles.every((t: { warnings: string[] }) => t.warnings.length === 0)).toBe(true);
    // The regen prompt carried the named lint failures (diagnose, not reroll).
    const regenMessages = chatMock.mock.calls[1][0] as { content: string }[];
    const regenPrompt = regenMessages.map((m) => m.content).join("\n");
    expect(regenPrompt).toContain("FAILED the consistency lint");
    expect(regenPrompt).toContain("1943");
    // The regeneration outcome is in the activity trail.
    expect(log.mock.calls[0][0].meta).toEqual(
      expect.objectContaining({ titles_regenerated: true }),
    );
  });

  it("a failed title-regen call keeps the linted originals (logged, never fatal)", async () => {
    endpointMock.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m1" });
    chatMock.mockResolvedValueOnce(
      JSON.stringify({
        beats: PASSING_BEATS.map((text) => ({ text, term: "hands typing laptop" })),
        titles: ["The 1943 raid that changed everything", "The 1944 raid nobody saw coming"],
      }),
    );
    chatMock.mockRejectedValueOnce(new Error("regen endpoint down"));
    const res = await POST(req({ video_subject: FOUR_RULE_SUBJECT, video_script_prompt: "p", paragraph_number: 3 }));
    const json = await res.json();
    expect(json.titles_regenerated).toBe(false);
    expect(json.titles).toHaveLength(2); // linted originals ship
    expect(json.titles.every((t: { warnings: string[] }) => t.warnings.length > 0)).toBe(true);
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "script", ok: false, error: expect.stringContaining("regen endpoint down") }),
    );
  });
});

// ── Forced fix round ("Fix flagged issues" button) ──────────────────────────
// The fix button re-runs ONE revise round on a draft that already passed the
// auto triggers (score ≥ 80, clean audit, promise kept), seeded with the
// findings the review panel is showing — the unsupported claim the user can
// see must be the diagnosis, not a blind reroll.

describe("script route forced fix round", () => {
  beforeEach(() => {
    audit.mockResolvedValue({ verdict: "ok", findings: [] });
  });

  // PASSING_BEATS moved up: the forced-fix titles test needs it too.
  const FIX_PASSING_BEATS = [
    FOUR_RULE_PARAGRAPHS[0],
    FOUR_RULE_PARAGRAPHS[1],
    `${FOUR_RULE_PARAGRAPHS[2]} Rule five, iterate until it fits, because the second draft is where the results start.`,
  ];

  it("force_revise triggers the revise round at a passing score and seeds it with the client fact warnings", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } }); // identical revision
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      paragraph_number: 3,
      force_revise: true,
      fact_warnings: ['"2019" doesn\'t appear in your research — verify it or cut it.'],
    }));
    expect(res.status).toBe(200);
    expect(generateScript).toHaveBeenCalledTimes(2); // candidate + forced revise
    const revisePrompt = generateScript.mock.calls[1][0].video_script_prompt as string;
    expect(revisePrompt).toContain("failed these checks");
    expect(revisePrompt).toContain("2019");
    const json = await res.json();
    expect(json.revised).toBe(false); // an identical revision is no improvement
    expect(json.fix_error).toContain("no improvement");
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.forced_revise).toBe(true);
    expect(meta.fix_error).toBeDefined();
  });

  it("a revision that removes the unsupported factual claim IS adopted", async () => {
    // Grounded draft carries "2019" — the research pack ("xxx…") doesn't, so
    // the fabrication dim fails at 80 and the fix round is the only exit.
    // The revision drops the year: the fabrication dim passes → 100 ships.
    const WITH_YEAR = FIVE_RULE_SCRIPT.replace("in one prompt", "in one 2019 survey");
    generateScript.mockResolvedValueOnce({ data: { video_script: WITH_YEAR } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      paragraph_number: 3,
      ground_context: true,
      force_revise: true,
      fact_warnings: ['"2019" doesn\'t appear in your research — verify it or cut it.'],
    }));
    const json = await res.json();
    expect(json.revised).toBe(true);
    expect(json.script).not.toContain("2019");
    expect(json.fix_error).toBeNull();
    // The shipped revision is clean against the research pack.
    expect(json.factWarnings).toEqual([]);
    expect(json.scorecard.score).toBe(100);
  });

  it("an equal-score revision is adopted when it removes a fact warning the draft shipped with", async () => {
    // Draft: a "2019" claim the research pack doesn't support → the
    // fabrication dim fails → 80. Revision: same score (80 — the style dim
    // fails on its three em dashes) but NO unsupported claim. Audit count
    // equal, promise unchanged, titles empty — the ONLY improving signal is
    // the fact-lint count, so this pins the fact clause of the ship rule:
    // the fix button must not dead-end on "equal score, kept the old draft"
    // when the flagged claim is gone.
    const draftWithYear = FIVE_RULE_SCRIPT.replace("in one prompt", "in one 2019 survey");
    generateScript.mockResolvedValueOnce({ data: { video_script: draftWithYear } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_STYLE_HIT } });
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      paragraph_number: 3,
      ground_context: true,
      force_revise: true,
      fact_warnings: ['"2019" doesn\'t appear in your research — verify it or cut it.'],
    }));
    const json = await res.json();
    expect(json.revised).toBe(true);
    expect(json.script).not.toContain("2019");
    expect(json.scorecard.score).toBe(80);
    expect(json.fix_error).toBeNull();
    // The shipped revision is clean against the research pack.
    expect(json.factWarnings).toEqual([]);
  });

  it("a forced revision that regresses keeps the winner and says so (never silent)", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: "A.\n\nB." } });
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      paragraph_number: 3,
      force_revise: true,
      fact_warnings: ['"2019" doesn\'t appear in your research.'],
    }));
    const json = await res.json();
    expect(json.revised).toBe(false);
    expect(json.fix_error).toContain("no improvement");
    // The winner ships unchanged (with its deterministic breath pauses).
    const paused = [
      FOUR_RULE_PARAGRAPHS[0],
      FOUR_RULE_PARAGRAPHS[1],
      `${FOUR_RULE_PARAGRAPHS[2]} Rule five, iterate until it fits, because the second draft is where the results start.`,
    ].join("\n\n[pause: 0.6s]\n\n");
    expect(json.script).toBe(paused);
  });

  it("force_revise with nothing actionable runs no round and reports it", async () => {
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      paragraph_number: 3,
      force_revise: true,
    }));
    const json = await res.json();
    expect(generateScript).toHaveBeenCalledTimes(1); // no wasted LLM call
    expect(json.revised).toBe(false);
    expect(json.fix_error).toContain("nothing");
  });

  it("the forced revise prompt carries the draft's own style findings", async () => {
    // 3 em dashes → the em-dash-density style hit names the fix.
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_STYLE_HIT } });
    generateScript.mockResolvedValueOnce({ data: { video_script: FIVE_RULE_SCRIPT } });
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      paragraph_number: 3,
      force_revise: true,
    }));
    const revisePrompt = generateScript.mock.calls[1][0].video_script_prompt as string;
    expect(revisePrompt).toContain("em dashes");
    const json = await res.json();
    expect(json.revised).toBe(true); // the clean revision scores higher → ships
    expect(json.fix_error).toBeNull();
  });

  it("force_revise regenerates titles when ANY candidate fails the lint", async () => {
    endpointMock.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m1" });
    // Title[0] passes the hook lint, title[1] promises a "1943" the script
    // never says. The auto path leaves this mixed set alone; the fix round
    // clears it with one diagnosed regen call.
    chatMock.mockResolvedValueOnce(
      JSON.stringify({
        beats: FIX_PASSING_BEATS.map((text) => ({ text, term: "hands typing laptop" })),
        titles: ["5 Rules Beginners Skip When Using AI Tools", "The 1943 raid that changed everything"],
      }),
    );
    chatMock.mockResolvedValueOnce(
      JSON.stringify({
        titles: [
          "5 Rules Beginners Skip When Using AI Tools",
          "How Beginners Actually Use AI Tools",
          "The Rules That Make AI Tools Work",
        ],
      }),
    );
    const res = await POST(req({
      video_subject: FOUR_RULE_SUBJECT,
      video_script_prompt: "p",
      paragraph_number: 3,
      force_revise: true,
    }));
    const json = await res.json();
    expect(json.titles_regenerated).toBe(true);
    expect(json.titles.every((t: { warnings: string[] }) => t.warnings.length === 0)).toBe(true);
    expect(json.fix_error).toBeNull(); // the title lane delivered
    // chat call 1 = generation, call 2 = the title regen (no revise round —
    // the script passed everything). The regen is diagnosed, not rerolled.
    const regenPrompt = (chatMock.mock.calls[1][0] as { content: string }[])
      .map((m) => m.content)
      .join("\n");
    expect(regenPrompt).toContain("FAILED the consistency lint");
    expect(regenPrompt).toContain("1943");
    const meta = log.mock.calls[0][0].meta as Record<string, unknown>;
    expect(meta.forced_revise).toBe(true);
    expect(meta.titles_regenerated).toBe(true);
  });
});
