import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { researchContext } from "@/lib/serper";
import { logActivity } from "@/lib/activity";
import { readWebUiSettings, safetySettingsFrom } from "@/lib/config";
import {
  BANNED_STYLE_RULE,
  HUMAN_DELIVERY_RULES,
  NARRATIVE_SYSTEM_PROMPT,
  RANKING_SYSTEM_PROMPT,
  SAFETY_FRAMING_RULES,
  VARIANT_HINTS,
  composePromptBlocks,
  type ScriptMode,
} from "@/lib/scriptPrompts";
import { checkPersonaAdherence, composePersonaBlock, parsePersona } from "@/lib/persona";
import { classifyTopicClaimDensity, classifyTopicRisk } from "@/lib/topicRisk";
import {
  checkNarrativeScript,
  checkRankingScript,
  insertParagraphPauses,
} from "@/lib/scriptCheck";
import { factLint, lintFabricatedPersona, scanScriptSafety } from "@/lib/scriptSafety";
import { auditScript } from "@/lib/audit";
import { GROUNDING_BLOCK_MAX_CHARS } from "@/lib/constants";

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
    const mode: ScriptMode =
      body.mode === "explainer" || body.mode === "ranking" ? body.mode : "narrative";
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
    // failure → LLM-only script, logged but never fatal. Sources are kept
    // for the provenance trail (returned to the client and logged).
    // AUTO-GROUNDING: when the client leaves ground_context unset (auto) and
    // the safety settings allow it, two subject classes get grounding forced
    // on: (a) risky topics (health/crime/money/danger/conflict —
    // classifyTopicRisk), where unverifiable claims are the worst combination
    // the pre-run gate can see, and (b) CLAIM-DENSE topics
    // (classifyTopicClaimDensity: rankings, comparisons, reviews) — their
    // deliverable is verifiable specifics, and an ungrounded model invents
    // test results and measurements instead. Explicit true/false from the
    // client always wins.
    const settings = await readWebUiSettings();
    const safetyCfg = safetySettingsFrom(settings.safety);
    const risk = classifyTopicRisk(subject);
    const claimDense = classifyTopicClaimDensity(subject);
    const groundAuto =
      body.ground_context === undefined &&
      safetyCfg.grounding_auto_risky &&
      (risk.risky || claimDense);
    const groundContext = body.ground_context === true || groundAuto;
    // Claim-dense topics also search the discovery idea's searchable keyword
    // (e.g. "best ai tools" alongside the full title) — the ranking entries a
    // script must name are what that query surfaces, not the title's phrasing.
    const videoKeyword = String(body.video_keyword ?? "").trim();
    const extraQueries = claimDense && videoKeyword ? [videoKeyword] : [];
    let grounded = false;
    let groundingBlock = "";
    let groundingSources: { title: string; link: string }[] = [];
    if (groundContext) {
      const ctx = await researchContext(subject, extraQueries);
      if (ctx) {
        grounded = true;
        groundingBlock = ctx.block.slice(0, GROUNDING_BLOCK_MAX_CHARS);
        groundingSources = ctx.sources;
      }
    }

    // Channel persona (Settings): user-authored voice + standing takes,
    // injected system-side for both contracted modes (narrative + ranking).
    // Never dropped, never clamped away silently — composeSystemPrompt
    // hard-guards the engine cap. The explainer keeps the engine's default
    // system prompt (persona rides as a user contract block instead).
    const persona = parsePersona(settings.persona);
    const personaBlock = composePersonaBlock(persona);
    const contractPrompt =
      mode === "narrative"
        ? NARRATIVE_SYSTEM_PROMPT
        : mode === "ranking"
          ? RANKING_SYSTEM_PROMPT
          : "";
    const systemPrompt = contractPrompt
      ? personaBlock
        ? `${contractPrompt}\n\n${personaBlock}`
        : contractPrompt
      : "";

    // Discovery carry-through: the angle/heat that justified this topic should
    // inform the script, not be dropped when the idea was applied.
    const contextHint = String(body.context_hint ?? "").trim();

    // Budget enforcement via the shared composer (lib/scriptPrompts.ts): the
    // engine SILENTLY truncates overlong script prompts at
    // MAX_SCRIPT_PROMPT_CHARS (app/services/llm.py:860) — we compose the
    // blocks ourselves, so we decide what gets cut: drop from the lowest
    // priority (variant → why-now → grounding) until the joined prompt fits,
    // hard-clamp as a last resort, and surface every drop (response + log).
    // Never-droppable contracts sit FIRST so a hard clamp eats the user's
    // free-text tail, never the safety/persona contracts. Narrative mode
    // carries persona + safety inside the system prompt; explainer (engine
    // default system prompt) needs them as user blocks.
    const { prompt: videoScriptPrompt, droppedBlocks, hardClamped } = composePromptBlocks({
      contracts:
        mode === "explainer"
          ? [
              { id: "persona", text: personaBlock },
              { id: "safety", text: `${SAFETY_FRAMING_RULES} ${BANNED_STYLE_RULE}` },
              { id: "delivery", text: HUMAN_DELIVERY_RULES },
            ]
          : [],
      user: userPrompt,
      grounding: groundingBlock,
      // The composer clamps the whole prefixed block so the cap includes the
      // "Why-now framing:" label itself.
      context: contextHint ? `Why-now framing: ${contextHint}` : "",
      variant: variant?.hint ?? "",
    });
    const r = await mpt.generateScript({
      video_subject: subject.slice(0, 500),
      video_language: body.video_language ?? "",
      paragraph_number: requestedParagraphs,
      video_script_prompt: videoScriptPrompt,
      // Narrative mode replaces the engine's generic explainer system prompt
      // wholesale (llm.py:908). Delivery rules live inside the narrative
      // prompt already, so they are not duplicated at the user level there.
      ...(systemPrompt ? { custom_system_prompt: systemPrompt } : {}),
    });
    let script = r.data?.video_script ?? r.data?.response ?? "";
    // Deterministic breath pauses: the engine's format_response strips ALL
    // bracketed text from generated scripts (llm.py:979), so any tag the LLM
    // wrote is already gone by now — insert them here instead. Idempotent.
    script = insertParagraphPauses(script);
    // Structural gate is contract-modes-only: explainer users did not opt
    // into a beat contract, so paragraph-count messaging would be noise. The
    // duration window stays meaningful for all modes, checked client-side.
    const issues =
      mode === "narrative"
        ? checkNarrativeScript({
            script,
            requestedParagraphs,
            voiceRate: Number(body.voice_rate) || undefined,
          })
        : mode === "ranking"
          ? checkRankingScript({
              script,
              requestedParagraphs,
              voiceRate: Number(body.voice_rate) || undefined,
            })
          : [];
    // Monetization-safety tier 1: deterministic scan (policy hits block the
    // render later, in the generate route; style hits warn). Language note:
    // the tell-lexicon and density rules only fire on Latin-script text, so
    // non-English scripts are scanned by the policy patterns alone.
    const safety = scanScriptSafety(script);
    // Persona adherence (W2 enforcement): injection alone isn't enforcement —
    // verify the output. ≥1 standing take must surface (paraphrase-tolerant)
    // and the signature line must close the script. Style-level: a missed
    // take is a quality problem, not a removal risk. Merged into safety.style
    // so the UI panel shows one combined list.
    const personaFindings = checkPersonaAdherence(script, persona);
    safety.style.push(...personaFindings);
    // Fact lint (grounding consistency): when the script was grounded, every
    // number/year/proper-noun must trace back to the research pack — an
    // unmatched claim is the exact spot the LLM invented a specific.
    // UNGROUNDED persona-claim lint: without a research pack the fact-lint
    // has nothing to trace against, so the fabrication-prone shapes ("I
    // tested X for thirty days") get their own deterministic check instead —
    // the gate that would have caught the invented 30-day experiment.
    const factWarnings = grounded
      ? factLint(script, groundingBlock)
      : [];
    const personaClaims = grounded ? [] : lintFabricatedPersona(script);
    safety.style.push(...personaClaims);
    // Tier-2 LLM audit, only when tier 1 found no policy hit (a script that
    // already fails deterministically doesn't earn a second opinion). Never
    // fatal: auditScript returns null on any failure.
    const audit =
      body.audit !== false && safety.policy.length === 0 && script.trim()
        ? await auditScript(script, subject)
        : null;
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
        // Safety trail: deterministic scan + audit outcome, for the activity
        // log and (via the client) the pre-render panel.
        style_hits: safety.style.map((f) => f.rule).join(","),
        policy_hits: safety.policy.map((f) => f.rule).join(","),
        persona_hits: personaFindings.map((f) => f.rule).join(","),
        fact_warnings: factWarnings.length,
        ...(claimDense ? { claim_dense: true } : {}),
        ...(extraQueries.length > 0 ? { keyword_query: videoKeyword.slice(0, 80) } : {}),
        audit_verdict: audit?.verdict ?? "skipped",
        ...(groundAuto ? { ground_auto: true, risk_domains: risk.domains.join(",") } : {}),
      },
    });
    return NextResponse.json({
      script,
      issues,
      mode,
      variant: variant?.id ?? null,
      safety,
      factWarnings,
      audit,
      grounded,
      // Auto-grounding provenance: the UI labels it so the user knows why a
      // grounded script appeared with the toggle off. claim_dense names the
      // claim-density branch that triggered it.
      ground_auto: groundAuto,
      claim_dense: claimDense,
      risk_domains: risk.domains,
      sources: groundingSources,
      // Prompt audit: what actually rode along to the engine and what the
      // budget dropped — the UI renders this so drops are never silent.
      prompt_chars: videoScriptPrompt.length,
      context_hint_chars: contextHint.length,
      dropped_blocks: droppedBlocks,
      hard_clamped: hardClamped,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "script", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
