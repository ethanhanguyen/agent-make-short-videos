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
  rankingShapeBlockFor,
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
import { auditScript, type ScriptAudit } from "@/lib/audit";
import { SCRIPT_SCORE_ACCEPT, scoreScriptCandidate, type ScriptScorecard } from "@/lib/scriptScore";
import { GROUNDING_BLOCK_MAX_CHARS } from "@/lib/constants";

export const dynamic = "force-dynamic";

/** Candidates per best-of-N round (the variant hints are the divergence axes
 *  — the app path exposes no temperature knob). */
const BEST_OF_N_CANDIDATES = 3;

/** One generated+scored script candidate. */
interface ScriptCandidate {
  variantId: string | null;
  script: string;
  scorecard: ScriptScorecard;
  composed: { prompt: string; droppedBlocks: string[]; hardClamped: boolean };
}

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

    // Ranking-deliverable backstop: a claim-dense topic that reaches a
    // non-ranking contract (explicit narrative/explainer pick, or stale
    // client routing state) still gets the deliverable pressure — as a
    // never-droppable contract block, immune to the user-prompt budget
    // slice. The ranking contract itself needs no block — it IS the
    // deliverable.
    const rankingShapeBlock = rankingShapeBlockFor(claimDense, mode);
    const shapeContract = rankingShapeBlock
      ? [{ id: "ranking-shape", text: rankingShapeBlock }]
      : [];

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
    const composeFor = (hint: string) =>
      composePromptBlocks({
        contracts: [
          ...(mode === "explainer"
            ? [
                { id: "persona", text: personaBlock },
                { id: "safety", text: `${SAFETY_FRAMING_RULES} ${BANNED_STYLE_RULE}` },
                { id: "delivery", text: HUMAN_DELIVERY_RULES },
              ]
            : []),
          ...shapeContract,
        ],
        user: userPrompt,
        grounding: groundingBlock,
        // The composer clamps the whole prefixed block so the cap includes the
        // "Why-now framing:" label itself.
        context: contextHint ? `Why-now framing: ${contextHint}` : "",
        variant: hint,
      });

    // Generation loop: N parallel candidates scored by the deterministic
    // scorecard, best ships; below the accept threshold, ONE revise round
    // conditioned on the named failures (score-then-revise beats
    // score-then-reroll: the revision is diagnosed, not re-rolled; more
    // rounds drift into LLM-judging-itself). Default stays a single
    // candidate — cost-neutral until the client opts in.
    const voiceRate = Number(body.voice_rate) || undefined;
    const bestOfN = body.best_of_n === true;
    const candidateDefs: { id: string; hint: string }[] = bestOfN
      ? VARIANT_HINTS.slice(0, BEST_OF_N_CANDIDATES).map((v) => ({ id: v.id, hint: v.hint }))
      : [{ id: variant?.id ?? "", hint: variant?.hint ?? "" }];

    const candidateResults = await Promise.allSettled(
      candidateDefs.map(async (cand): Promise<ScriptCandidate> => {
        const composed = composeFor(cand.hint);
        const r = await mpt.generateScript({
          video_subject: subject.slice(0, 500),
          video_language: body.video_language ?? "",
          paragraph_number: requestedParagraphs,
          video_script_prompt: composed.prompt,
          // Narrative/ranking replace the engine's generic explainer system
          // prompt wholesale (llm.py:908). Delivery rules live inside the
          // contract already, so they are not duplicated at the user level.
          ...(systemPrompt ? { custom_system_prompt: systemPrompt } : {}),
        });
        let script = r.data?.video_script ?? r.data?.response ?? "";
        // Deterministic breath pauses: the engine's format_response strips
        // ALL bracketed text from generated scripts (llm.py:979), so any tag
        // the LLM wrote is already gone by now — insert them here instead.
        script = insertParagraphPauses(script);
        const scorecard = scoreScriptCandidate({
          script,
          subject,
          mode,
          grounded,
          groundingBlock,
          requestedParagraphs,
          voiceRate,
        });
        return { variantId: cand.id || null, script, scorecard, composed };
      }),
    );
    const okCandidates = candidateResults.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    if (okCandidates.length === 0) {
      // Every lane failed — surface the first rejection exactly as the
      // single-candidate path did (the catch turns it into a 502).
      throw (
        candidateResults.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason ??
        new Error("script generation failed")
      );
    }
    // Highest deterministic score wins; ties keep the earlier candidate
    // (VARIANT_HINTS order is the display order the UI would show anyway).
    let best = okCandidates[0];
    for (const c of okCandidates.slice(1)) {
      if (c.scorecard.score > best.scorecard.score) best = c;
    }

    // Tier-2 audit BEFORE the revise decision: the deterministic scorecard
    // cannot see a soft fabricated-persona claim ("I sat down and ranked…")
    // — only the audit can. A "fabricated" finding now feeds the revise
    // round's failure list and can trigger it even at a passing score, so
    // the loop closes around the audit instead of the audit being
    // display-only. Policy hits still skip the audit entirely (a script
    // that fails deterministically doesn't earn a second opinion).
    const auditFor = (s: string): Promise<ScriptAudit | null> =>
      body.audit !== false && scanScriptSafety(s).policy.length === 0 && s.trim()
        ? auditScript(s, subject)
        : Promise.resolve(null);
    const preAudit = await auditFor(best.script);
    const auditFailureNotes = (preAudit?.findings ?? [])
      .filter((f) => f.category === "fabricated")
      .map((f) => f.note);
    // The audit that ships with the script: the winner's pre-revision audit,
    // replaced by the revision's own audit when a revision ships.
    let finalAudit = preAudit;

    // One revise round when the winner misses the accept threshold OR the
    // audit found fabricated-persona claims: same blocks, user block carries
    // the named failures as the fix list. The prior draft is deliberately
    // NOT attached — the 2000-char engine cap would hard-clamp the failure
    // list before the model reads it, and a diagnosed fresh draft beats a
    // truncated edit.
    let revised = false;
    if (
      (best.scorecard.score < SCRIPT_SCORE_ACCEPT || auditFailureNotes.length > 0) &&
      best.scorecard.failures.length + auditFailureNotes.length > 0
    ) {
      const revisePrompt = composePromptBlocks({
        contracts: [
          ...(mode === "explainer"
            ? [
                { id: "persona", text: personaBlock },
                { id: "safety", text: `${SAFETY_FRAMING_RULES} ${BANNED_STYLE_RULE}` },
                { id: "delivery", text: HUMAN_DELIVERY_RULES },
              ]
            : []),
          ...shapeContract,
        ],
        user: [
          userPrompt,
          "A previous draft of this script failed these checks — write a corrected script that passes every one of them, keeping what worked:",
          ...best.scorecard.failures.map((f) => `- ${f}`),
          ...auditFailureNotes.map((note) => `- ${note}`),
        ].join("\n"),
        grounding: groundingBlock,
        context: contextHint ? `Why-now framing: ${contextHint}` : "",
        variant: "",
      }).prompt;
      try {
        const r = await mpt.generateScript({
          video_subject: subject.slice(0, 500),
          video_language: body.video_language ?? "",
          paragraph_number: requestedParagraphs,
          video_script_prompt: revisePrompt,
          ...(systemPrompt ? { custom_system_prompt: systemPrompt } : {}),
        });
        let revScript = r.data?.video_script ?? r.data?.response ?? "";
        revScript = insertParagraphPauses(revScript);
        const revScore = scoreScriptCandidate({
          script: revScript,
          subject,
          mode,
          grounded,
          groundingBlock,
          requestedParagraphs,
          voiceRate,
        });
        const revAudit = await auditFor(revScript);
        // Ship-rule: a strictly better score always wins; an equal score wins
        // when the revision removed fabricated-persona findings (the
        // audit-triggered revise's whole point — same structure, honest
        // framing).
        const fabCount = (a: ScriptAudit | null) =>
          (a?.findings ?? []).filter((f) => f.category === "fabricated").length;
        if (
          revScore.score > best.scorecard.score ||
          (revScore.score === best.scorecard.score && fabCount(revAudit) < fabCount(preAudit))
        ) {
          best = {
            variantId: best.variantId,
            script: revScript,
            scorecard: revScore,
            composed: { prompt: revisePrompt, droppedBlocks: [], hardClamped: false },
          };
          finalAudit = revAudit;
          revised = true;
        }
      } catch {
        // Revise is best-effort: the scored winner ships regardless.
      }
    }

    const script = best.script;
    const videoScriptPrompt = best.composed.prompt;
    const droppedBlocks = best.composed.droppedBlocks;
    const hardClamped = best.composed.hardClamped;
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
    // Tier-2 audit: computed pre-revision (and re-run for a shipped
    // revision) so it could inform the revise decision — see auditFor.
    const audit = finalAudit;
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
        ...(best.variantId ? { variant: best.variantId } : {}),
        // Generation-loop trail: candidate count, winning score, revise flag.
        ...(bestOfN ? { best_of_n: candidateDefs.length } : {}),
        script_score: best.scorecard.score,
        ...(revised ? { revised: true } : {}),
        // Safety trail: deterministic scan + audit outcome, for the activity
        // log and (via the client) the pre-render panel.
        style_hits: safety.style.map((f) => f.rule).join(","),
        policy_hits: safety.policy.map((f) => f.rule).join(","),
        persona_hits: personaFindings.map((f) => f.rule).join(","),
        fact_warnings: factWarnings.length,
        ...(claimDense ? { claim_dense: true } : {}),
        ...(rankingShapeBlock ? { ranking_shape_block: true } : {}),
        ...(extraQueries.length > 0 ? { keyword_query: videoKeyword.slice(0, 80) } : {}),
        ...(auditFailureNotes.length > 0 ? { audit_fab_findings: auditFailureNotes.length } : {}),
        ...(revised && auditFailureNotes.length > 0 ? { audit_revise: true } : {}),
        audit_verdict: audit?.verdict ?? "skipped",
        ...(groundAuto ? { ground_auto: true, risk_domains: risk.domains.join(",") } : {}),
      },
    });
    return NextResponse.json({
      script,
      issues,
      mode,
      variant: best.variantId,
      // Deterministic scorecard for the winner — the co-pilot renders it and
      // the activity log records it for regression tracking.
      scorecard: best.scorecard,
      // Losing candidates (best-of-N only): the "alternatives" browser's data.
      alternates: bestOfN
        ? okCandidates
            .filter((c) => c !== best)
            .map((c) => ({ variant: c.variantId, script: c.script, score: c.scorecard.score }))
        : [],
      revised,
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
