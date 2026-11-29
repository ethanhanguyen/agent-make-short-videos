import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { TERMS_AMOUNT_DEFAULT, TERMS_AMOUNT_MATCH_SCRIPT } from "@/lib/constants";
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
    // Engine parity: app/services/task.py:402 uses 8 terms in match mode.
    const match = body.match_materials_to_script === true;
    const fallbackAmount = match ? TERMS_AMOUNT_MATCH_SCRIPT : TERMS_AMOUNT_DEFAULT;
    const r = await mpt.generateTerms({
      video_subject: subject.slice(0, 500),
      video_script: String(body.video_script).slice(0, 8000),
      amount: Math.min(Math.max(Number(body.amount) || fallbackAmount, 1), 50),
      match_materials_to_script: match,
    });
    const terms = r.data?.video_terms ?? r.data?.response ?? [];
    await logActivity({
      kind: "terms",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: { terms: Array.isArray(terms) ? terms.length : 0, match_materials: match },
    });
    return NextResponse.json({ terms });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "terms", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
