import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { MAX_TERMS_UI, TERMS_AMOUNT_DEFAULT, TERMS_AMOUNT_MATCH_SCRIPT } from "@/lib/constants";
import { countParagraphs } from "@/lib/scriptCheck";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = await req.json();
    subject = String(body?.video_subject ?? "");
    if (!body?.video_script) {
      return NextResponse.json({ error: "video_script is required" }, { status: 400 });
    }
    // With a discovery idea applied, the caller sends its searchable keyword:
    // footage terms come from a search phrase ("ai subscription deals"), not
    // the hook sentence (discovery.ts:30 — keyword is "what goes into
    // video_subject / Pexels"). Fallback stays the topic text.
    const keyword = String(body?.keyword ?? "").trim();
    const termsSubject = keyword || subject;
    const script = String(body.video_script);
    // Engine parity: app/services/task.py:402 uses 8 terms in match mode.
    const match = body.match_materials_to_script === true;
    const fallbackAmount = match ? TERMS_AMOUNT_MATCH_SCRIPT : TERMS_AMOUNT_DEFAULT;
    // Beat-aligned mode: exactly one visual term per paragraph, in script
    // order. Reuses the engine's ordered-terms prompt
    // (app/services/llm.py:1066-1082) with the amount pinned to the paragraph
    // count — no separate LLM path to maintain.
    const perParagraph = body.per_paragraph === true;
    const beatAmount = Math.min(Math.max(countParagraphs(script), 1), MAX_TERMS_UI);
    const r = await mpt.generateTerms({
      video_subject: termsSubject.slice(0, 500),
      video_script: script.slice(0, 8000),
      amount: Math.min(
        Math.max(Number(body.amount) || (perParagraph ? beatAmount : fallbackAmount), 1),
        MAX_TERMS_UI,
      ),
      match_materials_to_script: perParagraph ? true : match,
    });
    const terms = r.data?.video_terms ?? r.data?.response ?? [];
    await logActivity({
      kind: "terms",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: {
        terms: Array.isArray(terms) ? terms.length : 0,
        match_materials: perParagraph ? true : match,
        per_paragraph: perParagraph,
        // Which subject the terms LLM saw — audit trail for the keyword-first
        // wiring (a bad keyword is diagnosable from the log alone).
        subject_source: keyword ? "keyword" : "topic",
        ...(perParagraph ? { paragraphs: beatAmount } : {}),
      },
    });
    return NextResponse.json({ terms });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "terms", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
