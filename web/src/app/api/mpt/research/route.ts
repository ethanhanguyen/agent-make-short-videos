import { NextRequest, NextResponse } from "next/server";
import { discover } from "@/lib/serper";
import { scoreIdeas, type ScoredIdea } from "@/lib/discovery";
import { probeIdeas, type ProbeAspect, type ProbeSource } from "@/lib/footage";
import { readEngineConfig, sourceKeyStatus } from "@/lib/config";
import { readTaskIndex } from "@/lib/tasksIndex";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Trending topic discovery, ranked-bets edition:
 * Serper signals → LLM ideas (keyword + cited evidence) → measured scores →
 * footage probe on the *selected* material source → covered flags from the
 * task index. Every degradation is reported (degraded[]), every step is
 * logged; nothing fails silently.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let niche = "";
  try {
    const body = (await req.json()) as { niche?: string; source?: string; aspect?: string };
    niche = body.niche ?? "";
    if (!niche?.trim()) {
      return NextResponse.json({ error: "niche is required" }, { status: 400 });
    }
    niche = niche.trim();

    const run = await discover(niche);
    const coveredSubjects = Object.values(await readTaskIndex()).map((t) => t.subject);
    const scored: ScoredIdea[] = scoreIdeas(run.ideas, run.signals, coveredSubjects);

    // Footage feasibility: only stock sources can be probed — every keyword
    // generates on AI sources (no "0 clips" failure mode), so ideas are
    // marked "gen" and the pre-submit cost estimate is the real gate. The
    // caller's selection wins; else the engine config default.
    const cfg = await readEngineConfig();
    let source = (
      ["pexels", "pixabay", "coverr", "ofox"].includes(String(body.source))
        ? String(body.source)
        : cfg.video_source
    ) as ProbeSource;
    const aspect = (["9:16", "16:9", "1:1"].includes(String(body.aspect))
      ? String(body.aspect)
      : "9:16") as ProbeAspect;
    let status = await sourceKeyStatus(source);
    // Unkeyed selection + a keyed STOCK alternative → probe the alternative
    // instead of degrading every idea. Mirrors the readEngineConfig fallback;
    // ofox is excluded — switching to a paid source is never automatic.
    if (!status.keyPresent && status.alternative && status.alternative !== "ofox") {
      const switched = status.alternative as ProbeSource;
      const altStatus = await sourceKeyStatus(switched);
      if (altStatus.keyPresent) {
        source = switched;
        status = altStatus;
      }
    }
    if (source === "ofox") {
      if (!status.keyPresent) {
        for (const s of scored) s.footage = "nokey";
        run.degraded.push("source_key");
        await logActivity({
          kind: "probe",
          input: niche.slice(0, 120),
          ok: false,
          ms: Date.now() - started,
          error: `footage probe skipped: material source "${source}" has no API key configured`,
          meta: { source, ideas: scored.length },
        });
      } else {
        for (const s of scored) s.footage = "gen";
      }
    } else if (!status.keyPresent) {
      for (const s of scored) s.footage = "nokey";
      run.degraded.push("source_key");
      await logActivity({
        kind: "probe",
        input: niche.slice(0, 120),
        ok: false,
        ms: Date.now() - started,
        error: `footage probe skipped: material source "${source}" has no API key configured`,
        meta: { source, ideas: scored.length },
      });
    } else {
      const apiKey = (cfg[`${source}_api_keys` as keyof typeof cfg] as string)
        .split(",")[0]
        ?.trim() ?? "";
      const { probes, failures } = await probeIdeas(
        scored.map((s) => s.idea.keyword),
        source,
        apiKey,
        aspect,
      );
      for (const s of scored) {
        const p = probes.get(s.idea.keyword);
        if (p) {
          s.footage = p.state;
          s.footageClips = p.clips;
        }
      }
      // Cross-source fallback: live evidence showed a keyed source can still
      // have ZERO clips for a niche (coverr: "long lasting nail polish" →
      // 0 vertical hits). When the selected source is empty and another stock
      // source is configured, probe it so the UI can suggest the switch
      // before any render spend.
      const emptyIdeas = scored.filter((s) => s.footage === "empty");
      if (status.alternative) {
        const altSource = status.alternative as ProbeSource;
        const altKey = (cfg[`${altSource}_api_keys` as keyof typeof cfg] as string)
          .split(",")[0]
          ?.trim() ?? "";
        if (altKey && emptyIdeas.length > 0) {
          const alt = await probeIdeas(
            emptyIdeas.map((s) => s.idea.keyword),
            altSource,
            altKey,
            aspect,
          );
          for (const s of emptyIdeas) {
            const p = alt.probes.get(s.idea.keyword);
            if (p && p.state === "ok") {
              s.footageAlt = { source: altSource, clips: p.clips };
            }
          }
          if (alt.failures.length > 0) {
            run.degraded.push("footage_alt");
          }
        }
      }
      if (failures.length > 0) {
        run.degraded.push("footage");
        await logActivity({
          kind: "probe",
          input: niche.slice(0, 120),
          ok: false,
          ms: Date.now() - started,
          error: `footage probe failed for ${failures.length}/${scored.length} ideas on ${source}`,
          meta: { source, failed_terms: failures.join(" | ").slice(0, 200) },
        });
      }
    }

    await logActivity({
      kind: "discover",
      input: niche,
      ok: true,
      ms: Date.now() - started,
      meta: {
        ideas: scored.length,
        degraded: run.degraded.join(",") || "none",
        source,
        probes: scored.filter((s) => s.footage === "ok" || s.footage === "empty").length,
        covered: scored.filter((s) => s.covered).length,
        signals_news: run.signals.news.length,
        signals_queries: run.signals.autocomplete.length + run.signals.related.length,
      },
    });
    return NextResponse.json({
      ideas: scored,
      degraded: run.degraded,
      source,
      asOf: new Date().toISOString(),
    });
  } catch (err) {
    const e = err as Error & { code?: string };
    const message = e.message ?? "discovery failed";
    await logActivity({ kind: "discover", input: niche, ok: false, ms: Date.now() - started, error: message });
    if (e.code === "serper_not_configured") {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 400 });
    }
    return NextResponse.json(
      { error: message },
      { status: 502 },
    );
  }
}
