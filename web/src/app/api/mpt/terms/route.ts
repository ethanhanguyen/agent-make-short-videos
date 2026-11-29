import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body?.video_script) {
      return NextResponse.json({ error: "video_script is required" }, { status: 400 });
    }
    const r = await mpt.generateTerms({
      video_subject: String(body.video_subject ?? "").slice(0, 500),
      video_script: String(body.video_script).slice(0, 8000),
      amount: Math.min(Math.max(Number(body.amount) || 5, 1), 50),
    });
    return NextResponse.json({ terms: r.data?.video_terms ?? r.data?.response ?? [] });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
