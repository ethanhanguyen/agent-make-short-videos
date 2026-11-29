import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { lintTitleHook } from "@/lib/scriptSafety";

export const dynamic = "force-dynamic";

/**
 * Social/publishing metadata (title, caption, hashtags) via the engine, plus
 * the hook↔title consistency lint (W7): YouTube counts a title the video
 * never delivers as "deceptive practices", so every generated title is
 * checked against the script's hook region. Warnings are advisory and
 * returned alongside the engine payload.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body?.video_subject) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const script = String(body.video_script ?? "");
    const r = await mpt.socialMetadata({
      video_subject: String(body.video_subject).slice(0, 500),
      video_script: script.slice(0, 8000),
      platform: String(body.platform ?? "tiktok"),
      language: String(body.language ?? "auto"),
    });
    const data = r.data ?? {};
    const title = String(data.title ?? "");
    const warnings = title && script ? lintTitleHook(title, script) : [];
    return NextResponse.json({ ...r, warnings });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
