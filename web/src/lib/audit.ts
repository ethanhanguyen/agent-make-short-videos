// Tier-2 monetization audit (W6): one LLM pass over the finished script that
// judges what Tier-1 regex cannot — overall template texture, impersonation,
// harassment/doxxing framing, deceptive hooks, ESDA framing quality.
// Soft-warnings only: LLM verdicts are never a hard gate (regex policy hits
// are — see scriptSafety.ts + the generate route). Returns null on any
// failure so the script route stays graceful.

import { chat, parseJsonObject } from "./llm";

export interface AuditFinding {
  /** One of the policy buckets: inauthentic | ai-writing | medical |
   *  dangerous | harassment | impersonation | copyright | deception | esda |
   *  fabricated (invented personal experiments/measurements) |
   *  voice (persona adherence — does it read as the channel's creator). */
  category: string;
  note: string;
}

export interface ScriptAudit {
  verdict: "ok" | "warn";
  findings: AuditFinding[];
}

const AUDIT_CATEGORIES = [
  "inauthentic",
  "ai-writing",
  "medical",
  "dangerous",
  "harassment",
  "impersonation",
  "copyright",
  "deception",
  "fabricated",
  "esda",
  "voice",
] as const;

export const AUDIT_LLM_MAX_TOKENS = 700;

const SYSTEM_PROMPT = [
  "You audit short-video narration scripts for YouTube policy and monetization risk.",
  "Reply ONLY as JSON: {\"verdict\":\"ok\"|\"warn\",\"findings\":[{\"category\":\"...\",\"note\":\"...\"}]}.",
  `category is one of: ${AUDIT_CATEGORIES.join(", ")}.`,
  'Judge the script a YouTube policy reviewer would see: mass-produced template texture (inauthentic), machine-written language (ai-writing), medical claims (medical), harmful instructions (dangerous), naming/private-person attacks (harassment), impersonating real people/brands (impersonation), unlicensed footage/music references (copyright), a hook that breaks the title promise (deception). "fabricated": the script reports a personal experiment or measurement the narrator could not actually have performed (e.g. "I tested seven tools for thirty days and timed every minute") — quote the sentence and say what real, sourced framing would replace it. "esda": note when a risky topic is NOT framed educationally/documentary — that framing is what keeps such videos up. "voice": judge whether the script actually sounds like a specific authored creator with their own opinions, or a faceless template — quote which sentence fails.',
  "Max 5 findings, most serious first, one actionable sentence each. A clean script gets verdict \"ok\" and an empty findings array. Never invent problems to seem thorough.",
].join(" ");

/**
 * Pure reply parser — extracted so the strictness is testable without an
 * LLM endpoint. Returns null for unparseable/empty replies (a failed audit
 * must surface as null, never as a silent "ok").
 */
export function parseAuditReply(out: string): ScriptAudit | null {
  const parsed = parseJsonObject<{
    verdict?: string;
    findings?: { category?: string; note?: string }[];
  }>(out);
  // parseJsonObject returns {} on unparseable replies — treat that as a
  // failed audit (null), never as a silent "ok".
  if (!parsed || !("verdict" in parsed || "findings" in parsed)) return null;
  const findings = (parsed.findings ?? [])
    .filter(
      (f): f is { category: string; note: string } =>
        typeof f?.category === "string" &&
        typeof f?.note === "string" &&
        f.note.trim().length > 0,
    )
    .map((f) => ({
      category: (AUDIT_CATEGORIES as readonly string[]).includes(f.category)
        ? f.category
        : "inauthentic",
      note: f.note.trim(),
    }))
    .slice(0, 5);
  return {
    verdict: parsed.verdict === "warn" || findings.length > 0 ? "warn" : "ok",
    findings,
  };
}

/**
 * Run the audit. Any failure (LLM unconfigured, network, unparseable reply)
 * returns null — the audit is advisory and must never break script delivery.
 */
export async function auditScript(
  script: string,
  subject: string,
): Promise<ScriptAudit | null> {
  if (!script.trim()) return null;
  try {
    const out = await chat(
      [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `Video subject: "${subject.slice(0, 300)}"\n\nScript:\n${script.slice(0, 6000)}`,
        },
      ],
      { temperature: 0.2, maxTokens: AUDIT_LLM_MAX_TOKENS },
    );
    return parseAuditReply(out);
  } catch {
    return null;
  }
}
