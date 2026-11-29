import { NextRequest, NextResponse } from "next/server";
import { chat, parseJsonArray } from "@/lib/llm";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Topic enhancer: expand a raw topic/keyword into optimized video subjects +
 * stock-footage-friendly terms, using the LLM already configured in the engine.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let topic = "";
  let language = "";
  try {
    const body = (await req.json()) as { topic?: string; language?: string };
    topic = body.topic ?? "";
    language = body.language ?? "";
    if (!topic?.trim()) {
      return NextResponse.json({ error: "topic is required" }, { status: 400 });
    }
    topic = topic.trim();
    const out = await chat(
      [
        {
          role: "system",
          content:
            'You optimize short-video topics for an automated video pipeline. Reply ONLY as JSON: {"subjects": ["..."], "terms": ["..."], "hook": "..."}. "subjects": 5 improved variants of the topic — specific, curiosity-driven, under 80 chars, natural for narration. "terms": 5-8 VISUAL stock-footage search phrases (concrete scenes, objects, actions — e.g. "city skyline timelapse", NOT abstract nouns). "hook": one punchy opening line. All in the same language as the topic unless told otherwise.',
        },
        {
          role: "user",
          content: `Topic/keyword: "${topic.trim()}"${language ? `\nTarget video language: ${language}` : ""}`,
        },
      ],
      { temperature: 0.9, maxTokens: 1000 },
    );
    let parsed: { subjects?: string[]; terms?: string[]; hook?: string } = {};
    try {
      const s = out.replace(/```(?:json)?/g, "").trim();
      parsed = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
    } catch {
      parsed = { subjects: parseJsonArray(out) };
    }
    await logActivity({
      kind: "enhance",
      input: topic,
      ok: true,
      ms: Date.now() - started,
      meta: { subjects: (parsed.subjects ?? []).length, terms: (parsed.terms ?? []).length },
    });
    return NextResponse.json({
      subjects: parsed.subjects ?? [],
      terms: parsed.terms ?? [],
      hook: parsed.hook ?? "",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "LLM request failed";
    await logActivity({ kind: "enhance", input: topic, ok: false, ms: Date.now() - started, error: message });
    const status = (err as { code?: string }).code === "llm_not_configured" ? 400 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
