import { NextRequest, NextResponse } from "next/server";
import { mpt } from "@/lib/mpt";
import {
  PICK_MAX_TERMS,
  PICK_DOWNLOAD_TIMEOUT_MS,
  PICK_VIDEO_UPLOAD_MAX_BYTES,
  PICK_IMAGE_UPLOAD_MAX_BYTES,
} from "@/lib/constants";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * POST /api/mpt/footage-pick — persist the user's chosen stock clips as local
 * materials, ready for a video_source="local" render in story order.
 *
 * Data flow: { picks: [{term, provider, url}] } → server downloads each URL
 * (validated: https, content-type allowlist, size cap, nonzero bytes) →
 * uploads to the engine POST /api/v1/video_materials (stored as <uuid><ext>)
 * → returns the stored filenames in the same order. The generate route then
 * submits video_materials=[{url},...] which the engine resolves inside
 * local_videos (app/services/video.py:2131-2138).
 *
 * Repeat URLs are deduped: the file uploads once, the filename may appear
 * multiple times in the returned list (the engine re-uses the same source).
 */

interface PickBody {
  picks?: unknown;
}

interface PickEntry { term: string; url: string; provider: string }

function parsePicks(value: unknown): PickEntry[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > PICK_MAX_TERMS) return null;
  const picks: PickEntry[] = [];
  for (const p of value) {
    if (!p || typeof p !== "object") continue;
    const { term, url, provider } = p as Record<string, unknown>;
    if (typeof url !== "string" || !url.startsWith("https://")) continue;
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(String(provider ?? ""))) continue;
    picks.push({
      term: String(term ?? "").slice(0, 200),
      url,
      provider: String(provider ?? "stock"),
    });
  }
  return picks.length > 0 ? picks : null;
}

/** Content-type allowlist → stored file extension. Anything the engine's
 *  upload service wouldn't accept as video/image is refused here, before a
 *  byte is downloaded. Video content types use the video byte cap, image
 *  types the (much smaller) image cap — engine parity:
 *  app/services/material_upload.py:17-18. */
function mediaExtension(contentType: string): string | null {
  if (contentType.startsWith("video/mp4")) return ".mp4";
  if (contentType.startsWith("video/webm")) return ".webm";
  if (contentType.startsWith("video/quicktime")) return ".mov";
  if (contentType.startsWith("image/png")) return ".png";
  if (contentType.startsWith("image/jpeg")) return ".jpg";
  if (contentType.startsWith("image/webp")) return ".webp";
  if (contentType.startsWith("image/gif")) return ".gif";
  return null;
}

export async function POST(req: NextRequest) {
  const started = Date.now();
  try {
    const body = (await req.json()) as PickBody;
    const picks = parsePicks(body.picks);
    if (!picks) {
      return NextResponse.json(
        { error: `picks must be 1–${PICK_MAX_TERMS} {term, provider, url} entries with https URLs` },
        { status: 400 },
      );
    }

    // Download → upload each unique URL once; keep story order in the result.
    const byUrl = new Map<string, { stored: string; bytes: number }>();
    const failures: { term: string; url: string; error: string }[] = [];
    let downloadedBytes = 0;

    for (const pick of picks) {
      if (byUrl.has(pick.url)) continue;
      try {
        const response = await fetch(pick.url, {
          signal: AbortSignal.timeout(PICK_DOWNLOAD_TIMEOUT_MS),
          headers: { "User-Agent": "Mozilla/5.0 (compatible; ShortVideoStudio)" },
        });
        if (!response.ok) throw new Error(`download HTTP ${response.status}`);
        const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
        const ext = mediaExtension(contentType);
        if (!ext) throw new Error(`unsupported content-type "${contentType || "unknown"}"`);
        const isVideo = ext === ".mp4" || ext === ".webm" || ext === ".mov";
        const maxBytes = isVideo ? PICK_VIDEO_UPLOAD_MAX_BYTES : PICK_IMAGE_UPLOAD_MAX_BYTES;
        const declaredLength = Number(response.headers.get("content-length") ?? 0);
        if (declaredLength > maxBytes) {
          throw new Error(`file exceeds the ${Math.floor(maxBytes / 1e6)} MB limit`);
        }

        const bytes = await response.arrayBuffer();
        if (bytes.byteLength === 0) throw new Error("empty download");
        if (bytes.byteLength > maxBytes) {
          throw new Error(`file exceeds the ${Math.floor(maxBytes / 1e6)} MB limit`);
        }
        downloadedBytes += bytes.byteLength;

        const form = new FormData();
        form.append("file", new Blob([bytes]), `pick${ext}`);
        const uploaded = await mpt.uploadLocalMaterial(form);
        const stored = (uploaded as { data?: { file?: string } })?.data?.file ?? "";
        if (!stored) throw new Error("engine returned no stored filename");
        byUrl.set(pick.url, { stored, bytes: bytes.byteLength });
      } catch (err) {
        const message = err instanceof Error ? err.message : "download failed";
        failures.push({ term: pick.term, url: pick.url, error: message });
      }
    }

    // Story order preserved; failed picks are omitted and reported.
    const files = picks
      .map((p) => byUrl.get(p.url)?.stored)
      .filter((f): f is string => Boolean(f));

    const ok = files.length > 0;
    await logActivity({
      kind: "footage-pick",
      input: picks.map((p) => p.term).join(" | ").slice(0, 120),
      ok,
      ms: Date.now() - started,
      ...(failures.length > 0 ? { error: failures[0].error } : {}),
      meta: {
        picked: picks.length,
        uploaded: byUrl.size,
        failed: failures.length,
        bytes: downloadedBytes,
      },
    });

    return NextResponse.json(
      { files, failures, terms: picks.map((p) => p.term) },
      { status: ok ? 200 : 502 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "pick failed";
    await logActivity({
      kind: "footage-pick",
      input: "",
      ok: false,
      ms: Date.now() - started,
      error: message,
    });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
