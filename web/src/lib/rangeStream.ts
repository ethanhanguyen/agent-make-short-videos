// Shared byte-range file streaming for <video> playback through the Next.js
// server. Extracted once so the task-artifact proxy and the local-materials
// preview stream share one implementation (the behavior contract is the
// engine's own: app/controllers/v1/video.py:526-589 — 206 on ranged GET,
// Accept-Ranges/Content-Range/Content-Length headers, 416 on bad ranges).

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

export interface RangeStreamResult {
  response: Response;
  /** Parsed byte range end (inclusive) — for logging/monitoring. */
  rangeEnd?: number;
}

export interface RangeStreamInput {
  filePath: string;
  contentType: string;
  rangeHeader: string | null;
  /** Cache-Control value for the response. */
  cacheControl?: string;
}

/** Parse "bytes=start-end" per RFC 7233 (suffix ranges supported).
 *  Returns null when no Range header was sent; "invalid" marks an
 *  unsatisfiable/malformed range (→ HTTP 416, engine parity:
 *  controllers/v1/video.py:526-589). */
export function parseByteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";
  let start: number;
  let end: number;
  if (rawStart === "") {
    // suffix range: last N bytes
    const n = Number(rawEnd);
    if (!Number.isInteger(n) || n <= 0) return "invalid";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? size - 1 : Number(rawEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end)) return "invalid";
    if (start >= size) return "invalid"; // unsatisfiable
    end = Math.min(end, size - 1);
  }
  if (start > end) return "invalid";
  return { start, end };
}

/** Build a streaming Response for a file honoring the Range header. */
export async function streamFileWithRanges(input: RangeStreamInput): Promise<RangeStreamResult> {
  const { filePath, contentType, rangeHeader, cacheControl = "private, max-age=60" } = input;
  const size = (await stat(filePath)).size;
  const range = parseByteRange(rangeHeader, size);

  if (range === "invalid") {
    return {
      response: new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" },
      }),
    };
  }

  if (!range) {
    const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
    return {
      rangeEnd: size - 1,
      response: new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(size),
          "Accept-Ranges": "bytes",
          "Cache-Control": cacheControl,
        },
      }),
    };
  }

  const stream = Readable.toWeb(
    createReadStream(filePath, { start: range.start, end: range.end }),
  ) as ReadableStream;
  return {
    rangeEnd: range.end,
    response: new Response(stream, {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
        "Content-Length": String(range.end - range.start + 1),
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
      },
    }),
  };
}
