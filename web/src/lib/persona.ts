// Channel persona v2: the human-authored voice that makes every script
// "an opinion only you would have" — the actual fix for YouTube's
// "inauthentic content" review, which pattern-matches template sameness
// across a channel. Authored ONCE per channel in Settings, injected into
// every script generation; an LLM inventing an "opinion" is the opposite of
// authentic, so this block is always user text, never model text.
//
// v2 structures the profile ({ voice, takes[], signature }) so adherence can
// be VERIFIED, not just requested: checkPersonaAdherence deterministically
// checks that a standing take actually surfaced and the signature landed.

import { ENGINE_MAX_SYSTEM_PROMPT_CHARS } from "./constants";

export interface PersonaProfile {
  /** How you talk: mechanical style rules (sentence length, tense, person). */
  voice: string;
  /** Standing opinions — at least one must surface in every script. */
  takes: string[];
  /** Signature sign-off / ritual phrase that closes the script. */
  signature: string;
}

export const PERSONA_VOICE_MAX_CHARS = 1200;
export const PERSONA_TAKE_MAX_CHARS = 200;
export const PERSONA_SIGNATURE_MAX_CHARS = 140;
/** A persona with fewer takes sanitizes into generic "authenticity" — worse
 *  than none. Enforced by the Settings save gate, not silently clamped. */
export const PERSONA_MIN_TAKES = 3;

/** Adherence finding — same shape as scriptSafety's SafetyFinding so routes
 *  can merge both into one warning panel without a conversion step. */
export interface PersonaFinding {
  rule: string;
  message: string;
}

const EMPTY: PersonaProfile = { voice: "", takes: [], signature: "" };

/**
 * Parse whatever webui.json holds (legacy freeform string from v1, or a v2
 * object) into a clean profile. Never throws — a malformed persona degrades
 * to empty, and an empty persona is a legitimate "feature off".
 */
export function parsePersona(raw: unknown): PersonaProfile {
  if (typeof raw === "string") {
    return { ...EMPTY, voice: raw.trim() };
  }
  if (!raw || typeof raw !== "object") return EMPTY;
  const o = raw as Record<string, unknown>;
  const takes = Array.isArray(o.takes)
    ? o.takes.map(String).map((t) => t.trim()).filter(Boolean).slice(0, 10)
    : [];
  return {
    voice: typeof o.voice === "string" ? o.voice.trim().slice(0, PERSONA_VOICE_MAX_CHARS) : "",
    takes: takes.map((t) => t.slice(0, PERSONA_TAKE_MAX_CHARS)),
    signature:
      typeof o.signature === "string" ? o.signature.trim().slice(0, PERSONA_SIGNATURE_MAX_CHARS) : "",
  };
}

export function isEmptyPersona(p: PersonaProfile): boolean {
  return !p.voice && p.takes.length === 0 && !p.signature;
}

/**
 * Quality gate for the Settings save path. Returns an error message when the
 * persona is partially filled but too weak to enforce (a 1-take persona
 * reads as a slogan, not a voice). Empty personas are always valid — off.
 */
export function personaValidationError(p: PersonaProfile): string | null {
  if (isEmptyPersona(p)) return null;
  const filled = [p.voice, p.takes.length > 0 ? "t" : "", p.signature].filter(Boolean).length;
  if (filled === 0) return null;
  if (p.takes.length > 0 && p.takes.length < PERSONA_MIN_TAKES) {
    return `A persona needs at least ${PERSONA_MIN_TAKES} standing takes (you have ${p.takes.length}) — fewer sanitizes into a slogan. Add takes or clear the persona.`;
  }
  if (!p.voice.trim()) {
    return "Add a voice description (how you talk) — it is what the style rules enforce against.";
  }
  return null;
}

/**
 * Wrap the persona as a system-prompt block with enforceable expectations:
 * ≥1 standing take surfaced as owned opinion, signature closes the script.
 * Empty personas compose to "" so callers can splice without conditionals.
 */
export function composePersonaBlock(p: PersonaProfile): string {
  if (isEmptyPersona(p)) return "";
  const lines: string[] = [
    "CHANNEL VOICE — you write as this specific creator. Everything below is",
    "user-authored; at least ONE standing take must surface in the script,",
    "clearly as that creator's own opinion:",
  ];
  if (p.voice) lines.push(`Voice: ${p.voice.slice(0, PERSONA_VOICE_MAX_CHARS)}`);
  if (p.takes.length > 0) {
    lines.push("Standing takes (weave one in naturally, never verbatim-listed):");
    p.takes.forEach((t, i) => lines.push(`${i + 1}. ${t}`));
  }
  if (p.signature) {
    lines.push(
      `Signature: end the script with this exact ritual line: "${p.signature.slice(0, PERSONA_SIGNATURE_MAX_CHARS)}"`,
    );
  }
  return lines.join("\n");
}

/** Compose the final system prompt: base + persona block, budget-guarded. */
export function composeSystemPrompt(
  base: string,
  persona: unknown,
  cap: number = ENGINE_MAX_SYSTEM_PROMPT_CHARS,
): string {
  const block = composePersonaBlock(parsePersona(persona));
  const composed = block ? `${base}\n\n${block}` : base;
  return composed.slice(0, cap);
}

// ── Adherence verification ──────────────────────────────────────────────────

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CONTENT_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "of", "in", "on", "at", "to", "for",
  "with", "is", "are", "was", "were", "be", "been", "that", "this", "it",
  "its", "as", "by", "from", "they", "them", "their", "we", "our", "you",
  "your", "i", "my", "me", "he", "she", "his", "her", "not", "no", "so",
  "if", "then", "than", "there", "here", "what", "who", "how", "why", "when",
]);

function contentWords(s: string): string[] {
  return normalize(s)
    .split(" ")
    .filter((w) => w.length > 2 && !CONTENT_STOPWORDS.has(w));
}

function sentences(script: string): string[] {
  return script.split(/(?<=[.!?。！？…])\s+/).filter((s) => s.trim());
}

/**
 * Verify the output against the persona (W2 enforcement):
 *  - take-citation: ≥1 standing take's content words must appear (≥60%
 *    overlap) in some script sentence — paraphrase-tolerant, verbatim-not-
 *    required. Zero cited takes = the model ignored the persona.
 *  - signature: when defined, the ritual line must close the script.
 * Findings are style-level (warn), never policy — a missed take is a quality
 * problem, not a removal risk.
 */
export function checkPersonaAdherence(
  script: string,
  persona: unknown,
): PersonaFinding[] {
  const p = parsePersona(persona);
  if (isEmptyPersona(p) || !script.trim()) return [];
  const findings: PersonaFinding[] = [];
  const sents = sentences(script);
  const sentWords = sents.map((s) => new Set(contentWords(s)));

  if (p.takes.length > 0) {
    const cited = p.takes.some((take) => {
      const tw = contentWords(take);
      if (tw.length === 0) return false;
      return sentWords.some((sw) => {
        const shared = tw.filter((w) => sw.has(w)).length;
        return (shared / tw.length) * 100 >= 60;
      });
    });
    if (!cited) {
      findings.push({
        rule: "persona-take-missing",
        message: `None of your standing takes surfaced in this script (${p.takes.length} defined) — the persona is decoration unless its opinions appear. Weave one in.`,
      });
    }
  }

  if (p.signature) {
    const tail = sents.slice(-1).join(" ");
    const sigWords = contentWords(p.signature);
    const tailWords = new Set(contentWords(tail));
    const shared = sigWords.filter((w) => tailWords.has(w)).length;
    if (sigWords.length === 0 || (shared / sigWords.length) * 100 < 60) {
      findings.push({
        rule: "persona-signature-missing",
        message: `Your signature line ("${p.signature}") doesn't close this script — the ritual is the brand-memory hook; land it in the final sentence.`,
      });
    }
  }

  return findings;
}
