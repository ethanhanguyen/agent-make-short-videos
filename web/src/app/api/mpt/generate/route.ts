import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { readPricing, record } from "@/lib/costServer";
import { estimateTaskCost, formatCost } from "@/lib/cost";
import { resolveLlmEndpoint } from "@/lib/config";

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
    const params = { ...body, video_count, video_clip_duration };

    // Pre-flight cost estimate + accrual record
    const pricing = await readPricing();
    const llm = await resolveLlmEndpoint();
    const est = estimateTaskCost(
      {
        video_source: params.video_source,
        video_clip_duration,
        paragraph_number: params.paragraph_number,
        video_count,
        script_chars: (params.video_script ?? "").length,
        script_words: params.video_script
          ? String(params.video_script).trim().split(/\s+/).filter(Boolean).length
          : 0,
        voice_provider: "edge",
      },
      pricing,
      llm?.model ?? "default",
    );
    await record({
      ts: Date.now(),
      kind: "task",
      measured: false,
      task_id: "pending",
      subject: String(params.video_subject).slice(0, 120),
      source: String(params.video_source ?? "pexels"),
      clips: 0,
      cost: Math.round(est.total * 1e6) / 1e6,
    }).catch(() => undefined);

    const result = await mpt.submitTask(params);
    return NextResponse.json({
      ...result,
      est_cost: est.total,
      est_notes: est.notes,
      est_display: formatCost(est.total),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    const status = /queue is full/i.test(message) ? 429 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
