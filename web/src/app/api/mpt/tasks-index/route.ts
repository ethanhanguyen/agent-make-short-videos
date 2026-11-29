import { NextResponse } from "next/server";
import { compactTaskIndex, readTaskIndex } from "@/lib/tasksIndex";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/** Subject index for engine tasks — persisted at submit time so history
 *  survives page reloads and engine restarts (engine task state is in-memory). */
export async function GET() {
  try {
    await compactTaskIndex(); // keep the file bounded, cheap no-op under cap
    const index = await readTaskIndex();
    return NextResponse.json({
      tasks: Object.fromEntries(
        Object.entries(index).map(([id, e]) => [
          id,
          {
            subject: e.subject,
            aspect: e.aspect ?? "",
            ...(e.script ? { script: e.script } : {}),
            ...(e.terms?.length ? { terms: e.terms } : {}),
            ...(e.voice ? { voice: e.voice } : {}),
            ...(e.language ? { language: e.language } : {}),
          },
        ]),
      ),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "index read failed";
    await logActivity({ kind: "engine", input: "tasks-index", ok: false, ms: 0, error: message });
    return NextResponse.json({ tasks: {}, error: message }, { status: 500 });
  }
}
