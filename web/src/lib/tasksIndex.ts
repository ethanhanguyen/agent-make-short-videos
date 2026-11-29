// Subject index for engine tasks. The engine keeps task state in memory only
// (subjects are lost on restart and are not part of the persisted record), so
// we store a minimal task_id → subject/aspect map in web/data/tasks-index.jsonl
// at submit time. Survives page reloads and engine restarts; completed/failed
// tasks keep their real titles in the history list.

import { appendFile, readFile, writeFile } from "fs/promises";
import path from "path";
import { logActivity } from "./activity";

const DATA_PATH = path.resolve(process.cwd(), "data", "tasks-index.jsonl");
const MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 500;

export interface TaskIndexEntry {
  task_id: string;
  subject: string;
  aspect?: string;
  /** Material source submitted with the task — provenance for failed
   *  materials stages (the engine's task error names the source only). */
  source?: string;
  /** Submit-time snapshot for the "Edit & re-render" loop. The engine never
   *  returns terms, and its task state is in-memory — without this snapshot
   *  a finished task could not be reopened in the co-pilot. */
  script?: string;
  terms?: string[];
  voice?: string;
  language?: string;
  /** Background-music provenance for the upload-declaration checklist:
   *  generated music (elevenlabs/sonilo) is safe to monetize; local files
   *  need a license check before upload. */
  bgm?: string;
  /** Safety trail at submit time (re-scanned server-side — the client's
   *  copy can be stale after edits). Counts, not the full findings: the
   *  actionable text lives in the activity log. */
  safety_style?: number;
  safety_policy?: string[];
  /** Highest shingle containment vs the channel's recent scripts at submit
   *  time — the corpus-level sameness trend, visible in the task record. */
  similarity_max?: number;
  ts: number;
}

export async function recordTask(
  entry: Omit<TaskIndexEntry, "ts">,
): Promise<void> {
  const line = JSON.stringify({ ...entry, ts: Date.now() }) + "\n";
  try {
    await appendFile(DATA_PATH, line, "utf8");
  } catch (err) {
    // Never break submission, but never fail silently either.
    await logActivity({
      kind: "engine",
      input: entry.task_id,
      ok: false,
      ms: 0,
      error: `tasks-index write failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

export async function readTaskIndex(): Promise<Record<string, TaskIndexEntry>> {
  try {
    const raw = await readFile(DATA_PATH, "utf8");
    const map: Record<string, TaskIndexEntry> = {};
    for (const line of raw.split("\n").filter(Boolean)) {
      try {
        const e = JSON.parse(line) as TaskIndexEntry;
        map[e.task_id] = e; // last write wins
      } catch {
        /* skip malformed line */
      }
    }
    return map;
  } catch {
    return {};
  }
}

/** Trim the index to the newest MAX_ENTRIES records. */
export async function compactTaskIndex(): Promise<void> {
  try {
    const raw = await readFile(DATA_PATH, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    if (lines.length <= MAX_ENTRIES) return;
    await writeFile(DATA_PATH, lines.slice(-MAX_ENTRIES).join("\n") + "\n", "utf8");
  } catch {
    /* nothing to compact */
  }
}
