// Channel persona (W1): the human-authored voice that makes every script
// "an opinion only you would have" — the actual fix for YouTube's
// "inauthentic content" review, which pattern-matches template sameness
// across a channel. Authored ONCE per channel in Settings, injected into
// every script generation; an LLM inventing an "opinion" is the opposite of
// authentic, so this block is always user text, never model text.

import { ENGINE_MAX_SYSTEM_PROMPT_CHARS } from "./constants";

/** Hard cap — persona rides in the system prompt (engine cap 8000 chars,
 *  narrative prompt ≈2.5K + safety ≈0.8K), so 1200 keeps composition
 *  comfortably inside the cap with room for the grounding-era growth. */
export const PERSONA_MAX_CHARS = 1200;

/**
 * Wrap the raw persona text as a system-prompt block. Empty/whitespace
 * personas compose to "" so the caller can splice without conditionals.
 */
export function composePersonaBlock(persona: string): string {
  const text = persona.trim();
  if (!text) return "";
  return [
    "CHANNEL VOICE — you write as this specific creator. Their voice, phrasing",
    "and standing takes below are yours to use; at least one of their opinions",
    "must surface in the script, clearly as opinion:",
    text.slice(0, PERSONA_MAX_CHARS),
  ].join("\n");
}

/** Compose the final system prompt: base + persona block, budget-guarded. */
export function composeSystemPrompt(
  base: string,
  persona: string,
  cap: number = ENGINE_MAX_SYSTEM_PROMPT_CHARS,
): string {
  const block = composePersonaBlock(persona);
  const composed = block ? `${base}\n\n${block}` : base;
  return composed.slice(0, cap);
}
