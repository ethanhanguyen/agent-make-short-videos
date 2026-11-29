import { beforeEach, describe, expect, it, vi } from "vitest";

// Script-route prompt budget test: the engine SILENTLY truncates overlong
// prompts at 2000 chars (app/services/llm.py:860) — the route must compose
// the blocks itself and drop lowest-priority blocks first, logging the drop.

vi.mock("@/lib/mpt", () => ({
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
vi.mock("@/lib/config", () => ({
  readWebUiSettings: vi.fn().mockResolvedValue({ serper_api_key: "k", persona: "" }),
}));
vi.mock("@/lib/audit", () => ({
  auditScript: vi.fn().mockResolvedValue({ verdict: "ok", findings: [] }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));

import { POST } from "./route";
import type { NextRequest } from "next/server";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";
import { auditScript } from "@/lib/audit";
import { ENGINE_MAX_SCRIPT_PROMPT_CHARS } from "@/lib/constants";

const generateScript = vi.mocked(mpt.generateScript);
const log = vi.mocked(logActivity);
const audit = vi.mocked(auditScript);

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
