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
import { USER_PROMPT_BUDGET_CHARS, VARIANT_HINT_MAX_CHARS, CONTEXT_HINT_MAX_CHARS, ENGINE_MAX_SCRIPT_PROMPT_CHARS, GROUNDING_BLOCK_MAX_CHARS, PROMPT_BLOCK_SEPARATOR } from "@/lib/constants";

export const dynamic = "force-dynamic";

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

    // Optional live-web grounding (Serper). Graceful: no key / transient
    // failure → LLM-only script, logged but never fatal.
    const groundContext = body.ground_context === true;
    let grounded = false;
    let groundingBlock = "";
    if (groundContext) {
      const ctx = await researchContext(subject);
      if (ctx) {
        grounded = true;
        groundingBlock = ctx.block.slice(0, GROUNDING_BLOCK_MAX_CHARS);
      }
    }

    // Discovery carry-through: the angle/heat that justified this topic should
    // inform the script, not be dropped when the idea was applied.
    const contextHint = String(body.context_hint ?? "").trim();
    const whyNowBlock = contextHint
      ? `Why-now framing: ${contextHint.slice(0, CONTEXT_HINT_MAX_CHARS)}`
      : "";

    // Budget enforcement. The engine SILENTLY truncates overlong script
    // prompts at MAX_SCRIPT_PROMPT_CHARS (app/services/llm.py:860) — only a
    // server-side warning. We compose the blocks ourselves, so we decide what
    // gets cut: drop from the lowest priority (variant → why-now → grounding)
    // until the joined prompt fits, hard-clamp as a last resort, and log the
    // drop. Display order is fixed: user → delivery (explainer) → grounding →
    // why-now → variant.
    const orderedBlocks: { id: string; text: string }[] = [
      { id: "user", text: userPrompt.slice(0, USER_PROMPT_BUDGET_CHARS) },
      ...(mode === "explainer" ? [{ id: "delivery", text: HUMAN_DELIVERY_RULES }] : []),
      { id: "grounding", text: groundingBlock },
      { id: "context", text: whyNowBlock },
      { id: "variant", text: variant?.hint.slice(0, VARIANT_HINT_MAX_CHARS) ?? "" },
    ];
    // Drop order = lowest priority first. "delivery" is never dropped: it is
    // a mode contract, not an optional enrichment.
    const dropOrder = ["variant", "context", "grounding"];
    const active = new Set(orderedBlocks.filter((b) => b.text).map((b) => b.id));
    const joined = () =>
      orderedBlocks
        .filter((b) => active.has(b.id))
        .map((b) => b.text)
        .join(PROMPT_BLOCK_SEPARATOR);
    let videoScriptPrompt = joined();
    for (const id of dropOrder) {
      if (videoScriptPrompt.length <= ENGINE_MAX_SCRIPT_PROMPT_CHARS) break;
      active.delete(id);
      videoScriptPrompt = joined();
    }
    const hardClamped = videoScriptPrompt.length > ENGINE_MAX_SCRIPT_PROMPT_CHARS;
    if (hardClamped) {
      videoScriptPrompt = videoScriptPrompt.slice(0, ENGINE_MAX_SCRIPT_PROMPT_CHARS);
    }
    // Report drops in priority order (lowest first), not display order.
    const hadText = new Set(orderedBlocks.filter((b) => b.text).map((b) => b.id));
    const droppedBlocks = dropOrder.filter((id) => hadText.has(id) && !active.has(id));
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
        context_hint_chars: contextHint.length,
        mode,
        prompt_chars: videoScriptPrompt.length,
        // Budget enforcement trail: which optional blocks were cut to fit the
        // engine's 2000-char cap (empty = nothing dropped).
        ...(droppedBlocks.length > 0 || hardClamped
          ? { prompt_dropped: [...droppedBlocks, ...(hardClamped ? ["hard_clamped"] : [])].join(",") }
          : {}),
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
