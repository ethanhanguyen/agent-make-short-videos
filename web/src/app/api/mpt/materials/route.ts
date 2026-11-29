import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * Local materials management for video_source="local".
 * GET  → engine GET /api/v1/video_materials (list stored clips).
 * POST → engine POST /api/v1/video_materials (multipart upload; the engine
 *        validates extension/size and stores as <uuid><ext>).
 * Both are thin, logged proxies — the engine owns the storage directory.
 */

export async function GET() {
  const started = Date.now();
  try {
    const json = await mpt.listLocalMaterials();
    return NextResponse.json({
      files: json?.data?.files ?? [],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    await logActivity({
      kind: "materials",
      input: "list",
      ok: false,
      ms: Date.now() - started,
      error: message,
    });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

/** Engine parity caps: app/services/material_upload.py:17-18. */
const MAX_VIDEO_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_IMAGE_UPLOAD_BYTES = 20 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const started = Date.now();
  let fileName = "upload";
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "multipart field 'file' is required" }, { status: 400 });
    }
    fileName = file.name || "upload";
    const isImage = /\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName);
    const maxBytes = isImage ? MAX_IMAGE_UPLOAD_BYTES : MAX_VIDEO_UPLOAD_BYTES;
    if (file.size > maxBytes) {
      return NextResponse.json(
        { error: `${fileName} is ${(file.size / 1e6).toFixed(1)} MB — limit ${Math.floor(maxBytes / 1e6)} MB` },
        { status: 413 },
      );
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "empty file" }, { status: 400 });
    }
    const forward = new FormData();
    forward.append("file", file, fileName);
    const json = await mpt.uploadLocalMaterial(forward);
    const stored = (json as { data?: { file?: string } })?.data?.file ?? "";
    await logActivity({
      kind: "materials",
      input: fileName.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: { action: "upload", stored, bytes: file.size },
    });
    return NextResponse.json({ file: stored });
  } catch (err) {
    const message = err instanceof Error ? err.message : "upload failed";
    await logActivity({
      kind: "materials",
      input: fileName.slice(0, 120),
      ok: false,
      ms: Date.now() - started,
      error: message,
      meta: { action: "upload" },
    });
    const status = /exceeds|limit/i.test(message) ? 413 : /reject/i.test(message) ? 400 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
