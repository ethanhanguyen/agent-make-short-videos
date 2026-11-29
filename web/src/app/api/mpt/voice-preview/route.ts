import { NextRequest, NextResponse } from "next/server";
import { existsSync } from "fs";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "fs/promises";
import { spawn } from "child_process";
import { createHash } from "crypto";
import path from "path";
import { mpt, TaskState } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";
import {
  DEFAULT_VOICE_RATE,
  PREVIEW_AUDIO_TASK_MAX_POLLS,
  PREVIEW_AUDIO_TASK_POLL_MS,
  PREVIEW_CACHE_MAX_FILES,
  PREVIEW_SAMPLE_TEXT,
  VOICE_PREVIEW_MAX_CHARS,
  VOICE_PREVIEW_TIMEOUT_MS,
  VOICE_RATE_MAX,
  VOICE_RATE_MIN,
} from "@/lib/constants";
import { resolveVoiceProvider } from "@/lib/narration";

export const dynamic = "force-dynamic";

/** Preview flow:
 *  1. Fast path — the engine venv ships the edge-tts CLI (no engine code is
 *     touched; the engine stays a pinned unmodified clone). Free, ~1–2s.
 *  2. Fallback path — a throwaway engine audio-only task
 *     (POST /v1/audio, stop_at="audio", artifact exposed as task.audio_file),
 *     used for non-Edge providers (e.g. elevenlabs:*) and whenever the CLI is
 *     unavailable. The task is deleted right after the bytes are read so it
 *     never appears in the task list.
 *  Results are cached on disk keyed by (voice, rate, language, text). */

const CACHE_DIR = path.resolve(process.cwd(), ".cache", "voice-previews");

/** Signed-percentage rate format edge-tts requires
 *  (engine parity: app/services/voice.py:1219-1231). */
function rateToPercent(rate: number): string {
  const percent = Math.round((rate - 1.0) * 100);
  return percent >= 0 ? `+${percent}%` : `${percent}%`;
}

function edgeTtsBin(): string | null {
  // ENGINE_DIR mirrors web/.env.local (lib/mpt.ts); the uv-managed venv is
  // created by setup.sh. Missing binary → caller falls back to the engine task.
  const bin = path.resolve(process.env.ENGINE_DIR ?? "../engine", ".venv", "bin", "edge-tts");
  return existsSync(bin) ? bin : null;
}

/** Engine parity: app/services/voice.py:433-442 — the display-only gender
 *  suffix ("-Female"/"-Male") is stripped before the name reaches edge-tts
 *  (edge-tts itself rejects "…-Female"). Provider-prefixed ids ("x:y") are
 *  left untouched — those are parsed by their own adapters. */
function parseVoiceName(name: string): string {
  if (name.includes(":")) return name;
  return name.replace(/-(Female|Male)$/, "");
}

async function cacheTrim(): Promise<void> {
  let entries: { name: string; mtimeMs: number }[] = [];
  for (const name of await readdir(CACHE_DIR)) {
    if (!name.endsWith(".mp3")) continue;
    try {
      const s = await stat(path.join(CACHE_DIR, name));
      entries.push({ name, mtimeMs: s.mtimeMs });
    } catch {
      /* raced delete — ignore this file this round */
    }
  }
  entries = entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const e of entries.slice(0, Math.max(0, entries.length - PREVIEW_CACHE_MAX_FILES))) {
    await unlink(path.join(CACHE_DIR, e.name)).catch(() => undefined);
  }
}

/** Fast path: synthesize via the engine venv's edge-tts CLI. Throws on any
 *  failure (caller falls back); never leaves a partial cache file behind. */
async function synthWithEdgeCli(
  bin: string,
  voice: string,
  rate: number,
  text: string,
  outFile: string,
): Promise<void> {
  const tmp = `${outFile}.${process.pid}.part`;
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        bin,
        [
          "--voice",
          parseVoiceName(voice),
          "--text",
          text,
          `--rate=${rateToPercent(rate)}`,
          "--write-media",
          tmp,
        ],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      let stderr = "";
      child.stderr?.on("data", (d: Buffer) => {
        stderr += d.toString();
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`edge-tts timed out after ${VOICE_PREVIEW_TIMEOUT_MS}ms`));
      }, VOICE_PREVIEW_TIMEOUT_MS);
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`edge-tts exited ${code}${stderr ? `: ${stderr.slice(-300)}` : ""}`));
      });
    });
    // A 0-byte/absurdly small file means edge-tts failed quietly — treat as
    // failure so the fallback path takes over (never return silence).
    const s = await stat(tmp);
    if (s.size < 1000) throw new Error(`edge-tts produced only ${s.size} bytes`);
    await rename(tmp, outFile);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/** Fallback path: throwaway engine audio-only task, polled to completion,
 *  artifact bytes fetched, task deleted. Throws with human-readable errors. */
async function synthWithEngineTask(
  voice: string,
  rate: number,
  language: string,
  text: string,
): Promise<Buffer> {
  const submitted = await mpt.submitAudioTask({
    video_script: text,
    video_language: language,
    voice_name: voice,
    voice_rate: rate,
    bgm_type: "none",
    bgm_volume: 0,
  });
  const taskId = (submitted as { data?: { task_id?: string } })?.data?.task_id;
  if (!taskId) throw new Error("engine returned no task_id for voice preview");

  try {
    let audioUri: string | null = null;
    for (let i = 0; i < PREVIEW_AUDIO_TASK_MAX_POLLS; i++) {
      await new Promise((r) => setTimeout(r, PREVIEW_AUDIO_TASK_POLL_MS));
      const j = await mpt.getTask(taskId);
      const t = j?.data;
      if (!t) throw new Error("engine lost the preview task");
      if (t.state === TaskState.COMPLETE) {
        audioUri = t.audio_file ?? null;
        break;
      }
      if (t.state === TaskState.FAILED) {
        throw new Error(t.error || `preview task failed at ${t.failed_stage ?? "unknown stage"}`);
      }
    }
    if (!audioUri) {
      throw new Error(
        `voice preview timed out after ${PREVIEW_AUDIO_TASK_MAX_POLLS * (PREVIEW_AUDIO_TASK_POLL_MS / 1000)}s`,
      );
    }
    // Artifact URI is "tasks/<id>/<file>" (same shape as video artifacts) —
    // strip the "tasks/" segment exactly like mpt.streamUrl does for the
    // browser proxy; here we hit the engine directly, server-side.
    const p = audioUri.replace(/^tasks\//, "");
    const res = await mpt.streamArtifact(p);
    if (!res.ok) throw new Error(`artifact fetch failed with HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) throw new Error(`preview artifact suspiciously small (${buf.length} bytes)`);
    return buf;
  } finally {
    // Never leave a throwaway task behind — it would pollute the task list.
    await mpt.deleteTask(taskId).catch((err) => {
      console.error(`[voice-preview] cleanup of preview task ${taskId} failed:`, err);
    });
  }
}

export async function POST(req: NextRequest) {
  const started = Date.now();
  let voice = "";
  try {
    const body = await req.json();
    voice = String(body?.voice_name ?? "").trim();
    // Strict voice shape (engine voice names are [lang-COUNTY-Name…] or
    // "provider:ids") — also keeps spawn args inert.
    if (!voice || !/^[\w:-]{1,100}$/.test(voice)) {
      return NextResponse.json({ error: "voice_name is required (max 100 chars, word characters)" }, { status: 400 });
    }
    const rateRaw = Number(body?.voice_rate);
    const rate = Number.isFinite(rateRaw)
      ? Math.min(Math.max(rateRaw, VOICE_RATE_MIN), VOICE_RATE_MAX)
      : DEFAULT_VOICE_RATE;
    const language = String(body?.language ?? "en").slice(0, 10);
    const clientText = String(body?.text ?? "").trim();
    const text = (clientText || PREVIEW_SAMPLE_TEXT[language] || PREVIEW_SAMPLE_TEXT.en)
      .slice(0, VOICE_PREVIEW_MAX_CHARS);

    const provider = resolveVoiceProvider(voice);
    const key = createHash("sha256").update(`${voice}|${rate}|${language}|${text}`).digest("hex").slice(0, 20);
    const cacheFile = path.join(CACHE_DIR, `${key}.mp3`);

    let bytes: Buffer;
    let via: "cache" | "edge-cli" | "engine-task" = "cache";
    try {
      bytes = await readFile(cacheFile);
    } catch {
      const bin = provider === "edge" ? edgeTtsBin() : null;
      if (bin) {
        await mkdir(CACHE_DIR, { recursive: true });
        try {
          await synthWithEdgeCli(bin, voice, rate, text, cacheFile);
          bytes = await readFile(cacheFile);
          via = "edge-cli";
        } catch (err) {
          // Fast path failed (network/CLI) — never silent, but the fallback
          // still gets a chance to serve the user.
          console.error("[voice-preview] edge-tts CLI path failed, falling back to engine task:", err);
          bytes = await synthWithEngineTask(voice, rate, language, text);
          via = "engine-task";
          await mkdir(CACHE_DIR, { recursive: true });
          await writeFile(cacheFile, bytes);
        }
      } else {
        bytes = await synthWithEngineTask(voice, rate, language, text);
        via = "engine-task";
        await mkdir(CACHE_DIR, { recursive: true });
        await writeFile(cacheFile, bytes);
      }
      await cacheTrim().catch((err) => {
        console.error("[voice-preview] cache trim failed:", err);
      });
    }

    await logActivity({
      kind: "preview",
      input: voice,
      ok: true,
      ms: Date.now() - started,
      meta: { provider, path: via, chars: text.length, rate },
    });
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
        "X-Preview-Via": via,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "voice preview failed";
    await logActivity({ kind: "preview", input: voice, ok: false, ms: Date.now() - started, error: message });
    console.error("[voice-preview] failed:", err);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
