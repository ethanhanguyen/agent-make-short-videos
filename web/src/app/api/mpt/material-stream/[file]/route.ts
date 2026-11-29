import { NextRequest } from "next/server";
import { stat } from "node:fs/promises";
import path from "node:path";
import { safeMaterialFilename, localVideosDir } from "@/lib/localMaterials";
import { streamFileWithRanges } from "@/lib/rangeStream";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * GET/HEAD /api/mpt/material-stream/<file> — range-aware preview stream for
 * locally stored material clips. The engine's /stream endpoint only resolves
 * inside storage/tasks (controllers/v1/video.py:526-529), so previews of
 * local_videos are served here with the same Range contract:
 * 200/206/416, Accept-Ranges, Content-Range, byte streaming (no buffering).
 */

/** Extensions the engine accepts as material (material_upload.py). Anything
 *  else is refused before the file is opened. */
const STREAMABLE_EXTENSIONS = new Set([
  ".mp4", ".mov", ".avi", ".mkv", ".webm", ".mts", ".m2ts",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp",
]);

const CONTENT_TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp",
};

async function handle(req: NextRequest, method: "GET" | "HEAD") {
  const file = safeMaterialFilename(req.nextUrl.pathname.replace(/^\/api\/mpt\/material-stream\//, ""));
  if (!file) {
    return new Response("invalid material filename", { status: 400 });
  }
  const ext = path.extname(file).toLowerCase();
  const contentType = CONTENT_TYPES[ext];
  if (!STREAMABLE_EXTENSIONS.has(ext) || !contentType) {
    return new Response("unsupported media type", { status: 415 });
  }
  const filePath = path.join(localVideosDir(), file);
  try {
    await stat(filePath);
  } catch {
    await logActivity({
      kind: "materials",
      input: file.slice(0, 120),
      ok: false,
      ms: 0,
      error: "stream: file not found",
      meta: { action: "stream" },
    });
    return new Response("file no longer exists", { status: 404 });
  }

  if (method === "HEAD") {
    const { size } = await stat(filePath);
    return new Response(null, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(size),
        "Accept-Ranges": "bytes",
      },
    });
  }

  const { response } = await streamFileWithRanges({
    filePath,
    contentType,
    rangeHeader: req.headers.get("range"),
    cacheControl: "private, max-age=300",
  });
  return response;
}

export async function GET(req: NextRequest) {
  return handle(req, "GET");
}

export async function HEAD(req: NextRequest) {
  return handle(req, "HEAD");
}
