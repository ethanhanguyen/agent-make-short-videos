import { NextRequest, NextResponse } from "next/server";
import { mpt, type GenerateTaskRequest } from "@/lib/mpt";
import { readPricing, record } from "@/lib/costServer";
import { estimateTaskCost, formatCost } from "@/lib/cost";
import { estimateNarrationSeconds, resolveVoiceProvider } from "@/lib/narration";
import { resolveLlmEndpoint } from "@/lib/config";
import { isSupportedSource } from "@/lib/sources";
import { safeMaterialFilename } from "@/lib/localMaterials";
import { PICK_MAX_TERMS } from "@/lib/constants";
import { recordTask } from "@/lib/tasksIndex";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Server-side allowlist mirroring engine/app/models/schema.py (v1.3.11).
 * The engine schema allows extra fields, so anything we don't recognize is
 * rejected here rather than silently forwarded.
 */
const ALLOWED_KEYS = new Set([
  "video_subject",
  "video_script",
  "video_terms",
  "video_aspect",
  "video_concat_mode",
  "video_transition_mode",
  "video_clip_duration",
  "video_clip_speed",
  "video_count",
  "video_source",
  "video_materials",
  "video_language",
  "voice_name",
  "voice_volume",
  "voice_rate",
  "voice_autoplay",
  "bgm_type",
  "bgm_volume",
  "subtitle_enabled",
  "subtitle_position",
  "font_name",
  "font_size",
  "text_fore_color",
  "stroke_color",
  "stroke_width",
  "n_threads",
  "paragraph_number",
  "video_script_prompt",
  "match_materials_to_script",
  // App-only marker (never forwarded to the engine): the submit came from the
  // "Edit & re-render" loop, so the cost ledger and activity log can attribute it.
  "reedit",
]);

function toBool(v: unknown): boolean {
  return v === true || v === "true" || v === 1;
}

/** Submit a video generation task. Body: GenerateTaskRequest (validated). */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let subject = "";
  try {
    const body = (await req.json()) as Record<string, unknown>;
    subject = String(body?.video_subject ?? "");
    if (!body?.video_subject || typeof body.video_subject !== "string") {
      return NextResponse.json({ error: "video_subject is required" }, { status: 400 });
    }
    const unknown = Object.keys(body).filter((k) => !ALLOWED_KEYS.has(k));
    if (unknown.length > 0) {
      return NextResponse.json(
        { error: `unsupported fields: ${unknown.join(", ")}` },
        { status: 400 },
      );
    }

    // video_source must be a registry source (mirrors the engine's
    // _SUPPORTED_VIDEO_SOURCES minus the OAuth-only providers we don't expose).
    if (body.video_source !== undefined && !isSupportedSource(String(body.video_source))) {
      return NextResponse.json(
        { error: `unsupported video_source "${String(body.video_source)}"` },
        { status: 400 },
      );
    }
    // Local materials: plain stored filenames only (the engine resolves each
    // url inside engine/storage/local_videos — video.py:2131-2138). Validate
    // shape, count and name safety here so a malicious body can never probe
    // the engine's filesystem through this route.
    let video_materials: { url: string }[] | undefined;
    if (body.video_materials !== undefined) {
      if (!Array.isArray(body.video_materials) || body.video_materials.length === 0) {
        return NextResponse.json({ error: "video_materials must be a non-empty array" }, { status: 400 });
      }
      if (body.video_materials.length > PICK_MAX_TERMS) {
        return NextResponse.json(
          { error: `video_materials exceeds the ${PICK_MAX_TERMS} clip cap` },
          { status: 400 },
        );
      }
      const urls: string[] = [];
      for (const m of body.video_materials) {
        const url = m && typeof m === "object" ? (m as Record<string, unknown>).url : undefined;
        if (typeof url !== "string") {
          return NextResponse.json({ error: "video_materials entries must be {url: string}" }, { status: 400 });
        }
        const safe = safeMaterialFilename(url);
        if (!safe) {
          return NextResponse.json({ error: `invalid material filename "${url.slice(0, 80)}"` }, { status: 400 });
        }
        urls.push(safe);
      }
      video_materials = urls.map((url) => ({ url }));
    }

    // Server-side guardrails on the fields that can get expensive.
    const video_count = Math.min(Math.max(Number(body.video_count) || 1, 1), 5);
    const video_clip_duration = Math.min(
      Math.max(Number(body.video_clip_duration) || 5, 1),
      15,
    );
    const match = toBool(body.match_materials_to_script);
    const reedit = toBool(body.reedit);
    const params: GenerateTaskRequest = {
      video_subject: body.video_subject as string,
      ...(body.video_script ? { video_script: String(body.video_script) } : {}),
      ...(body.video_terms ? { video_terms: body.video_terms as string | string[] } : {}),
      ...(body.video_aspect ? { video_aspect: body.video_aspect as GenerateTaskRequest["video_aspect"] } : {}),
      ...(body.video_concat_mode ? { video_concat_mode: body.video_concat_mode as GenerateTaskRequest["video_concat_mode"] } : {}),
      ...(body.video_transition_mode ? { video_transition_mode: body.video_transition_mode as GenerateTaskRequest["video_transition_mode"] } : {}),
      video_clip_duration,
      ...(body.video_clip_speed ? { video_clip_speed: Number(body.video_clip_speed) } : {}),
      video_count,
      ...(body.video_source ? { video_source: String(body.video_source) } : {}),
      ...(video_materials ? { video_materials } : {}),
      ...(body.video_language ? { video_language: String(body.video_language) } : {}),
      ...(body.voice_name ? { voice_name: String(body.voice_name) } : {}),
      ...(body.voice_volume !== undefined ? { voice_volume: Number(body.voice_volume) } : {}),
      ...(body.voice_rate !== undefined ? { voice_rate: Number(body.voice_rate) } : {}),
      ...(body.voice_autoplay !== undefined ? { voice_autoplay: toBool(body.voice_autoplay) } : {}),
      ...(body.bgm_type ? { bgm_type: String(body.bgm_type) } : {}),
      ...(body.bgm_volume !== undefined ? { bgm_volume: Number(body.bgm_volume) } : {}),
      ...(body.subtitle_enabled !== undefined ? { subtitle_enabled: toBool(body.subtitle_enabled) } : {}),
      ...(body.subtitle_position ? { subtitle_position: String(body.subtitle_position) } : {}),
      ...(body.font_name ? { font_name: String(body.font_name) } : {}),
      ...(body.font_size !== undefined ? { font_size: Number(body.font_size) } : {}),
      ...(body.text_fore_color ? { text_fore_color: String(body.text_fore_color) } : {}),
      ...(body.stroke_color ? { stroke_color: String(body.stroke_color) } : {}),
      ...(body.stroke_width !== undefined ? { stroke_width: Number(body.stroke_width) } : {}),
      ...(body.n_threads !== undefined ? { n_threads: Number(body.n_threads) } : {}),
      ...(body.paragraph_number !== undefined ? { paragraph_number: Number(body.paragraph_number) } : {}),
      ...(body.video_script_prompt ? { video_script_prompt: String(body.video_script_prompt) } : {}),
      match_materials_to_script: match,
    };

    // Pre-flight cost estimate + accrual record
    const pricing = await readPricing();
    const llm = await resolveLlmEndpoint();
    const script = typeof params.video_script === "string" ? params.video_script : "";
    const est = estimateTaskCost(
      {
        video_source: params.video_source,
        video_clip_duration,
        paragraph_number: params.paragraph_number,
        video_count,
        narration_seconds: script ? estimateNarrationSeconds(script) : undefined,
        script_chars: script.length,
        voice_provider: resolveVoiceProvider(params.voice_name),
      },
      pricing,
      llm?.model ?? "default",
    );
    await record({
      ts: Date.now(),
      kind: "task",
      measured: false,
      task_id: "pending",
      subject: subject.slice(0, 120),
      source: String(params.video_source ?? "pexels"),
      clips: 0,
      cost: Math.round(est.total * 1e6) / 1e6,
    }).catch((err) => {
      console.error("[ledger] task accrual record failed:", err);
    });

    const result = await mpt.submitTask(params);
    const taskId = (result as { data?: { task_id?: string } })?.data?.task_id;
    if (taskId) {
      await recordTask({
        task_id: taskId,
        subject: subject.slice(0, 200),
        aspect: params.video_aspect ?? "",
        // Snapshot for the "Edit & re-render" loop (engine state is
        // in-memory and never returns terms). Engine accepts terms as a
        // comma-separated string too (schema.py) — normalize to an array so
        // the co-pilot can always hydrate editable chips.
        ...(typeof params.video_script === "string" ? { script: params.video_script } : {}),
        ...(params.video_terms !== undefined
          ? {
              terms: (Array.isArray(params.video_terms)
                ? params.video_terms
                : String(params.video_terms).split(",")
              )
                .map((t) => t.trim())
                .filter(Boolean),
            }
          : {}),
        ...(params.voice_name ? { voice: params.voice_name } : {}),
        ...(params.video_language ? { language: params.video_language } : {}),
      });
    } else {
      console.error("[tasks-index] engine returned no task_id for subject:", subject.slice(0, 120));
    }
    await logActivity({
      kind: "generate",
      input: subject.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: {
        task_id: taskId ?? "",
        videos: video_count,
        est_cost: est.total,
        match_materials: match,
        reedit,
        ...(video_materials ? { materials: video_materials.length } : {}),
      },
    });
    return NextResponse.json({
      ...result,
      est_cost: est.total,
      est_notes: est.notes,
      est_display: formatCost(est.total),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({ kind: "generate", input: subject.slice(0, 120), ok: false, ms: Date.now() - started, error: message });
    const status = /queue is full/i.test(message) ? 429 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
