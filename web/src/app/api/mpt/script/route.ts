import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { researchContext } from "@/lib/serper";
import { logActivity } from "@/lib/activity";
import {
  HUMAN_DELIVERY_RULES,
  NARRATIVE_SYSTEM_PROMPT,
  VARIANT_HINTS,
  type ScriptMode,
} from "@/lib/scriptPrompts";
import {
  checkNarrativeScript,
  insertParagraphPauses,
} from "@/lib/scriptCheck";
import { USER_PROMPT_BUDGET_CHARS, VARIANT_HINT_MAX_CHARS, CONTEXT_HINT_MAX_CHARS } from "@/lib/constants";

export const dynamic = "force-dynamic";
/** Budget for user prompt + app-appended blocks so the engine's clamping
 *  (2000 chars) can never silently truncate user text. */
const MAX_APPENDED_PROMPT_CHARS = USER_PROMPT_BUDGET_CHARS;

export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    subject = String(body?.video_subject ?? "");
    if (!body?.video_subject) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const mode: ScriptMode = body.mode === "explainer" ? "explainer" : "narrative";
    const requestedParagraphs = Math.min(Math.max(Number(body.paragraph_number) || 1, 1), 10);
    const userPrompt = String(body.video_script_prompt ?? "").trim();
    // Version variants: an optional structural angle from a fixed allowlist
    // (VARIANT_HINTS ids) that makes repeated generations genuinely diverge.
    const variantId = String(body.variant_hint ?? "");
    const variant = VARIANT_HINTS.find((v) => v.id === variantId);
    // Delivery rules are composed exactly once: inside the narrative system
    // prompt (rule 5) for narrative mode, appended at the user level for the
    // explainer path. Never both.
    const blocks: string[] = [
      userPrompt,
      ...(mode === "explainer" ? [HUMAN_DELIVERY_RULES] : []),
    ].filter(Boolean);

    // Optional live-web grounding (Serper). Graceful: no key / transient
    // failure → LLM-only script, logged but never fatal.
    const groundContext = body.ground_context === true;
    let grounded = false;
    if (groundContext) {
      const ctx = await researchContext(subject);
      if (ctx) {
        grounded = true;
        blocks.push(ctx.block.slice(0, MAX_APPENDED_PROMPT_CHARS));
      }
    }

    // Discovery carry-through: the angle/heat that justified this topic should
    // inform the script, not be dropped when the idea was applied.
    const contextHint = String(body.context_hint ?? "").trim();
    if (contextHint) blocks.push(`Why-now framing: ${contextHint.slice(0, CONTEXT_HINT_MAX_CHARS)}`);
    // Variant angle last: it steers the opening strategy, never overrides the
    // story contract or user prompt (VARIANT_HINT_MAX_CHARS is a static guard).
    if (variant) blocks.push(variant.hint.slice(0, VARIANT_HINT_MAX_CHARS));

    const videoScriptPrompt = blocks.join("\n\n");
    const r = await mpt.generateScript({
      video_subject: subject.slice(0, 500),
      video_language: body.video_language ?? "",
      paragraph_number: requestedParagraphs,
      video_script_prompt: videoScriptPrompt,
      // Narrative mode replaces the engine's generic explainer system prompt
      // wholesale (llm.py:908). Delivery rules live inside the narrative
      // prompt already, so they are not duplicated at the user level there.
      ...(mode === "narrative" ? { custom_system_prompt: NARRATIVE_SYSTEM_PROMPT } : {}),
    });
    let script = r.data?.video_script ?? r.data?.response ?? "";
    // Deterministic breath pauses: the engine's format_response strips ALL
    // bracketed text from generated scripts (llm.py:979), so any tag the LLM
    // wrote is already gone by now — insert them here instead. Idempotent.
    script = insertParagraphPauses(script);
    // Structural gate is narrative-only: explainer users did not opt into the
    // beat contract, so paragraph-count messaging would be noise. The
    // duration window stays meaningful for both, checked client-side.
    const issues =
      mode === "narrative"
        ? checkNarrativeScript({
            script,
            requestedParagraphs,
            voiceRate: Number(body.voice_rate) || undefined,
          })
        : [];
    await logActivity({
      kind: "script",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: {
        chars: script.length,
        grounded,
        context_hint: Boolean(contextHint),
        mode,
        prompt_chars: videoScriptPrompt.length,
        issues: issues.length,
        ...(variant ? { variant: variant.id } : {}),
      },
    });
    return NextResponse.json({ script, issues, mode, variant: variant?.id ?? null });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "script", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
