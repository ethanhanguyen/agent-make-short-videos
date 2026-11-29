import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body?.video_subject) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const r = await mpt.socialMetadata({
      video_subject: String(body.video_subject).slice(0, 500),
      video_script: String(body.video_script ?? "").slice(0, 8000),
      platform: String(body.platform ?? "tiktok"),
      language: String(body.language ?? "auto"),
    });
    return NextResponse.json(r);
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
