import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body?.video_subject) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const r = await mpt.generateScript({
      video_subject: String(body.video_subject).slice(0, 500),
      video_language: body.video_language ?? "",
      paragraph_number: Math.min(Math.max(Number(body.paragraph_number) || 1, 1), 10),
      video_script_prompt: String(body.video_script_prompt ?? "").slice(0, 2000),
    });
    return NextResponse.json({ script: r.data?.video_script ?? r.data?.response ?? "" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
