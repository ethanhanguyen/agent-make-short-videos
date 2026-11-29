import { NextRequest, NextResponse } from "next/server";
import { discover } from "@/lib/serper";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/** Trending topic discovery for a niche (Serper + LLM). Optional feature. */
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
    const ideas = await discover(niche);
    await logActivity({ kind: "discover", input: niche, ok: true, ms: Date.now() - started, meta: { ideas: ideas.length } });
    return NextResponse.json({ ideas, asOf: new Date().toISOString() });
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
