import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseAuditReply } from "./audit";

// auditScript's async path goes through chat() → resolveLlmEndpoint → fetch.
// Mock the endpoint + fetch so the graceful-degradation contract (null on any
// failure, never a throw, never a fake "ok") is actually exercised.

vi.mock("@/lib/config", () => ({
  resolveLlmEndpoint: vi.fn(),
}));

import { auditScript } from "./audit";
import { resolveLlmEndpoint } from "@/lib/config";

const ep = vi.mocked(resolveLlmEndpoint);

function llmReply(content: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () =>
      typeof content === "string"
        ? { choices: [{ message: { content } }] }
        : content,
  };
}

beforeEach(() => {
  ep.mockReset();
  ep.mockResolvedValue({ baseUrl: "http://llm", apiKey: "k", model: "m" });
});

describe("parseAuditReply", () => {
  it("parses a clean warn verdict with categorized findings", () => {
    const a = parseAuditReply(
      '{"verdict":"warn","findings":[{"category":"medical","note":"Cure claim in beat 3."}]}',
    );
    expect(a?.verdict).toBe("warn");
    expect(a?.findings).toHaveLength(1);
    expect(a?.findings[0]).toEqual({ category: "medical", note: "Cure claim in beat 3." });
  });

  it("parses a clean ok verdict with no findings", () => {
    const a = parseAuditReply('{"verdict":"ok","findings":[]}');
    expect(a).toEqual({ verdict: "ok", findings: [] });
  });

  it("forces verdict to warn when findings exist regardless of stated verdict", () => {
    const a = parseAuditReply(
      '{"verdict":"ok","findings":[{"category":"deception","note":"Hook contradicts title."}]}',
    );
    expect(a?.verdict).toBe("warn");
  });

  it("maps unknown categories to inauthentic", () => {
    const a = parseAuditReply(
      '{"verdict":"warn","findings":[{"category":"vibes","note":"off."}]}',
    );
    expect(a?.findings[0]?.category).toBe("inauthentic");
  });

  it("accepts the fabricated-persona category", () => {
    const a = parseAuditReply(
      '{"verdict":"warn","findings":[{"category":"fabricated","note":"The 30-day test claim is invented — quote it and reframe with sourced numbers."}]}',
    );
    expect(a?.verdict).toBe("warn");
    expect(a?.findings[0]?.category).toBe("fabricated");
  });

  it("accepts the voice (persona adherence) category", () => {
    const a = parseAuditReply(
      '{"verdict":"warn","findings":[{"category":"voice","note":"Beat 3 reads as a faceless template."}]}',
    );
    expect(a?.findings[0]?.category).toBe("voice");
  });

  it("drops findings with empty notes and caps at 5", () => {
    const findings = Array.from({ length: 8 }, (_, i) => ({
      category: "ai-writing",
      note: `finding ${i}`,
    }));
    findings.push({ category: "ai-writing", note: "   " });
    const a = parseAuditReply(JSON.stringify({ verdict: "warn", findings }));
    expect(a?.findings).toHaveLength(5);
  });

  it("returns null for unparseable replies (prose, empty object, cut-off JSON)", () => {
    expect(parseAuditReply("Sorry, I cannot help with that.")).toBeNull();
    expect(parseAuditReply("{}")).toBeNull();
    expect(parseAuditReply('{"verdict":"wa')).toBeNull();
    expect(parseAuditReply("")).toBeNull();
  });
});

describe("auditScript (async path)", () => {
  it("audits a script through the LLM and returns the parsed verdict", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      llmReply('{"verdict":"ok","findings":[]}'),
    ));
    const a = await auditScript("A clean script.", "subject");
    expect(a).toEqual({ verdict: "ok", findings: [] });
    expect(ep).toHaveBeenCalled();
  });

  it("returns null (never throws) when the LLM is not configured", async () => {
    ep.mockRejectedValue(new Error("no llm"));
    const a = await auditScript("script", "subject");
    expect(a).toBeNull();
  });

  it("returns null when the LLM reply is unparseable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(llmReply("I refuse.")));
    expect(await auditScript("script", "subject")).toBeNull();
  });

  it("returns null when the fetch itself fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    expect(await auditScript("script", "subject")).toBeNull();
  });

  it("returns null without calling the LLM for an empty script", async () => {
    expect(await auditScript("   ", "subject")).toBeNull();
    expect(ep).not.toHaveBeenCalled();
  });
});
