import { NextRequest, NextResponse } from "next/server";
import { mpt, type GenerateTaskRequest } from "@/lib/mpt";
import { readPricing, record } from "@/lib/costServer";
import { estimateTaskCost, formatCost } from "@/lib/cost";
import { estimateNarrationSeconds, resolveVoiceProvider } from "@/lib/narration";
import {
  readEngineConfig,
  resolveDefaultSource,
  resolveLlmEndpoint,
  sourceKeyField,
  sourceKeyStatusFrom,
} from "@/lib/config";
import { probeIdeas, probeSource, probeWithBroadening, deriveClipDuration, type ClipDurationDerivation, type ProbeAspect, type ProbeSource } from "@/lib/footage";
import {
  SOURCE_LABELS,
  ENGINE_RESTART_NOTE,
  FOOTAGE_PROBE_TERMS_CAP,
  STOCK_SOURCES,
  STOCK_SOURCE_PREFERENCE,
  DEFAULT_VIDEO_SOURCE,
  VIDEO_MIN_SOURCE_DURATION_S,
} from "@/lib/constants";
import { recordTask, readTaskIndex } from "@/lib/tasksIndex";
import { lintFabricatedPersona, scanScriptSafety } from "@/lib/scriptSafety";
import { checkPersonaAdherence, parsePersona } from "@/lib/persona";
import { checkChannelSimilarity, checkTermRepeat } from "@/lib/channelSimilarity";
import { readWebUiSettings, safetySettingsFrom } from "@/lib/config";
import { composePromptBlocks } from "@/lib/scriptPrompts";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Server-side allowlist mirroring engine/app/models/schema.py (v1.3.11).
 * The engine schema allows extra fields, so anything we don't recognize is
 * rejected here rather than silently forwarded.
 */
const ALLOWED_KEYS = new Set([
  "video_subject",
  "video_script",
  "video_terms",
  "video_aspect",
  "video_concat_mode",
  "video_transition_mode",
  "video_clip_duration",
  "video_clip_speed",
  "video_count",
  "video_source",
  "video_language",
  "voice_name",
  "voice_volume",
  "voice_rate",
  "voice_autoplay",
  "bgm_type",
  "bgm_volume",
  "subtitle_enabled",
  "subtitle_position",
  "font_name",
  "font_size",
  "text_fore_color",
  "stroke_color",
  "stroke_width",
  "n_threads",
  "paragraph_number",
  "video_script_prompt",
  // App-only enrichment (never forwarded to the engine as-is): the applied
  // discovery idea's why-now framing, composed INTO video_script_prompt below.
  // The engine reads video_script_prompt only when video_script is empty
  // (app/services/task.py:373-379) — exactly the path where this context
  // would otherwise be lost.
  "context_hint",
  "match_materials_to_script",
  // App-only marker (never forwarded to the engine): the submit came from the
  // "Edit & re-render" loop, so the cost ledger and activity log can attribute it.
  "reedit",
  // App-only marker (never forwarded): the task whose script is being
  // re-rendered — the similarity preflight must exclude it, or an edited
  // re-render would always self-match at 100%.
  "source_task_id",
  // App-only marker (never forwarded): the client left clip duration on
  // "auto" — the server derives it from the script length + the live footage
  // probe (pacing ceiling, supply floor) instead of a fixed number.
  "clip_duration_auto",
]);

function toBool(v: unknown): boolean {
  return v === true || v === "true" || v === 1;
}

/** Submit a video generation task. Body: GenerateTaskRequest (validated). */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = (await req.json()) as Record<string, unknown>;
    subject = String(body?.video_subject ?? "");
    if (!body?.video_subject || typeof body.video_subject !== "string") {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const unknown = Object.keys(body).filter((k) => !ALLOWED_KEYS.has(k));
    if (unknown.length > 0) {
      return NextResponse.json(
        { error: `unsupported fields: ${unknown.join(", ")}` },
        { status: 400 },
      );
    }

    // Server-side guardrails on the fields that can get expensive.
    const video_count = Math.min(Math.max(Number(body.video_count) || 1, 1), 5);
    const voiceRate = Number(body.voice_rate) || undefined;
    const video_clip_duration = Math.min(
      Math.max(Number(body.video_clip_duration) || 5, 1),
      15,
    );
    const match = toBool(body.match_materials_to_script);
    const reedit = toBool(body.reedit);
    const params: GenerateTaskRequest = {
      video_subject: body.video_subject as string,
      ...(body.video_script ? { video_script: String(body.video_script) } : {}),
      ...(body.video_terms ? { video_terms: body.video_terms as string | string[] } : {}),
      ...(body.video_aspect ? { video_aspect: body.video_aspect as GenerateTaskRequest["video_aspect"] } : {}),
      ...(body.video_concat_mode ? { video_concat_mode: body.video_concat_mode as GenerateTaskRequest["video_concat_mode"] } : {}),
      ...(body.video_transition_mode ? { video_transition_mode: body.video_transition_mode as GenerateTaskRequest["video_transition_mode"] } : {}),
      video_clip_duration,
      ...(body.video_clip_speed ? { video_clip_speed: Number(body.video_clip_speed) } : {}),
      video_count,
      ...(body.video_language ? { video_language: String(body.video_language) } : {}),
      ...(body.voice_name ? { voice_name: String(body.voice_name) } : {}),
      ...(body.voice_volume !== undefined ? { voice_volume: Number(body.voice_volume) } : {}),
      ...(body.voice_rate !== undefined ? { voice_rate: Number(body.voice_rate) } : {}),
      ...(body.voice_autoplay !== undefined ? { voice_autoplay: toBool(body.voice_autoplay) } : {}),
      ...(body.bgm_type ? { bgm_type: String(body.bgm_type) } : {}),
      ...(body.bgm_volume !== undefined ? { bgm_volume: Number(body.bgm_volume) } : {}),
      ...(body.subtitle_enabled !== undefined ? { subtitle_enabled: toBool(body.subtitle_enabled) } : {}),
      ...(body.subtitle_position ? { subtitle_position: String(body.subtitle_position) } : {}),
      ...(body.font_name ? { font_name: String(body.font_name) } : {}),
      ...(body.font_size !== undefined ? { font_size: Number(body.font_size) } : {}),
      ...(body.text_fore_color ? { text_fore_color: String(body.text_fore_color) } : {}),
      ...(body.stroke_color ? { stroke_color: String(body.stroke_color) } : {}),
      ...(body.stroke_width !== undefined ? { stroke_width: Number(body.stroke_width) } : {}),
      ...(body.n_threads !== undefined ? { n_threads: Number(body.n_threads) } : {}),
      ...(body.paragraph_number !== undefined ? { paragraph_number: Number(body.paragraph_number) } : {}),
      ...(body.video_script_prompt || body.context_hint
        ? {
            // Compose the user prompt + why-now framing with the shared
            // composer (same caps/drop rules as the script route) so the
            // engine-written-script path gets the discovery context instead
            // of silently losing it.
            video_script_prompt: composePromptBlocks({
              user: String(body.video_script_prompt ?? ""),
              context: body.context_hint
                ? `Why-now framing: ${String(body.context_hint).trim()}`
                : "",
            }).prompt,
          }
        : {}),
      match_materials_to_script: match,
    };

    // Safety hard gate (W8): the submitted script is re-scanned server-side
    // — the client's copy can be stale after edits. Policy hits (medical
    // cures, dangerous instructions) BLOCK the render with the fix named;
    // style hits ride along as a recorded count.
    let safetyStyle = 0;
    if (typeof params.video_script === "string" && params.video_script.trim()) {
      const scan = scanScriptSafety(params.video_script);
      // The submit path has no grounding context of its own, so the
      // fabricated-persona lint applies unconditionally here (style-level:
      // recorded in the count and surfaced by the pre-render panel; the
      // script route's grounded variant skips it when the pack backs the
      // numbers).
      const personaClaims = lintFabricatedPersona(params.video_script);
      safetyStyle = scan.style.length + personaClaims.length;
      if (scan.policy.length > 0) {
        const message = `Script failed the monetization-safety check: ${scan.policy
          .map((f) => f.message)
          .join(" ")}`;
        await logActivity({
          kind: "generate",
          input: subject.slice(0, 120),
          ok: false,
          ms: Date.now() - started,
          error: `safety gate: ${scan.policy.map((f) => f.rule).join(",")}`,
          meta: { policy: scan.policy.map((f) => f.rule).join(","), preflight: "safety" },
        });
        return NextResponse.json({ error: message, policy: scan.policy }, { status: 400 });
      }
    }

    // Material-source preflight: the task-level video_source OVERRIDES the
    // engine's config default (engine/app/services/task.py reads the task
    // param), so a keyless selection would only die at the materials stage,
    // after script+voiceover work. Fail here instead, in seconds, with a
    // named fix. "Auto" (no source in the request) resolves to the first
    // keyed stock source in preference order (STOCK_SOURCE_PREFERENCE) —
    // paid sources (ofox) are never auto-selected; their cost accidents are
    // handled by the settings gate. The resolution is always logged and the
    // resolved concrete source is what the engine, cost estimate and task
    // record all see.
    const requestedSource = String(body.video_source ?? "");
    const cfg = await readEngineConfig();
    const resolvedDefault = resolveDefaultSource(cfg);
    const effectiveSource =
      requestedSource || resolvedDefault || DEFAULT_VIDEO_SOURCE;
    params.video_source = effectiveSource;
    if (!requestedSource) {
      await logActivity({
        kind: "generate",
        input: subject.slice(0, 120),
        ok: true,
        ms: Date.now() - started,
        meta: {
          preflight: "source_resolve",
          requested: "",
          resolved: effectiveSource,
          reason: resolvedDefault ? "auto_keyed" : "auto_none_keyed",
        },
      });
    }
    const status = sourceKeyStatusFrom(cfg, effectiveSource);
    if (status.gated && !status.keyPresent) {
      const label = SOURCE_LABELS[effectiveSource] ?? effectiveSource;
      const message =
        !requestedSource && !resolvedDefault
          ? "No stock-footage API key is configured. Add a free Pixabay or Coverr key in Settings."
          : `${label} API key is not configured. Add it in Settings${
              status.alternative
                ? ` — or switch the material source to ${SOURCE_LABELS[status.alternative] ?? status.alternative}, which is configured`
                : ""
            }. (${ENGINE_RESTART_NOTE}.)`;
      await logActivity({
        kind: "generate",
        input: subject.slice(0, 120),
        ok: false,
        ms: Date.now() - started,
        error: `preflight: ${message}`,
        meta: { source: effectiveSource, preflight: "material_source" },
      });
      return NextResponse.json({ error: message }, { status: 400 });
    }
    // Terms preflight: the engine searches the task's own video_terms —
    // probing them (not the subject, whose phrasing can differ) catches the
    // keyed-but-empty failure (live case: coverr, 0 vertical clips for
    // every nail-polish term) BEFORE script+voiceover work. Blocking only
    // when every term probed successfully and all were empty — probe
    // failures never block, they log. Stock-only (STOCK_SOURCES): AI-generation
    // sources create footage on demand, so "empty" is impossible there and
    // probing them would be a programming error (probeSource throws).
    //
    // Two upgrades ride the same single probe pass (free API calls):
    // - Adaptive clip duration (clip_duration_auto): the cut length is
    //   derived from narration length (pacing) + the probe's measured supply
    //   (sources shorter than a cut are discarded by the engine's search, so
    //   a big cut shrinks the catalog) — see lib/footage.ts deriveClipDuration.
    // - Demand shaping + elastic supply: empty terms are rewritten through
    //   the deterministic broadening ladder; if a term stays empty everywhere,
    //   the source auto-fails-over to the next keyed stock source instead of
    //   *advising* a manual switch.
    let clipDurationDerivation: ClipDurationDerivation | null = null;
    let sourceSwitched: { from: string; to: string; reason: string } | null = null;
    const termsBroadened: { from: string; to: string; clips: number; rejected: string[] }[] = [];
    const clipAuto = body.clip_duration_auto === true;
    if (
      status.gated &&
      status.keyPresent &&
      (STOCK_SOURCES as readonly string[]).includes(effectiveSource) &&
      body.video_terms
    ) {
      const aspect = (["9:16", "16:9", "1:1"].includes(String(body.video_aspect))
        ? String(body.video_aspect)
        : "9:16") as ProbeAspect;
      const apiKey = (cfg[sourceKeyField(effectiveSource) as keyof typeof cfg] as string | undefined)
        ?.split(",")[0]
        ?.trim() ?? "";
      const rawTerms = (Array.isArray(body.video_terms)
        ? body.video_terms.map(String)
        : String(body.video_terms).split(",")
      ).map((t) => t.trim()).filter(Boolean);
      // Every submitted term is probed — the old 3-term cap left terms 4..N
      // silently unprobed, so a keyed-but-empty term could still reach the
      // materials stage. Cap = the UI's own terms ceiling (free API calls).
      let probeTerms = rawTerms.slice(0, FOOTAGE_PROBE_TERMS_CAP);
      // Probe floor = the engine's own search floor (after the relaxed
      // prefilter: min(clip duration, config floor)). In auto mode the final
      // clip duration is derived AFTER this probe and is always ≥ the pacing
      // floor (> the engine floor), so the floor value is stable here.
      const probeFloor = clipAuto
        ? VIDEO_MIN_SOURCE_DURATION_S
        : Math.min(video_clip_duration, VIDEO_MIN_SOURCE_DURATION_S);
      if (apiKey && probeTerms.length > 0) {
        let { probes, failures } = await probeIdeas(
          probeTerms,
          effectiveSource as ProbeSource,
          apiKey,
          aspect,
          probeFloor,
        );
        const probeTerm = (t: string) =>
          probeSource(t, effectiveSource as ProbeSource, apiKey, aspect, undefined, probeFloor);
        // Broaden empty terms (demand shaping) and adopt the replacements.
        for (const term of [...probeTerms]) {
          const p = probes.get(term);
          if (!p || p.state !== "empty") continue;
          const outcome = await probeWithBroadening(term, probeTerm);
          if (!outcome || outcome.to === term) continue;
          termsBroadened.push({
            from: term,
            to: outcome.to,
            clips: outcome.result.clips,
            rejected: outcome.rejected.map((r) => r.term),
          });
          probeTerms = probeTerms.map((t) => (t === term ? outcome.to : t));
          probes = new Map(probes);
          probes.set(outcome.to, outcome.result);
        }
        if (termsBroadened.length > 0) {
          // The engine searches the task's own terms — the broadened set is
          // what must be submitted, and the UI is told (response field).
          params.video_terms = probeTerms;
        }
        // Adaptive clip duration: pacing ideal from the narration length,
        // then walk down until the probed supply covers it. Needs a script
        // (the master timeline) and at least one probed term.
        const narrationSeconds = typeof params.video_script === "string" && params.video_script.trim()
          ? estimateNarrationSeconds(params.video_script, { voiceRate })
          : 0;
        const usableDurations = probeTerms.flatMap(
          (t) => probes.get(t)?.usableDurations ?? [],
        );
        if (clipAuto && narrationSeconds > 0 && usableDurations.length > 0) {
          clipDurationDerivation = deriveClipDuration(narrationSeconds, usableDurations);
          params.video_clip_duration = clipDurationDerivation.value;
        }
        const probed = probeTerms.filter((t) => probes.has(t));
        const empty = probed.filter((t) => (probes.get(t)?.clips ?? 0) === 0);
        const usable = probed.filter((t) => (probes.get(t)?.clips ?? 0) > 0);
        if (probed.length === probeTerms.length && usable.length === 0) {
          // Every term empty on the resolved source — auto-failover: probe
          // the other keyed stock sources (broadened terms, same floor). The
          // first source with any supply wins; the switch is returned to the
          // UI and logged. Only a total outage (no keyed source with clips)
          // blocks the submit.
          for (const alt of STOCK_SOURCE_PREFERENCE) {
            if (alt === effectiveSource) continue;
            const altStatus = sourceKeyStatusFrom(cfg, alt);
            if (!altStatus.keyPresent) continue;
            const altKey = (cfg[sourceKeyField(alt) as keyof typeof cfg] as string | undefined)
              ?.split(",")[0]
              ?.trim() ?? "";
            if (!altKey) continue;
            const altRun = await probeIdeas(probeTerms, alt as ProbeSource, altKey, aspect, probeFloor);
            const altUsable = probeTerms.filter(
              (t) => (altRun.probes.get(t)?.clips ?? 0) > 0,
            ).length;
            if (altUsable > 0) {
              params.video_source = alt;
              sourceSwitched = {
                from: effectiveSource,
                to: alt,
                reason: `0 vertical clips on ${SOURCE_LABELS[effectiveSource] ?? effectiveSource} for the footage terms; ${SOURCE_LABELS[alt] ?? alt} has ${altUsable}/${probeTerms.length} usable`,
              };
              break;
            }
          }
          if (!sourceSwitched) {
            const label = SOURCE_LABELS[effectiveSource] ?? effectiveSource;
            const alt = status.alternative
              ? ` Switch the material source to ${SOURCE_LABELS[status.alternative] ?? status.alternative}, which is configured`
              : " Switch the material source or broaden the footage terms.";
            const message = `0 vertical clips found on ${label} for your footage terms (${probeTerms.join(", ")}).${alt}`;
            await logActivity({
              kind: "probe",
              input: subject.slice(0, 120),
              ok: false,
              ms: Date.now() - started,
              error: `terms preflight: all ${probed.length} terms empty on ${effectiveSource} (failover probed: ${STOCK_SOURCE_PREFERENCE.filter((s) => s !== effectiveSource).join(",")})`,
              meta: { source: effectiveSource, terms: probeTerms.join(" | ").slice(0, 200), preflight: "terms" },
            });
            return NextResponse.json({ error: message }, { status: 400 });
          }
        }
        if (failures.length > 0 || empty.length > 0 || termsBroadened.length > 0 || sourceSwitched) {
          await logActivity({
            kind: "probe",
            input: subject.slice(0, 120),
            ok: usable.length > 0 || Boolean(sourceSwitched),
            ms: Date.now() - started,
            ...(failures.length > 0
              ? { error: `terms probe failed for ${failures.length}/${probeTerms.length} terms` }
              : {}),
            meta: {
              source: params.video_source,
              preflight: "terms",
              usable: usable.length,
              empty: empty.length,
              failed: failures.length,
              probe_floor_s: probeFloor,
              ...(clipDurationDerivation
                ? {
                    clip_duration: clipDurationDerivation.value,
                    narration_s: clipDurationDerivation.narrationSeconds,
                    supply_s: clipDurationDerivation.supplySeconds,
                    supply_short: clipDurationDerivation.supplyShort,
                  }
                : {}),
              ...(termsBroadened.length > 0
                ? {
                    broadened: termsBroadened
                      .map((b) => `${b.from} -> ${b.to} (${b.clips})`)
                      .join(" | ")
                      .slice(0, 200),
                  }
                : {}),
              ...(sourceSwitched ? { failed_over_to: sourceSwitched.to } : {}),
            },
          });
        }
      } else if (clipAuto) {
        // No probe possible (no key/terms) — derivation stays null and the
        // submitted value is the client's own (clamped). Recorded so the
        // "why didn't clip duration adapt" question has an answer.
        clipDurationDerivation = null;
      }
    }

    // Channel-corpus preflight (inauthentic-content guard): YouTube judges
    // the CHANNEL, not one video — so before any engine work we compare the
    // submitted script against the channel's recent scripts (task index) for
    // recycled phrasing and repeated hook openings, and verify the persona
    // actually surfaced. Severity is a Settings knob (warn default, block
    // opt-in). Every result is returned to the client — visible, never
    // silent — and logged.
    const sourceTaskId = String(body.source_task_id ?? "");
    interface VisualRepeatInfo {
      pct: number;
      threshold: number;
      repeats: string[];
      sources: { task_id: string; subject: string }[];
      warned: boolean;
    }
    let visualRepeat: VisualRepeatInfo | null = null;
    let preflight: {
      similarity: {
        mode: "warn" | "block";
        findings: { task_id: string; subject: string; overlapPct: number }[];
        hookRepeat: { task_id: string; subject: string } | null;
        maxOverlap: number;
        disabled?: boolean;
      };
      visualRepeat?: VisualRepeatInfo;
      persona: { rule: string; message: string }[];
      checklist: string[];
    } | null = null;
    if (typeof params.video_script === "string" && params.video_script.trim()) {
      const settings = await readWebUiSettings();
      const safetyCfg = safetySettingsFrom(settings.safety);
      const personaFindings = checkPersonaAdherence(params.video_script, parsePersona(settings.persona));
      const simCfg = safetyCfg.similarity;
      let sim: {
        mode: "warn" | "block";
        findings: { task_id: string; subject: string; overlapPct: number }[];
        hookRepeat: { task_id: string; subject: string } | null;
        maxOverlap: number;
        disabled?: boolean;
      } = {
        mode: simCfg.mode,
        findings: [],
        hookRepeat: null,
        maxOverlap: 0,
      };
      if (!simCfg.enabled) sim.disabled = true;
      if (simCfg.enabled) {
        const entries = Object.values(await readTaskIndex())
          .filter((e) => e.task_id !== sourceTaskId)
          .sort((a, b) => b.ts - a.ts);
        const window = entries
          .filter((e) => e.script?.trim())
          .slice(0, simCfg.windowSize)
          .map((e) => ({ task_id: e.task_id, subject: e.subject, script: e.script ?? "" }));
        const r = checkChannelSimilarity(params.video_script, window, {
          maxOverlapPct: simCfg.maxOverlapPct,
        });
        sim = {
          mode: simCfg.mode,
          findings: r.findings,
          hookRepeat: r.hookRepeat
            ? { task_id: r.hookRepeat.task_id, subject: r.hookRepeat.subject }
            : null,
          maxOverlap: r.maxOverlap,
        };
        // Visual repetition: footage terms reuse across the same window —
        // the same-b-roll-look tell the script shingles cannot see.
        // Warn-only, in the preflight payload + the log; never blocks.
        const submittedTerms = (Array.isArray(params.video_terms)
          ? (params.video_terms as string[])
          : String(params.video_terms ?? "").split(",")
        ).map((t) => t.trim()).filter(Boolean);
        if (submittedTerms.length > 0) {
          const termWindow = entries
            .filter((e) => (e.terms?.length ?? 0) > 0)
            .slice(0, simCfg.windowSize)
            .map((e) => ({ task_id: e.task_id, subject: e.subject, terms: e.terms ?? [] }));
          const tr = checkTermRepeat(submittedTerms, termWindow);
          visualRepeat = {
            pct: tr.pct,
            threshold: safetyCfg.visualRepeatPct,
            repeats: tr.repeats,
            sources: tr.sources,
            warned: tr.pct > safetyCfg.visualRepeatPct,
          };
        }
        if (simCfg.mode === "block" && (r.findings.length > 0 || r.hookRepeat)) {
          const target = r.findings[0];
          const message = target
            ? `Render blocked by the channel-similarity check: ${target.overlapPct}% of this script's phrasing repeats task ${target.task_id.slice(0, 8)} (“${target.subject}”). Rewrite the angle, or raise the threshold / switch to warn-only in Settings.`
            : `Render blocked by the channel-similarity check: this hook opens the same way as task ${r.hookRepeat!.task_id.slice(0, 8)} (“${r.hookRepeat!.subject}”). Change the opening, or adjust the check in Settings.`;
          await logActivity({
            kind: "generate",
            input: subject.slice(0, 120),
            ok: false,
            ms: Date.now() - started,
            error: `similarity gate: max ${r.maxOverlap}%${r.hookRepeat ? " + hook repeat" : ""}`,
            meta: { preflight: "similarity", max_overlap: r.maxOverlap },
          });
          return NextResponse.json({ error: message, preflight: { similarity: sim } }, { status: 400 });
        }
      }
      preflight = {
        similarity: sim,
        ...(visualRepeat ? { visualRepeat } : {}),
        persona: personaFindings,
        checklist: [
          "Voice is AI narration — tick “Altered or synthetic content” when uploading.",
          `Footage source: ${effectiveSource} (licensed stock).`,
          "Music: AI-generated BGM is safe to monetize; a local track needs its license verified.",
          "Title and thumbnail must match what the video delivers.",
        ],
      };
      await logActivity({
        kind: "generate",
        input: subject.slice(0, 120),
        ok: true,
        ms: Date.now() - started,
        meta: {
          preflight: "safety",
          max_overlap: sim.maxOverlap,
          similarity_findings: sim.findings.length,
          hook_repeat: Boolean(sim.hookRepeat),
          persona_findings: personaFindings.length,
          similarity_mode: simCfg.enabled ? simCfg.mode : "off",
          // Visual-repetition trail (null = no terms submitted / window off).
          ...(visualRepeat
            ? {
                visual_repeat_pct: visualRepeat.pct,
                visual_repeat_warned: visualRepeat.warned,
                visual_repeats: visualRepeat.repeats.join(" | ").slice(0, 200),
              }
            : {}),
        },
      });
    }

    // Pre-flight cost estimate + accrual record — the EFFECTIVE clip duration
    // (derived when auto) is what the engine will run with.
    const effectiveClipDuration = Number(params.video_clip_duration);
    const pricing = await readPricing();
    const llm = await resolveLlmEndpoint();
    const script = typeof params.video_script === "string" ? params.video_script : "";
    const est = estimateTaskCost(
      {
        video_source: params.video_source,
        video_clip_duration: effectiveClipDuration,
        paragraph_number: params.paragraph_number,
        video_count,
        narration_seconds: script ? estimateNarrationSeconds(script) : undefined,
        script_chars: script.length,
        voice_provider: resolveVoiceProvider(params.voice_name),
      },
      pricing,
      llm?.model ?? "default",
    );
    await record({
      ts: Date.now(),
      kind: "task",
      measured: false,
      task_id: "pending",
      subject: subject.slice(0, 120),
      source: String(params.video_source),
      clips: 0,
      cost: Math.round(est.total * 1e6) / 1e6,
    }).catch((err) => {
      console.error("[ledger] task accrual record failed:", err);
    });

    const result = await mpt.submitTask(params);
    const taskId = (result as { data?: { task_id?: string } })?.data?.task_id;
    if (taskId) {
      await recordTask({
        task_id: taskId,
        subject: subject.slice(0, 200),
        aspect: params.video_aspect ?? "",
        source: params.video_source,
        // Snapshot for the "Edit & re-render" loop (engine state is
        // in-memory and never returns terms). Engine accepts terms as a
        // comma-separated string too (schema.py) — normalize to an array so
        // the co-pilot can always hydrate editable chips.
        ...(typeof params.video_script === "string" ? { script: params.video_script } : {}),
        ...(params.video_terms !== undefined
          ? {
              terms: (Array.isArray(params.video_terms)
                ? params.video_terms
                : String(params.video_terms).split(",")
              )
                .map((t) => t.trim())
                .filter(Boolean),
            }
          : {}),
        ...(params.voice_name ? { voice: params.voice_name } : {}),
        ...(params.video_language ? { language: params.video_language } : {}),
        ...(params.bgm_type ? { bgm: params.bgm_type } : {}),
        ...(safetyStyle > 0 ? { safety_style: safetyStyle } : {}),
        ...(preflight && preflight.similarity.maxOverlap > 0
          ? { similarity_max: preflight.similarity.maxOverlap }
          : {}),
      });
    } else {
      console.error("[tasks-index] engine returned no task_id for subject:", subject.slice(0, 120));
    }
    await logActivity({
      kind: "generate",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: {
        task_id: taskId ?? "",
        videos: video_count,
        est_cost: est.total,
        match_materials: match,
        reedit,
        // Whether the discovery why-now framing rode along (engine-written
        // script path depends on it — task.py:373 uses video_script_prompt
        // only when video_script is empty).
        context_hint: Boolean(body.context_hint),
        clip_duration: effectiveClipDuration,
        ...(clipDurationDerivation
          ? {
              clip_duration_auto: true,
              clip_narration_s: clipDurationDerivation.narrationSeconds,
              clip_supply_s: clipDurationDerivation.supplySeconds,
              clip_supply_short: clipDurationDerivation.supplyShort,
            }
          : {}),
        ...(sourceSwitched ? { source_switched: `${sourceSwitched.from}->${sourceSwitched.to}` } : {}),
        ...(termsBroadened.length > 0 ? { terms_broadened: termsBroadened.length } : {}),
        ...(safetyStyle > 0 ? { safety_style: safetyStyle } : {}),
      },
    });
    return NextResponse.json({
      ...result,
      est_cost: est.total,
      est_notes: est.notes,
      est_display: formatCost(est.total),
      // Channel-corpus preflight results (similarity + persona adherence +
      // upload checklist) — always present when a script was submitted, so
      // the UI can surface every check the run passed or tripped.
      safety_preflight: preflight,
      // Adaptive-settings outcomes — the UI renders each so an automatic
      // decision is never silent.
      clip_duration: effectiveClipDuration,
      ...(clipDurationDerivation
        ? {
            clip_duration_derivation: {
              narration_seconds: clipDurationDerivation.narrationSeconds,
              supply_seconds: clipDurationDerivation.supplySeconds,
              supply_short: clipDurationDerivation.supplyShort,
            },
          }
        : {}),
      ...(sourceSwitched ? { source_switched: sourceSwitched } : {}),
      ...(termsBroadened.length > 0 ? { terms_broadened: termsBroadened } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "generate", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    const status = /queue is full/i.test(message) ? 429 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
