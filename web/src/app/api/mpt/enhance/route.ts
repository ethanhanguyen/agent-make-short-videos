import { NextRequest, NextResponse } from "next/server";
import { chat, parseJsonArray } from "@/lib/llm";

export const dynamic = "force-dynamic";

/**
 * Topic enhancer: expand a raw topic/keyword into optimized video subjects +
 * stock-footage-friendly terms, using the LLM already configured in the engine.
 */
export async function POST(req: NextRequest) {
  try {
    const { topic, language = "" } = (await req.json()) as {
      topic?: string;
      language?: string;
    };
    if (!topic?.trim()) {
      return NextResponse.json({ error: "topic is required" }, { status: 400 });
    }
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
    return NextResponse.json({
      subjects: parsed.subjects ?? [],
      terms: parsed.terms ?? [],
      hook: parsed.hook ?? "",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "LLM request failed";
    const status = (err as { code?: string }).code === "llm_not_configured" ? 400 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
