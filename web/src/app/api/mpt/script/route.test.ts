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
