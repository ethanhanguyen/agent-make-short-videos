import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

/** Submit a video generation task. Body: GenerateTaskRequest (validated subset). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body?.video_subject || typeof body.video_subject !== "string") {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    // Server-side guardrails on the fields that can get expensive.
    const video_count = Math.min(Math.max(Number(body.video_count) || 1, 1), 5);
    const video_clip_duration = Math.min(
      Math.max(Number(body.video_clip_duration) || 5, 1),
      15,
    );
    const result = await mpt.submitTask({ ...body, video_count, video_clip_duration });
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    const status = /queue is full/i.test(message) ? 429 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
