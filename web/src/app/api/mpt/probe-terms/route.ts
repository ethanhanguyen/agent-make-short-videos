import { NextRequest, NextResponse } from "next/server";
import {
  probeIdeas,
  probeSource,
  probeWithBroadening,
  type ProbeAspect,
  type ProbeSource,
} from "@/lib/footage";
import { readEngineConfig, sourceKeyField, sourceKeyStatusFrom } from "@/lib/config";
import {
  DEFAULT_CLIP_DURATION_S,
  FOOTAGE_PROBE_TERMS_CAP,
  FOOTAGE_PROBE_TIMEOUT_MS,
  SOURCE_LABELS,
} from "@/lib/constants";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Footage feasibility probe as a standalone step: check every beat term
 * against the resolved stock source RIGHT AFTER generation — before any
 * voiceover/render spend — instead of only at submit time. Same probe
 * implementation (footage.ts) and the same source resolution rules as the
 * submit preflight, so "probe says ok" keeps predicting "materials stage
 * finds clips".
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    const terms = (Array.isArray(body?.terms) ? body.terms : [])
      .map((t: unknown) => String(t).trim())
      .filter(Boolean)
      .slice(0, FOOTAGE_PROBE_TERMS_CAP);
    if (terms.length === 0) {
      return NextResponse.json({ error: "terms array is required" }, { status: 400 });
    }
    subject = String(body?.video_subject ?? "");
    const cfg = await readEngineConfig();
    const requested = String(body?.source ?? "");
    const status = requested
      ? sourceKeyStatusFrom(cfg, requested)
      : null;
    const resolved =
      requested && status?.keyPresent
        ? requested
        : (["pexels", "pixabay", "coverr"] as const).find((s) =>
            sourceKeyStatusFrom(cfg, s).keyPresent,
          ) ?? "";
    if (!resolved) {
      await logActivity({
        kind: "probe",
        input: subject.slice(0, 120),
        ok: false,
        ms: Date.now() - started,
        error: "probe-terms skipped: no keyed stock source configured",
        meta: { terms: terms.length, preflight: "copilot_probe" },
      });
      return NextResponse.json(
        { error: "No stock-footage API key is configured. Add a free Pixabay or Coverr key in Settings." },
        { status: 400 },
      );
    }
    const aspect = (["9:16", "16:9", "1:1"].includes(String(body?.aspect))
      ? String(body.aspect)
      : "9:16") as ProbeAspect;
    // The clip duration the render will actually use — the engine's stock
    // search discards sources shorter than it, so the probe must filter the
    // same way (probe/engine parity). Unset → the app default.
    const clipDuration = Math.min(
      Math.max(Number(body?.clip_duration) || DEFAULT_CLIP_DURATION_S, 1),
      15,
    );
    const apiKey = (cfg[sourceKeyField(resolved) as keyof typeof cfg] as string | undefined)
      ?.split(",")[0]
      ?.trim() ?? "";
    const probeTerm = (t: string) =>
      probeSource(t, resolved as ProbeSource, apiKey, aspect, FOOTAGE_PROBE_TIMEOUT_MS, clipDuration);
    const { probes, failures } = await probeIdeas(
      terms,
      resolved as ProbeSource,
      apiKey,
      aspect,
      clipDuration,
    );
    // Demand shaping: an empty term is rewritten through the deterministic
    // broadening ladder and the replacement shipped instead (original kept
    // when the ladder finds nothing). Every outcome — shipped replacement and
    // rejected candidates — is returned to the UI and logged, never silent.
    const broadened: { from: string; to: string; clips: number; rejected: string[] }[] = [];
    const finalTerms: string[] = [];
    for (const term of terms) {
      const p = probes.get(term);
      finalTerms.push(term);
      if (!p || p.state !== "empty") continue;
      const outcome = await probeWithBroadening(term, probeTerm);
      if (!outcome || outcome.to === term) continue;
      broadened.push({
        from: term,
        to: outcome.to,
        clips: outcome.result.clips,
        rejected: outcome.rejected.map((r) => r.term),
      });
      finalTerms[finalTerms.indexOf(term)] = outcome.to;
    }
    // Re-probe the FINAL term set (broadened replacements included) so the
    // verdict line and the per-term chips describe exactly what will render.
    const finalProbeRun =
      broadened.length > 0
        ? await probeIdeas(finalTerms, resolved as ProbeSource, apiKey, aspect, clipDuration)
        : { probes, failures: [] };
    const finalProbes = finalProbeRun.probes;
    const results = finalTerms.map((term: string) => {
      const p = finalProbes.get(term);
      return p
        ? {
            term,
            state: p.state,
            clips: p.clips,
            ...(Array.isArray(p.usableDurations) ? { usable_durations: p.usableDurations } : {}),
          }
        : { term, state: "error" as const, clips: 0, error: "probe failed" };
    });
    const empty = results.filter((r: { state: string }) => r.state === "empty");
    const errored = results.filter((r: { state: string }) => r.state === "error");
    const ok = results.filter((r: { state: string }) => r.state === "ok").length;
    await logActivity({
      kind: "probe",
      input: subject.slice(0, 120),
      ok: ok > 0 || empty.length === terms.length,
      ms: Date.now() - started,
      ...(failures.length > 0
        ? { error: `probe failed for ${failures.length}/${terms.length} terms` }
        : {}),
      meta: {
        source: resolved,
        preflight: "copilot_probe",
        terms: terms.length,
        usable: ok,
        empty: empty.length,
        failed: failures.length,
        probe_clip_duration: clipDuration,
        ...(broadened.length > 0
          ? {
              broadened: broadened
                .map((b) => `${b.from} -> ${b.to} (${b.clips})`)
                .join(" | ")
                .slice(0, 200),
            }
          : {}),
        terms_list: finalTerms.join(" | ").slice(0, 200),
      },
    });
    return NextResponse.json({
      source: resolved,
      source_label: SOURCE_LABELS[resolved] ?? resolved,
      aspect,
      clip_duration: clipDuration,
      results,
      empty_terms: empty.map((r: { term: string }) => r.term),
      // Error-state terms probe-failed (network/provider) — they are not
      // evidence of emptiness, so they get their own clause instead of being
      // silently folded into "empty" (the old verdict line's arithmetic
      // didn't add up: 1/3 usable with three ✕ chips).
      error_terms: errored.map((r: { term: string }) => r.term),
      ...(broadened.length > 0 ? { broadened } : {}),
      // The possibly-rewritten term list — the UI adopts it so the submit
      // sends exactly the terms this verdict describes.
      terms: finalTerms,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "probe failed";
    await logActivity({ kind: "probe", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
