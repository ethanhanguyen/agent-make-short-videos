import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const r = await mpt.getTask(id);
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
