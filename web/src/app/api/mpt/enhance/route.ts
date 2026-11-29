import { NextRequest, NextResponse } from "next/server";
import { chat, parseJsonArray, parseJsonObject } from "@/lib/llm";
import { logActivity } from "@/lib/activity";
import { ENHANCE_SUBJECT_COUNT, ENHANCE_LLM_MAX_TOKENS } from "@/lib/constants";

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
    const body = (await req.json()) as {
      topic?: string;
      language?: string;
      keyword?: string;
      context_hint?: string;
    };
    topic = body.topic ?? "";
    language = body.language ?? "";
    // Optional footage-term anchor: when a discovery idea is applied the
    // topic field holds its full subject title, but stock-footage search
    // still wants the short searchable keyword.
    const keyword = (body.keyword ?? "").trim();
    // Optional evidence grounding: hook/angle/why-now/news from the applied
    // discovery idea, so the variants stay anchored in real context instead
    // of drifting into generic rewrites.
    const contextHint = (body.context_hint ?? "").trim();
    if (!topic?.trim()) {
      return NextResponse.json({ error: "topic is required" }, { status: 400 });
    }
    topic = topic.trim();
    const out = await chat(
      [
        {
          role: "system",
          content:
            'You optimize short-video topics for an automated video pipeline. Reply ONLY as JSON: {"subjects": ["..."], "terms": ["..."], "hook": "..."}. '
            + `"subjects": ${ENHANCE_SUBJECT_COUNT} improved variants of the topic — specific, curiosity-driven, under 80 chars, natural for narration. `
            + '"terms": 5-8 VISUAL stock-footage search phrases (concrete scenes, objects, actions — e.g. "city skyline timelapse", NOT abstract nouns). "hook": one punchy opening line. All in the same language as the topic unless told otherwise.',
        },
        {
          role: "user",
          content: `Topic/keyword: "${topic.trim()}"${language ? `\nTarget video language: ${language}` : ""}${
            keyword
              ? `\nAnchor the "terms" on this search keyword: "${keyword}"`
              : ""
          }${
            contextHint
              ? `\nGround the variants in this evidence context: ${contextHint}`
              : ""
          }`,
        },
      ],
      { temperature: 0.9, maxTokens: ENHANCE_LLM_MAX_TOKENS },
    );
    const parsed = parseJsonObject<{
      subjects?: string[];
      terms?: string[];
      hook?: string;
    }>(out);
    if (parsed.subjects === undefined) {
      parsed.subjects = parseJsonArray(out);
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
