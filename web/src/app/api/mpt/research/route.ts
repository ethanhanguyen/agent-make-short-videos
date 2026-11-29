import { NextRequest, NextResponse } from "next/server";
import { discover } from "@/lib/serper";
import { scoreIdeas, type ScoredIdea } from "@/lib/discovery";
import { probeIdeas } from "@/lib/footage";
import { readTaskIndex } from "@/lib/tasksIndex";
import { readEngineConfig } from "@/lib/config";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Trending topic discovery, ranked-bets edition:
 * Serper signals → LLM ideas (keyword + cited evidence) → measured scores →
 * Pexels footage probe → covered flags from the task index. Every degradation
 * is reported (degraded[]), every step is logged; nothing fails silently.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let niche = "";
  try {
    const body = (await req.json()) as { niche?: string };
    niche = body.niche ?? "";
    if (!niche?.trim()) {
      return NextResponse.json({ error: "niche is required" }, { status: 400 });
    }
    niche = niche.trim();

    const run = await discover(niche);
    const coveredSubjects = Object.values(await readTaskIndex()).map((t) => t.subject);
    const scored: ScoredIdea[] = scoreIdeas(run.ideas, run.signals, coveredSubjects);

    // Footage feasibility for every idea (free API). No key → all ideas stay
    // "unknown" and the UI says so; per-idea probe failures degrade loudly.
    const pexelsKey = (await readEngineConfig()).pexels_api_keys.split(",")[0]?.trim() ?? "";
    if (pexelsKey) {
      const { probes, failures } = await probeIdeas(
        scored.map((s) => s.idea.keyword),
        pexelsKey,
      );
      for (const s of scored) {
        const p = probes.get(s.idea.keyword);
        if (p) {
          s.footage = p.state;
          s.footageClips = p.clips;
        }
      }
      if (failures.length > 0) {
        run.degraded.push("footage");
        await logActivity({
          kind: "probe",
          input: niche.slice(0, 120),
          ok: false,
          ms: Date.now() - started,
          error: `footage probe failed for ${failures.length}/${scored.length} ideas`,
          meta: { failed_terms: failures.join(" | ").slice(0, 200) },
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
        probes: scored.filter((s) => s.footage !== "unknown").length,
        covered: scored.filter((s) => s.covered).length,
        signals_news: run.signals.news.length,
        signals_queries: run.signals.autocomplete.length + run.signals.related.length,
      },
    });
    return NextResponse.json({
      ideas: scored,
      degraded: run.degraded,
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
