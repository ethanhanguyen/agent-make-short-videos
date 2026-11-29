import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    subject = String(body?.video_subject ?? "");
    if (!body?.video_script) {
      return NextResponse.json({ error: "video_script is required" }, { status: 400 });
    }
    const r = await mpt.generateTerms({
      video_subject: subject.slice(0, 500),
      video_script: String(body.video_script).slice(0, 8000),
      amount: Math.min(Math.max(Number(body.amount) || 5, 1), 50),
    });
    const terms = r.data?.video_terms ?? r.data?.response ?? [];
    await logActivity({
      kind: "terms",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: { terms: Array.isArray(terms) ? terms.length : 0 },
    });
    return NextResponse.json({ terms });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "terms", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
