// Lightweight activity log for helper flows (discover, enhance, script,
// terms, generate). Appends one JSON line per call to web/.activity.jsonl —
// gitignored, local only. Best effort: never breaks the caller.

import { appendFile, mkdir, readFile, stat, writeFile } from "fs/promises";
import path from "path";

const WEB_DIR = path.resolve(process.cwd());
const ACTIVITY_PATH = path.join(WEB_DIR, ".activity.jsonl");
const MAX_BYTES = 512 * 1024; // rotate-ish: keep the file small

export interface ActivityEntry {
  ts: number;
  kind:
    | "discover"
    | "probe"
    | "enhance"
    | "script"
    | "terms"
    | "generate"
    | "config_reload"
    | "research"
    | "social"
    | "preview"
    | "engine"
    /** Client-side create-flow events (step confirms, staleness accepts,
     *  overwrite confirms) — posted via /api/mpt/activity. */
    | "flow";
  /** input topic / niche — no keys or secrets */
  input?: string;
  ok: boolean;
  ms: number;
  error?: string;
  meta?: Record<string, string | number | boolean>;
}

export async function logActivity(entry: Omit<ActivityEntry, "ts">): Promise<void> {
  try {
    const line = JSON.stringify({ ...entry, ts: Date.now() }) + "\n";
    try {
      const s = await stat(ACTIVITY_PATH);
      if (s.size > MAX_BYTES) await rotate(line);
      else await appendFile(ACTIVITY_PATH, line, "utf8");
    } catch {
      // file missing — create it (with dir, in case cwd moved)
      await mkdir(WEB_DIR, { recursive: true });
      await appendFile(ACTIVITY_PATH, line, "utf8");
    }
  } catch {
    /* never break the flow for logging */
  }
}

async function rotate(freshLine: string): Promise<void> {
  const raw = await readFile(ACTIVITY_PATH, "utf8");
  const lines = raw.split("\n").filter(Boolean);
  const keep = lines.slice(-Math.floor(lines.length / 2)); // drop oldest half
  await writeFile(ACTIVITY_PATH, [...keep, freshLine.trim()].join("\n") + "\n", "utf8");
}

export async function readActivity(limit = 50): Promise<ActivityEntry[]> {
  try {
    const raw = await readFile(ACTIVITY_PATH, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    return lines
      .slice(-limit)
      .map((l) => JSON.parse(l) as ActivityEntry)
      .reverse(); // newest first
  } catch {
    return [];
  }
}
