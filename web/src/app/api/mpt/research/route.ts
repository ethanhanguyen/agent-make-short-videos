import { NextRequest, NextResponse } from "next/server";
import { discover } from "@/lib/serper";

export const dynamic = "force-dynamic";

/** Trending topic discovery for a niche (Serper + LLM). Optional feature. */
export async function POST(req: NextRequest) {
  try {
    const { niche } = (await req.json()) as { niche?: string };
    if (!niche?.trim()) {
      return NextResponse.json({ error: "niche is required" }, { status: 400 });
    }
    const ideas = await discover(niche.trim());
    return NextResponse.json({ ideas, asOf: new Date().toISOString() });
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code === "serper_not_configured") {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 400 });
    }
    return NextResponse.json(
      { error: e.message ?? "discovery failed" },
      { status: 502 },
    );
  }
}
