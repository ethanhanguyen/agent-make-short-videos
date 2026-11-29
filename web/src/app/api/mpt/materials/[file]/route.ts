import { NextRequest, NextResponse } from "next/server";
import { deleteLocalMaterial } from "@/lib/localMaterials";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/mpt/materials/<file> — remove one uploaded clip.
 * The engine has no delete endpoint (controllers/v1/video.py exposes only
 * GET/POST on /video_materials), so this removes the file server-side inside
 * engine/storage/local_videos with the same path guard the engine applies.
 */
export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ file: string }> },
) {
  const started = Date.now();
  const { file } = await ctx.params;
  try {
    const result = await deleteLocalMaterial(file);
    if (!result.ok) {
      await logActivity({
        kind: "materials",
        input: file.slice(0, 120),
        ok: false,
        ms: Date.now() - started,
        error: result.reason === "unsafe" ? "unsafe material filename rejected" : "material not found",
      });
      return NextResponse.json(
        { error: result.reason === "unsafe" ? "invalid material filename" : "material not found" },
        { status: result.reason === "unsafe" ? 400 : 404 },
      );
    }
    await logActivity({
      kind: "materials",
      input: result.file.slice(0, 120),
      ok: true,
      ms: Date.now() - started,
      meta: { action: "delete" },
    });
    return NextResponse.json({ deleted: result.file });
  } catch (err) {
    const message = err instanceof Error ? err.message : "delete failed";
    await logActivity({
      kind: "materials",
      input: file.slice(0, 120),
      ok: false,
      ms: Date.now() - started,
      error: message,
      meta: { action: "delete" },
    });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
