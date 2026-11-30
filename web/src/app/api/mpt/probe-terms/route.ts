import { NextRequest, NextResponse } from "next/server";
import { probeIdeas, type ProbeAspect, type ProbeSource } from "@/lib/footage";
import { readEngineConfig, sourceKeyField, sourceKeyStatusFrom } from "@/lib/config";
import { FOOTAGE_PROBE_TERMS_CAP, SOURCE_LABELS } from "@/lib/constants";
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
    const apiKey = (cfg[sourceKeyField(resolved) as keyof typeof cfg] as string | undefined)
      ?.split(",")[0]
      ?.trim() ?? "";
    const { probes, failures } = await probeIdeas(
      terms,
      resolved as ProbeSource,
      apiKey,
      aspect,
    );
    const results = terms.map((term: string) => {
      const p = probes.get(term);
      return p
        ? { term, state: p.state, clips: p.clips }
        : { term, state: "error" as const, clips: 0, error: "probe failed" };
    });
    const empty = results.filter((r: { state: string }) => r.state === "empty");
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
        terms_list: terms.join(" | ").slice(0, 200),
      },
    });
    return NextResponse.json({
      source: resolved,
      source_label: SOURCE_LABELS[resolved] ?? resolved,
      aspect,
      results,
      empty_terms: empty.map((r: { term: string }) => r.term),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "probe failed";
    await logActivity({ kind: "probe", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
