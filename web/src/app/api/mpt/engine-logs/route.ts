import { NextResponse } from "next/server";
import { readFile, stat } from "fs/promises";
import path from "path";
import os from "os";

export const dynamic = "force-dynamic";

const ENGINE_LOG_CANDIDATES = [
  "/tmp/mpt-engine.log",
  path.join(os.tmpdir(), "mpt-engine.log"),
];

/** Tail of the engine log so flow diagnosis doesn't need a terminal. */
export async function GET() {
  for (const p of ENGINE_LOG_CANDIDATES) {
    try {
      const s = await stat(p);
      if (!s.isFile()) continue;
      const raw = await readFile(p, "utf8");
      const lines = raw.split("\n");
      // keep the final 100 non-empty lines
      const tail = lines.filter((l) => l.trim().length > 0).slice(-100);
      return NextResponse.json({ path: p, lines: tail });
    } catch {
      /* try next candidate */
    }
  }
  return NextResponse.json({ error: "engine log not found (engine not started?)" }, { status: 404 });
}
