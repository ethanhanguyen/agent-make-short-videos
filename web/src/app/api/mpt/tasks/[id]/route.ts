import { NextRequest, NextResponse } from "next/server";
import { mpt, TaskState, type TaskStatus } from "@/lib/mpt";
import { sourceKeyStatus } from "@/lib/config";

export const dynamic = "force-dynamic";

/**
 * The engine reports "failed to download video materials from <source>" for
 * BOTH "API key missing" and "0 usable clips found" — indistinguishable from
 * the error string alone. The proxy enriches failed materials tasks with the
 * source's key status so the UI can tell the two apart (no lying hints).
 */
async function enrichMaterialFailure(r: { data?: TaskStatus }): Promise<void> {
  const data = r.data;
  if (data?.state !== TaskState.FAILED || data?.failed_stage !== "materials") return;
  const match = /failed to download video materials from (pexels|pixabay|coverr)/i.exec(
    data.error ?? "",
  );
  if (!match) return;
  const source = match[1].toLowerCase();
  const status = await sourceKeyStatus(source);
  data.material = {
    source,
    sourceKeyed: status.keyPresent,
    alternative: status.alternative,
  };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const r = await mpt.getTask(id);
    await enrichMaterialFailure(r as { data?: TaskStatus });
    return NextResponse.json(r);
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    // Engine lost the task (restart with in-memory state) → 410 tells the UI
    // to stop polling and show a "record lost" state instead of a spinner.
    if (/404|not found/i.test(message)) {
      return NextResponse.json({ error: "task not found" }, { status: 410 });
    }
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    await mpt.deleteTask(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
