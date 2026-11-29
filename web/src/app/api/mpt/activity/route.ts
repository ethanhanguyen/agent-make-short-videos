import { NextRequest, NextResponse } from "next/server";
import { logActivity, readActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/** Recent helper-flow activity (discover/enhance/script/terms/generate/flow). */
export async function GET() {
  const entries = await readActivity(50);
  return NextResponse.json({ entries });
}

/** Client-side create-flow events. The create page is a client component and
 *  cannot write the log itself, so staleness acceptances, overwrite confirms
 *  and step confirmations post here — the same "no silent state change"
 *  contract the server routes follow. */
const FLOW_ACTIONS = new Set([
  "step_confirm",
  "accept_stale",
  "regen_over_edit",
]);

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = String(body?.action ?? "");
    if (!FLOW_ACTIONS.has(action)) {
      return NextResponse.json(
        { error: `unsupported flow action: ${action || "(empty)"}` },
        { status: 400 },
      );
    }
    const input = String(body?.input ?? "").slice(0, 120);
    await logActivity({
      kind: "flow",
      input,
      ok: true,
      ms: 0,
      meta: {
        action,
        // Free-form detail (step name, staleness issue list) kept small.
        detail: String(body?.detail ?? "").slice(0, 300),
      },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "bad request";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
