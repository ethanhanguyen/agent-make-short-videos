import { NextRequest, NextResponse } from "next/server";
import { researchContext } from "@/lib/serper";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Grounding research as a standalone step: variant runs fetch the grounding
 * block ONCE and pass it to every script call (`grounding_block`), instead of
 * each script call re-running its own Serper research. Same
 * `researchContext` + same block/sources shape the script route produces, so
 * the downstream contract (factLint, provenance) is identical.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    subject = String(body?.video_subject ?? "");
    if (!subject.trim()) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const keyword = String(body?.video_keyword ?? "").trim();
    const ctx = await researchContext(subject, keyword ? [keyword] : []);
    if (!ctx) {
      // Every lane failed → the caller decides (grounded=false script or an
      // explicit error). Logged, never silent.
      await logActivity({
        kind: "research",
        input: subject.slice(0, 120),
        ok: false,
        ms: Date.now() - started,
        error: "grounding research returned no results",
      });
      return NextResponse.json({ grounded: false, block: "", sources: [] });
    }
    await logActivity({
      kind: "research",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: { sources: ctx.sources.length, block_chars: ctx.block.length, keyword: Boolean(keyword) },
    });
    return NextResponse.json({
      grounded: true,
      block: ctx.block,
      sources: ctx.sources,
      asOf: ctx.asOf,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "research failed";
    await logActivity({ kind: "research", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
