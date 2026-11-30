import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { researchContext } from "@/lib/serper";
import { logActivity } from "@/lib/activity";
import {
  readWebUiSettings,
  resolveLlmEndpoint,
  safetySettingsFrom,
  scriptFusionEnabled,
} from "@/lib/config";
import { chat, parseJsonObject } from "@/lib/llm";
import { readPricing, record } from "@/lib/costServer";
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
import { factLint, lintFabricatedPersona, lintTitleHook, scanScriptSafety } from "@/lib/scriptSafety";
import { auditScript, type ScriptAudit } from "@/lib/audit";
import { SCRIPT_SCORE_ACCEPT, scoreScriptCandidate, type ScriptScorecard } from "@/lib/scriptScore";
import {
  FUSED_OUTPUT_CONTRACT,
  beatsOutsideWordBudget,
  joinBeats,
  parseFusedReply,
} from "@/lib/scriptFusion";
import {
  ESTIMATED_CHARS_PER_TOKEN,
  FUSION_LLM_MAX_TOKENS,
  GROUNDING_BLOCK_MAX_CHARS,
  TITLE_CANDIDATE_COUNT,
  TITLE_REGEN_LLM_MAX_TOKENS,
} from "@/lib/constants";

export const dynamic = "force-dynamic";

/** Candidates per best-of-N round (the variant hints are the divergence axes
 *  — the app path exposes no temperature knob). */
const BEST_OF_N_CANDIDATES = 3;

/** One generated+scored script candidate. */
interface ScriptCandidate {
  variantId: string | null;
  script: string;
  /** Beat-aligned footage terms (fused path only; engine fallback = []). */
  terms: string[];
  /** Title candidates (fused path only; linted against the final script). */
  titles: string[];
  /** Which path produced it — the activity log's fusion trail. */
  via: "fused" | "engine";
  /** Fused-only: beats far outside the 40–80-word contract (log signal). */
  offBudget?: number;
  /** Engine-fallback reason (fused active but the reply was unusable). */
  fallbackReason?: string;
  scorecard: ScriptScorecard;
  composed: { prompt: string; droppedBlocks: string[]; hardClamped: boolean };
}

/** Estimated-cost record for engine-path LLM calls: the engine endpoints
 *  return no token usage (app/controllers/v1/llm.py), so their spend would
 *  otherwise be invisible in the ledger. chars→tokens at the configured
 *  divisor; `estimated` marks it as an estimate, not a metered reading. */
async function recordEstimatedLlm(
  model: string,
  promptChars: number,
  completionChars: number,
): Promise<void> {
  const input_tokens = Math.ceil(promptChars / ESTIMATED_CHARS_PER_TOKEN);
  const output_tokens = Math.ceil(completionChars / ESTIMATED_CHARS_PER_TOKEN);
  const pricing = await readPricing();
  const p = pricing.llm_per_1m_tokens[model] ?? pricing.llm_per_1m_tokens.default;
  const cost =
    (input_tokens / 1e6) * p.input + (output_tokens / 1e6) * p.output;
  await record({
    ts: Date.now(),
    kind: "llm",
    measured: false,
    estimated: true,
    model,
    input_tokens,
    output_tokens,
    cost: Math.round(cost * 1e6) / 1e6,
  }).catch(() => {
    /* cost tracking must never break the flow */
  });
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
    // Variant runs pass a pre-fetched grounding block (one Serper call for the
    // whole run via /api/mpt/grounding) instead of re-researching per call.
    // The block rides the same cap and the same factLint as a self-fetched one.
    const clientBlock = String(body.grounding_block ?? "").trim();
    if (clientBlock) {
      grounded = true;
      groundingBlock = clientBlock.slice(0, GROUNDING_BLOCK_MAX_CHARS);
      groundingSources = Array.isArray(body.grounding_sources)
        ? body.grounding_sources
            .slice(0, 12)
            .map((s: { title?: unknown; link?: unknown }) => ({
              title: String(s?.title ?? ""),
              link: String(s?.link ?? ""),
            }))
            .filter((s: { title: string; link: string }) => s.title || s.link)
        : [];
    } else if (groundContext) {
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

    // Fused generation: ONE chat() call returns beats + terms + titles.
    // Contracted modes only (narrative/ranking) — explainer's system prompt is
    // the engine's own default, which we do not reproduce here (drift risk),
    // so explainer always takes the engine path. Any parse/validation failure
    // degrades to exactly the pre-fusion engine path, with the reason logged.
    const fusionOn = scriptFusionEnabled(settings.script_fusion) && Boolean(systemPrompt);
    const fusionEndpoint = fusionOn ? await resolveLlmEndpoint() : null;
    const fusionActive = fusionOn && fusionEndpoint !== null;
    const fusionFallbackReason = fusionOn && !fusionEndpoint ? "llm_not_configured" : "";

    const engineScript = async (composedPrompt: string) => {
      const r = await mpt.generateScript({
        video_subject: subject.slice(0, 500),
        video_language: body.video_language ?? "",
        paragraph_number: requestedParagraphs,
        video_script_prompt: composedPrompt,
        ...(systemPrompt ? { custom_system_prompt: systemPrompt } : {}),
      });
      let script = r.data?.video_script ?? r.data?.response ?? "";
      // Deterministic breath pauses: the engine's format_response strips
      // ALL bracketed text from generated scripts (llm.py:979), so any tag
      // the LLM wrote is already gone by now — insert them here instead.
      script = insertParagraphPauses(script);
      // Engine LLM endpoints return no usage — record an estimated cost so
      // script spend is never invisible in the ledger.
      await recordEstimatedLlm("default", composedPrompt.length, script.length);
      return { script, terms: [] as string[], titles: [] as string[], via: "engine" as const };
    };

    const generateCandidateScript = async (
      composedPrompt: string,
    ): Promise<{
      script: string;
      terms: string[];
      titles: string[];
      via: "fused" | "engine";
      /** Fused-only: beats far outside the 40–80-word contract (log signal). */
      offBudget?: number;
      fallbackReason?: string;
    }> => {
      if (fusionActive) {
        let fusedError: string | null = null;
        try {
          const out = await chat(
            [
              { role: "system", content: `${systemPrompt}${FUSED_OUTPUT_CONTRACT}` },
              { role: "user", content: composedPrompt },
            ],
            { maxTokens: FUSION_LLM_MAX_TOKENS },
          );
          const parsed = parseFusedReply(out, requestedParagraphs);
          if (parsed.ok) {
            const script = insertParagraphPauses(joinBeats(parsed.beats));
            if (script.trim()) {
              return {
                script,
                terms: parsed.terms,
                titles: parsed.titles,
                via: "fused",
                offBudget: beatsOutsideWordBudget(parsed.beats),
              };
            }
          }
          fusedError = parsed.ok ? "empty_script" : parsed.reason;
        } catch (err) {
          fusedError = err instanceof Error ? err.message : "fused_call_failed";
        }
        const engine = await engineScript(composedPrompt);
        return { ...engine, fallbackReason: fusedError ?? "unknown" };
      }
      return engineScript(composedPrompt);
    };

    const voiceRate = Number(body.voice_rate) || undefined;
    const bestOfN = body.best_of_n === true;
    // Forced fix round (the review panel's "Fix flagged issues" button):
    // re-run ONE revise round even when the shipped draft passes every auto
    // trigger, seeded with the previous run's fact warnings plus the
    // deterministic findings below. The client sends the factWarnings it is
    // displaying — the route cannot recompute them before regenerating.
    const forceRevise = body.force_revise === true;
    const clientFactWarnings: string[] =
      forceRevise && Array.isArray(body.fact_warnings)
        ? body.fact_warnings
            .slice(0, 12)
            .map((w: unknown) => String(w ?? "").trim())
            .filter(Boolean)
        : [];
    const candidateDefs: { id: string; hint: string }[] = bestOfN
      ? VARIANT_HINTS.slice(0, BEST_OF_N_CANDIDATES).map((v) => ({ id: v.id, hint: v.hint }))
      : [{ id: variant?.id ?? "", hint: variant?.hint ?? "" }];

    const candidateResults = await Promise.allSettled(
      candidateDefs.map(async (cand): Promise<ScriptCandidate> => {
        const composed = composeFor(cand.hint);
        const generated = await generateCandidateScript(composed.prompt);
        const scorecard = scoreScriptCandidate({
          script: generated.script,
          subject,
          mode,
          grounded,
          groundingBlock,
          requestedParagraphs,
          voiceRate,
        });
        return {
          variantId: cand.id || null,
          script: generated.script,
          terms: generated.terms,
          titles: generated.titles,
          via: generated.via,
          offBudget: generated.offBudget,
          fallbackReason: generated.fallbackReason,
          scorecard,
          composed,
        };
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
    // Deception findings (broken title promises) feed the revise loop exactly
    // like fabricated ones — the audit that caught "title promises 5, script
    // delivers 4" on a live run was display-only because only "fabricated"
    // was wired in, and the broken-promise script shipped at the accept
    // threshold. Policy buckets that must close the loop live here, named:
    const REVISE_AUDIT_CATEGORIES = ["fabricated", "deception"] as const;
    const auditFailureNotes = (preAudit?.findings ?? [])
      .filter((f) => (REVISE_AUDIT_CATEGORIES as readonly string[]).includes(f.category))
      .map((f) => f.note);
    // The audit that ships with the script: the winner's pre-revision audit,
    // replaced by the revision's own audit when a revision ships.
    let finalAudit = preAudit;
    // A failed PROMISE dimension triggers the revise round even at the accept
    // threshold: the tolerance "at most one 20-point dim failing" was meant
    // for style nits — shipping a script whose title promises something the
    // viewer never gets is the deceptive-practices risk the scorecard exists
    // to name. The live case: score exactly 80 with the promise dim failed.
    const promiseFailed = (s: ScriptScorecard) =>
      s.dims.find((d) => d.id === "promise")?.pass === false;
    const promiseDimFailed = promiseFailed(best.scorecard);

    // The shipped draft's own tier-1 findings: their messages already name
    // the fix ("is an AI-writing tell — say …"), so they ride the revise
    // list verbatim — the diagnosis the fix button promises to apply.
    const preSafety = scanScriptSafety(best.script);
    const preSafetyNotes = [...preSafety.policy, ...preSafety.style].map((f) => f.message);
    const reviseSeedList = [
      ...best.scorecard.failures,
      ...auditFailureNotes,
      ...clientFactWarnings,
      ...preSafetyNotes,
    ];

    // Generation loop: N parallel candidates scored by the deterministic
    // scorecard, best ships; below the accept threshold, ONE revise round
    // conditioned on the named failures (score-then-revise beats
    // score-then-reroll: the revision is diagnosed, not re-rolled; more
    // rounds drift into LLM-judging-itself). Default stays a single
    // candidate — cost-neutral until the client opts in.
    let revised = false;
    let reviseError: string | null = null;
    let reviseRan = false;
    if (
      (forceRevise ||
        best.scorecard.score < SCRIPT_SCORE_ACCEPT ||
        auditFailureNotes.length > 0 ||
        promiseDimFailed) &&
      reviseSeedList.length > 0
    ) {
      reviseRan = true;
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
          ...clientFactWarnings.map((w) => `- Unsupported factual claim: ${w}`),
          ...preSafetyNotes.map((note) => `- ${note}`),
        ].join("\n"),
        grounding: groundingBlock,
        context: contextHint ? `Why-now framing: ${contextHint}` : "",
        variant: "",
      }).prompt;
      // Best-effort — but never silent: a failed revise round is logged with
      // its reason so the "stuck at warn" case is diagnosable from the trail.
      try {
        const rev = await generateCandidateScript(revisePrompt);
        const revScore = scoreScriptCandidate({
          script: rev.script,
          subject,
          mode,
          grounded,
          groundingBlock,
          requestedParagraphs,
          voiceRate,
        });
        const revAudit = await auditFor(rev.script);
        // Ship-rule: a strictly better score always wins; an equal score wins
        // when the revision removed revise-triggering audit findings (the
        // audit-triggered revise's whole point — same structure, honest
        // framing) OR fixed the promise dim the winner shipped with (the
        // equal-score case where the revise round was triggered by
        // promiseDimFailed — otherwise the fix would never be adopted).
        const fabCount = (a: ScriptAudit | null) =>
          (a?.findings ?? []).filter(
            (f) => (REVISE_AUDIT_CATEGORIES as readonly string[]).includes(f.category),
          ).length;
        // Equal-score adoption beyond audit/promise: the fact lint and the
        // title-hook lint are deterministic and free to re-run on the
        // revision — an equal-score revision that removes the unsupported
        // claim (or a failing-title candidate) is exactly the improvement
        // the fix button promises, so it ships. Engine-fallback drafts have
        // no titles and ungrounded runs no fact lint — both compare 0/0.
        const factCount = (s: string) =>
          grounded && groundingBlock ? factLint(s, groundingBlock).length : 0;
        const titleFailCount = (titles: string[], forScript: string) =>
          titles.filter((t) => lintTitleHook(t, forScript).length > 0).length;
        if (
          revScore.score > best.scorecard.score ||
          (revScore.score === best.scorecard.score &&
            (fabCount(revAudit) < fabCount(preAudit) ||
              (promiseDimFailed && !promiseFailed(revScore)) ||
              factCount(rev.script) < factCount(best.script) ||
              titleFailCount(rev.titles, rev.script) <
                titleFailCount(best.titles, best.script)))
        ) {
          best = {
            variantId: best.variantId,
            script: rev.script,
            terms: rev.terms.length > 0 ? rev.terms : best.terms,
            titles: rev.titles.length > 0 ? rev.titles : best.titles,
            via: rev.via,
            offBudget: rev.offBudget ?? best.offBudget,
            fallbackReason: rev.fallbackReason,
            scorecard: revScore,
            composed: { prompt: revisePrompt, droppedBlocks: [], hardClamped: false },
          };
          finalAudit = revAudit;
          revised = true;
        }
      } catch (err) {
        reviseError = err instanceof Error ? err.message : "revise failed";
        // Revise is best-effort: the scored winner ships regardless.
      }
    }

    const script = best.script;
    const videoScriptPrompt = best.composed.prompt;
    const droppedBlocks = best.composed.droppedBlocks;
    const hardClamped = best.composed.hardClamped;
    // Title candidates at script time: each linted against the FINAL script —
    // the title↔hook promise check moves from post-render to generation time.
    // Post-render the social route still produces platform-specific metadata.
    const lintTitle = (t: string) => ({ text: t, warnings: lintTitleHook(t, script) });
    let titles = best.titles.map(lintTitle);
    // Passing titles float to the top — the first suggestion should be one
    // the user can copy without tripping the promise lint.
    titles = [...titles].sort(
      (a, b) => a.warnings.length - b.warnings.length, // stable: keeps fused order otherwise
    );
    // All candidates failed the lint → one cheap regeneration call, fed the
    // failing notes so the retry fixes the named problems instead of rerolling
    // blind (same diagnose-not-reroll principle as the script revise round).
    // Best-effort: a failed regen keeps the linted originals — visible, never
    // silent (the warnings still ride every title entry).
    let titlesRegenerated = false;
    // Forced fix: ANY failing title is worth one regen call — the button
    // promises to clear the flags. The auto path still waits for total
    // failure (every candidate failed): regenerating one noisy candidate
    // unprompted would churn titles the user may already have copied.
    const titleRegenTrigger = forceRevise
      ? titles.some((t) => t.warnings.length > 0)
      : titles.every((t) => t.warnings.length > 0);
    if (
      fusionActive &&
      titles.length > 0 &&
      titleRegenTrigger
    ) {
      try {
        const regenOut = await chat(
          [
            {
              role: "system",
              content:
                "You write platform titles for short videos. Reply ONLY as JSON: {\"titles\":[\"...\"]}.",
            },
            {
              role: "user",
              content: [
                `Script:\n${script.slice(0, 2000)}`,
                "These title candidates FAILED the consistency lint:",
                ...titles.flatMap((t) => t.warnings.map((w) => `- “${t.text}”: ${w}`)),
                `Write ${TITLE_CANDIDATE_COUNT} replacement titles that pass: every number a title states must be delivered beat-for-beat by the script, and the first seconds of the script must overlap the title's words. Same language as the script.`,
              ].join("\n\n"),
            },
          ],
          { maxTokens: TITLE_REGEN_LLM_MAX_TOKENS },
        );
        const obj = parseJsonObject<{ titles?: unknown }>(regenOut);
        const regenTitles = Array.isArray(obj.titles)
          ? obj.titles.map((t) => String(t ?? "").trim()).filter(Boolean).slice(0, TITLE_CANDIDATE_COUNT)
          : [];
        if (regenTitles.length > 0) {
          titles = regenTitles.map(lintTitle).sort(
            (a, b) => a.warnings.length - b.warnings.length,
          );
          titlesRegenerated = true;
        }
      } catch (err) {
        // Regen is best-effort — the linted originals ship; the reason is
        // logged so a dead regen path is diagnosable, never silent.
        await logActivity({
          kind: "script",
          input: subject.slice(0, 120),
          ok: false,
          ms: 0,
          error: `title regen failed: ${err instanceof Error ? err.message : "unknown"}`,
        });
      }
    }
    const beatsOutsideWordBudgetCount = best.via === "fused" ? (best.offBudget ?? 0) : 0;
    // Fix-button verdict, computed after every fix lane has settled: a forced
    // revise that failed to run reports the error; one that ran but didn't
    // improve says so; an all-clear draft with nothing to fix says that too.
    // Never silent — the UI renders this verbatim under the button.
    const fixError = forceRevise
      ? reviseRan
        ? (reviseError ??
          (revised ? null : "revision kept — no improvement over the current draft"))
        : titlesRegenerated
          ? null
          : "nothing flagged that the fix round can address"
      : null;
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
        // Which path fed the grounding block (client-provided variant runs
        // vs the route's own Serper research).
        ...(clientBlock ? { grounding_source: "client" } : {}),
        context_hint: Boolean(contextHint),
        context_hint_chars: contextHint.length,
        mode,
        prompt_chars: videoScriptPrompt.length,
        // Fused-generation trail: whether the fused call was active, which
        // path produced the winner, and the named fallback reason when the
        // fused reply was unusable.
        fused: fusionActive,
        via: best.via,
        ...(fusionFallbackReason ? { fusion_skipped: fusionFallbackReason } : {}),
        ...(fusionActive && best.via === "engine" && best.fallbackReason
          ? { fusion_fallback: best.fallbackReason }
          : {}),
        ...(best.terms.length > 0 ? { fused_terms: best.terms.length } : {}),
        ...(best.titles.length > 0 ? { fused_titles: best.titles.length } : {}),
        ...(beatsOutsideWordBudgetCount > 0 ? { fused_beats_off_budget: beatsOutsideWordBudgetCount } : {}),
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
        ...(reviseError ? { revise_error: reviseError.slice(0, 120) } : {}),
        // Safety trail: deterministic scan + audit outcome, for the activity
        // log and (via the client) the pre-render panel.
        style_hits: safety.style.map((f) => f.rule).join(","),
        policy_hits: safety.policy.map((f) => f.rule).join(","),
        persona_hits: personaFindings.map((f) => f.rule).join(","),
        fact_warnings: factWarnings.length,
        ...(claimDense ? { claim_dense: true } : {}),
        ...(rankingShapeBlock ? { ranking_shape_block: true } : {}),
        ...(extraQueries.length > 0 ? { keyword_query: videoKeyword.slice(0, 80) } : {}),
        ...(auditFailureNotes.length > 0
          ? { audit_revise_findings: auditFailureNotes.length }
          : {}),
        ...(revised && auditFailureNotes.length > 0 ? { audit_revise: true } : {}),
        ...(promiseDimFailed ? { promise_dim_failed: true, revised_for_promise: revised } : {}),
        ...(titlesRegenerated ? { titles_regenerated: true } : {}),
        ...(forceRevise ? { forced_revise: true } : {}),
        ...(clientFactWarnings.length > 0 ? { fix_fact_warnings: clientFactWarnings.length } : {}),
        ...(fixError ? { fix_error: fixError.slice(0, 120) } : {}),
        audit_verdict: audit?.verdict ?? "skipped",
        ...(groundAuto ? { ground_auto: true, risk_domains: risk.domains.join(",") } : {}),
      },
    });
    return NextResponse.json({
      script,
      // Beat-aligned terms straight from the fused call (empty on the engine
      // fallback path — the client's terms route covers that case as before).
      terms: best.terms,
      // Title candidates linted against the final script. Each entry's
      // `warnings` is the title↔hook consistency lint, now at script time.
      // Sorted passing-first; regenerated (with the failing notes as input)
      // when every fused candidate failed.
      titles,
      titles_regenerated: titlesRegenerated,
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
      // Fix-button trail: null = clean fix, a string = what did (not) happen.
      fix_error: fixError,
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
