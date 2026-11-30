import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { lintTitleHook } from "@/lib/scriptSafety";
import { readWebUiSettings, socialPlatformFrom } from "@/lib/config";
import { SOCIAL_PLATFORMS } from "@/lib/constants";
import { logActivity } from "@/lib/activity";
import { readPricing, record } from "@/lib/costServer";
import { ESTIMATED_CHARS_PER_TOKEN } from "@/lib/constants";

export const dynamic = "force-dynamic";

/**
 * Social/publishing metadata (title, caption, hashtags) via the engine, plus
 * the hook↔title consistency lint (W7): YouTube counts a title the video
 * never delivers as "deceptive practices", so every generated title is
 * checked against the script's hook region. Warnings are advisory and
 * returned alongside the engine payload.
 *
 * Platform resolution: explicit request field wins; else the WebUiSettings
 * default (`social_platform`); else SOCIAL_PLATFORM_DEFAULT. Previously the
 * engine's hardcoded "tiktok" default applied invisibly.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    subject = String(body?.video_subject ?? "");
    if (!body?.video_subject) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const script = String(body.video_script ?? "");
    const settings = await readWebUiSettings();
    const requested = String(body.platform ?? "");
    const platform = (SOCIAL_PLATFORMS as readonly string[]).includes(requested)
      ? requested
      : socialPlatformFrom(settings);
    const r = await mpt.socialMetadata({
      video_subject: subject.slice(0, 500),
      video_script: script.slice(0, 8000),
      platform,
      language: String(body.language ?? "auto"),
    });
    const data = r.data ?? {};
    const title = String(data.title ?? "");
    const warnings = title && script ? lintTitleHook(title, script) : [];
    // Engine LLM endpoints return no token usage — record an estimated cost
    // so social-metadata spend stays visible in the ledger.
    try {
      const pricing = await readPricing();
      const p = pricing.llm_per_1m_tokens.default;
      const input_tokens = Math.ceil((subject.length + script.length) / ESTIMATED_CHARS_PER_TOKEN);
      const output_tokens = Math.ceil(JSON.stringify(data).length / ESTIMATED_CHARS_PER_TOKEN);
      await record({
        ts: Date.now(),
        kind: "llm",
        measured: false,
        estimated: true,
        model: "default",
        input_tokens,
        output_tokens,
        cost: Math.round(((input_tokens / 1e6) * p.input + (output_tokens / 1e6) * p.output) * 1e6) / 1e6,
      });
    } catch {
      /* cost tracking must never break the flow */
    }
    // This route previously logged nothing — title generation was invisible
    // in the activity trail. Success, lint outcome and platform now all land
    // in the log.
    await logActivity({
      kind: "social",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: {
        platform,
        title_chars: title.length,
        caption_chars: String(data.caption ?? "").length,
        hashtags: Array.isArray(data.hashtags) ? data.hashtags.length : 0,
        lint_warnings: warnings.length,
        requested_platform: requested || "unset",
      },
    });
    return NextResponse.json({ ...r, warnings, platform });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "social", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
