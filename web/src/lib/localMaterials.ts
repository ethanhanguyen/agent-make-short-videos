// Local-material helpers for the "My clips" flow (video_source="local").
// Engine parity facts:
//   - Uploads live in engine/storage/local_videos (utils.storage_dir, used by
//     app/controllers/v1/video.py:461 and app/services/video.py:2129).
//   - Engine endpoints exist for LIST and UPLOAD (/api/v1/video_materials,
//     controllers/v1/video.py:452-523) but NOT for delete or preview
//     streaming — those live here, server-side, path-guarded the same way the
//     engine guards them (file_security.resolve_path_within_directory).

import { unlink } from "node:fs/promises";
import path from "node:path";
import { ENGINE_DIR } from "./mpt";

/** Absolute path of the engine's local-materials directory. */
export function localVideosDir(): string {
  return path.resolve(ENGINE_DIR, "storage", "local_videos");
}

/** Reject anything that is not a plain stored filename: the engine saves
 *  uploads as `<uuid-hex><ext>` (app/services/material_upload.py:302), and
 *  the list endpoint returns those names verbatim. Defends against path
 *  traversal (`../`, nested paths, URL-encoded separators). */
export function safeMaterialFilename(value: string): string | null {
  const decoded = (() => {
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  })();
  if (!decoded) return null;
  if (decoded !== path.basename(decoded)) return null; // any path segment → reject
  if (decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) return null;
  if (decoded.startsWith(".")) return null; // engine skips dotfiles too
  if (!/\.[A-Za-z0-9]+$/.test(decoded)) return null; // must have an extension
  return decoded;
}

/** Delete one material file, resolving inside local_videos only. Returns the
 *  removed filename, or null when it was not a safe name / did not exist. */
export async function deleteLocalMaterial(
  rawName: string,
): Promise<{ ok: true; file: string } | { ok: false; reason: "unsafe" | "not_found" }> {
  const file = safeMaterialFilename(rawName);
  if (!file) return { ok: false, reason: "unsafe" };
  const target = path.join(localVideosDir(), file);
  // Path-escape defense in depth: even with a basename-only input, confirm
  // the resolved path stayed inside the storage dir (mirrors the engine).
  if (!path.resolve(target).startsWith(localVideosDir() + path.sep)) {
    return { ok: false, reason: "unsafe" };
  }
  try {
    await unlink(target);
    return { ok: true, file };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: false, reason: "not_found" };
    throw err;
  }
}
