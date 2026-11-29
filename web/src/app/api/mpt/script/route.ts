import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/** Default delivery direction appended when the user provides no script prompt.
 *  Writing for the ear (contractions, spoken rhythm, breath pauses) is the
 *  single biggest lever for natural-sounding voiceover. */
const HUMAN_DELIVERY_PROMPT =
  "Write for the ear, not the eye: use contractions, short spoken sentences and a conversational rhythm; address the viewer directly; never use lists or headings; end sentences with punctuation so the voice breathes naturally. Insert a [pause: 0.6s] tag between paragraphs and before a key reveal.";

export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    subject = String(body?.video_subject ?? "");
    if (!body?.video_subject) {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const userPrompt = String(body.video_script_prompt ?? "").trim();
    const r = await mpt.generateScript({
      video_subject: subject.slice(0, 500),
      video_language: body.video_language ?? "",
      paragraph_number: Math.min(Math.max(Number(body.paragraph_number) || 1, 1), 10),
      video_script_prompt: userPrompt
        ? `${userPrompt} ${HUMAN_DELIVERY_PROMPT}`
        : HUMAN_DELIVERY_PROMPT,
    });
    const script = r.data?.video_script ?? r.data?.response ?? "";
    await logActivity({
      kind: "script",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: { chars: String(script).length },
    });
    return NextResponse.json({ script });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "script", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
