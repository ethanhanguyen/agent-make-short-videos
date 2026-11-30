"use client";

import { useEffect, useRef, useState } from "react";
import {
  mpt,
  stageForProgress,
  TaskState,
  type TaskStatus,
} from "@/lib/mpt";
import { WARNING_LABELS } from "@/lib/constants";
import { describeTaskError } from "@/lib/taskErrors";
import { Badge, Button, Spinner } from "./ui";

/** Upload-declaration checklist (W8): the declaration YouTube holds creators
 *  to, derived from what this pipeline actually produces. TTS narration and
 *  licensed stock footage are known facts of this pipeline; music provenance
 *  depends on the bgm the task used, so that line stays conditional. */
const UPLOAD_CHECKLIST = [
  "Voice is AI narration — tick “Altered or synthetic content” when uploading.",
  "Footage is licensed stock from your selected source — if you swapped clips in, check their license.",
  "Music: AI-generated BGM is safe to monetize; a local track needs its license verified.",
  "Keep the title and thumbnail consistent with what the video actually delivers (see title check above).",
];

type Phase = "running" | "done" | "failed" | "lost";

/** Task lifecycle phase — exported so the page can derive layout state
 *  (e.g. the adaptive grid) from the same poll the card already runs,
 *  without duplicate fetching. */
export type TaskPhase = Phase;

function phaseOf(t: TaskStatus | null, lost: boolean): Phase {
  if (lost) return "lost";
  if (!t) return "running";
  if (t.state === TaskState.COMPLETE) return "done";
  if (t.state === TaskState.FAILED) return "failed";
  return "running";
}

export function TaskCard({
  taskId,
  subject,
  aspect,
  estCost,
  onDeleted,
  autoOpen,
  onPhaseChange,
}: {
  taskId: string;
  subject: string;
  aspect: string;
  estCost?: string;
  onDeleted?: () => void;
  autoOpen?: boolean;
  /** Lifecycle phase change (running/done/failed/lost) reported to the page —
   *  reuses this card's poll; the page never polls tasks itself. */
  onPhaseChange?: (phase: Phase) => void;
}) {
  const [task, setTask] = useState<TaskStatus | null>(null);
  const [lost, setLost] = useState(false);
  const [netError, setNetError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [activeVideo, setActiveVideo] = useState(0);
  const [social, setSocial] = useState<Record<string, string | string[]> | null>(null);
  const [socialLoading, setSocialLoading] = useState(false);
  /** Social-generation failure — surfaced, never silent (the route's errors
   *  previously left the button doing nothing on a broken engine call). */
  const [socialError, setSocialError] = useState<string | null>(null);
  /** Title↔hook consistency warnings from the social route (deceptive-
   *  practices guard). Empty until metadata is generated. */
  const [socialWarnings, setSocialWarnings] = useState<string[]>([]);

  const loadSocial = async () => {
    if (!task?.script) return;
    setSocialLoading(true);
    setSocialError(null);
    try {
      const r = await fetch("/api/mpt/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ video_subject: subject, video_script: task.script }),
      });
      const json = await r.json();
      if (json?.data) {
        setSocial(json.data);
        setSocialWarnings(json.warnings ?? []);
      } else {
        setSocialError(json?.error ?? `metadata request failed (${r.status})`);
      }
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : "network error");
    } finally {
      setSocialLoading(false);
    }
  };

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await fetch(`/api/mpt/tasks/${taskId}`, { cache: "no-store" });
        if (r.status === 410) {
          setLost(true);
          return;
        }
        const json = await r.json();
        if (json?.data) {
          setTask(json.data);
          setNetError(null);
          if (json.data.state === TaskState.COMPLETE || json.data.state === TaskState.FAILED)
            return; // terminal
        } else {
          setNetError(json?.error ?? "poll failed");
        }
      } catch {
        setNetError("engine unreachable");
      }
      if (!stop) timer = setTimeout(poll, 2000);
    };
    poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [taskId]);

  useEffect(() => {
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const phase = phaseOf(task, lost);

  // Report phase transitions once per change — the page derives layout
  // (adaptive grid) and "is something rendering" state from this.
  const onPhaseChangeRef = useRef(onPhaseChange);
  onPhaseChangeRef.current = onPhaseChange;
  useEffect(() => {
    onPhaseChangeRef.current?.(phase);
  }, [phase]);
  const progress = task?.progress ?? 0;
  const videos = task?.videos ?? [];
  const videoUrl = videos[activeVideo] ? mpt.streamUrl(videos[activeVideo]) : null;
  const script = task?.script ?? null;
  const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const ss = String(elapsed % 60).padStart(2, "0");

  const deleteTask = async () => {
    await fetch(`/api/mpt/tasks/${taskId}`, { method: "DELETE" });
    onDeleted?.();
  };

  return (
    <div className="fade-up overflow-hidden rounded-xl border border-border bg-surface">
      {/* header */}
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium" title={subject}>
            {subject}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted">
            <span>{aspect}</span>
            <span>·</span>
            <span>{taskId.slice(0, 8)}</span>
            {estCost && estCost !== "$0.00" && (
              <>
                <span>·</span>
                <span>est {estCost}</span>
              </>
            )}
            {phase === "running" && (
              <>
                <span>·</span>
                <span className="tabular-nums">
                  {mm}:{ss}
                </span>
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {phase === "running" && <Badge tone="accent">{stageForProgress(progress)}</Badge>}
          {phase === "done" && <Badge tone="ok">✓ Complete</Badge>}
          {phase === "failed" && <Badge tone="err">✕ Failed{task?.failed_stage ? ` · ${task.failed_stage}` : ""}</Badge>}
          {phase === "lost" && <Badge tone="warn">Engine restarted — record lost</Badge>}
          {phase !== "running" && (
            <Button variant="ghost" onClick={deleteTask} title="Remove from list" className="px-2">
              ✕
            </Button>
          )}
        </div>
      </div>

      {/* body */}
      {task?.warnings && task.warnings.length > 0 && (
        <div className="mx-4 mb-3 rounded-lg border border-warn/25 bg-warn/5 px-3 py-2 text-[12px] text-warn/90">
          {task.warnings.map((w, i) => (
            <div key={i}>
              • {WARNING_LABELS[w.code] ?? w.code}
              {typeof w.video_index === "number" ? ` (video #${w.video_index})` : ""}
              {typeof w.count === "number" ? ` — ${w.count} clip(s)` : ""}
            </div>
          ))}
        </div>
      )}
      {phase === "running" && (
        <div className="px-4 pb-4">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface2">
            <div
              className="h-full rounded-full bg-accent transition-all duration-700"
              style={{ width: `${Math.max(progress, 3)}%` }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] text-muted">
            <span>{netError ? <span className="text-warn">{netError} — retrying…</span> : `${progress}%`}</span>
            <span className="tabular-nums">{progress}%</span>
          </div>
          {task?.generation_activity?.phase && (
            <div className="mt-1 text-[11px] text-muted">
              {task.generation_activity.provider
                ? `${task.generation_activity.provider}: `
                : ""}
              {task.generation_activity.phase}
            </div>
          )}
        </div>
      )}

      {phase === "failed" && (
        <div className="mx-4 mb-4 rounded-lg border border-err/25 bg-err/5 px-3 py-2.5">
          <div className="text-[12px] leading-relaxed text-err/90">
            {task?.error ?? "Unknown engine error"}
          </div>
          <div className="mt-1 flex items-center gap-3 text-[11px] text-muted">
            <span>
              {(() => {
                const hint = describeTaskError(task?.error ?? "", task?.failed_stage, task?.material ?? null);
                return (
                  <>
                    {hint.message}{" "}
                    {hint.action && (
                      <a href={hint.action.href} className="underline">
                        {hint.action.label} →
                      </a>
                    )}
                  </>
                );
              })()}
            </span>
            <a
              href={`/?edit=${taskId}`}
              title="Open this task's script and terms in the co-pilot — fix and re-render"
              className="text-accent underline transition-opacity hover:opacity-80"
            >
              ✎ Edit & re-render
            </a>
          </div>
        </div>
      )}

      {phase === "lost" && (
        <div className="mx-4 mb-4 rounded-lg border border-warn/25 bg-warn/5 px-3 py-2.5 text-[12px] text-warn/90">
          The engine restarted while this task was running (in-memory task state).
          The video may still exist on disk in <code className="text-[11px]">engine/storage/tasks/{taskId}</code> — resubmit to regenerate.
        </div>
      )}

      {phase === "done" && videoUrl && (
        <div className="mx-4 mb-4">
          <div className="relative flex justify-center overflow-hidden rounded-lg bg-black/60">
            <video
              src={videoUrl}
              controls
              autoPlay={autoOpen}
              className={`max-h-[60vh] ${aspect === "9:16" ? "w-auto" : "w-full"}`}
            />
          </div>
          {videos.length > 1 && (
            <div className="mt-2 flex gap-1.5">
              {videos.map((_, i) => (
                <button
                  key={i}
                  onClick={() => setActiveVideo(i)}
                  className={`rounded-md px-2.5 py-1 text-[11px] transition-colors ${
                    i === activeVideo
                      ? "bg-accent text-white"
                      : "bg-surface2 text-muted hover:text-text"
                  }`}
                >
                  #{i + 1}
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 flex items-center gap-2">
            <a
              href={mpt.downloadUrl(videos[activeVideo])}
              className="inline-flex items-center gap-1.5 rounded-lg bg-surface2 px-3.5 py-2 text-[13px] font-medium transition-colors hover:border-border-strong border border-border"
            >
              ↓ Download MP4
            </a>
            <a
              href={`/?edit=${taskId}`}
              title="Open this task's script and terms in the co-pilot — tweak and re-render"
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[12px] font-medium text-accent transition-opacity hover:opacity-80"
            >
              ✎ Edit & re-render
            </a>
            {videos.length > 1 && (
              <span className="text-[11px] text-muted">{videos.length} videos generated</span>
            )}
          </div>
          {/* social metadata */}
          {!social && script && (
            <button
              onClick={loadSocial}
              disabled={socialLoading}
              className="mt-2 text-[12px] text-accent transition-opacity hover:opacity-80 disabled:opacity-50"
            >
              {socialLoading ? "Generating…" : "✦ Generate title & hashtags"}
            </button>
          )}
          {socialError && !social && (
            <p className="mt-1 text-[11px] text-warn">
              title generation failed: {socialError}{" "}
              <button onClick={loadSocial} className="underline">
                retry
              </button>
            </p>
          )}
          {social && (
            <div className="fade-up mt-3 space-y-2 rounded-lg border border-border bg-surface2 p-3">
              {Object.entries(social).map(([k, v]) => (
                <div key={k}>
                  <div className="text-[10px] uppercase tracking-wide text-muted">{k}</div>
                  <div className="mt-0.5 flex items-start gap-2">
                    <div className="flex-1 text-[12px] leading-relaxed">
                      {Array.isArray(v) ? v.join(" ") : v}
                    </div>
                    <button
                      onClick={() =>
                        navigator.clipboard.writeText(Array.isArray(v) ? v.join(" ") : String(v))
                      }
                      className="shrink-0 text-[11px] text-muted transition-colors hover:text-text"
                    >
                      copy
                    </button>
                  </div>
                </div>
              ))}
              {socialWarnings.length > 0 && (
                <div className="mt-1 rounded-md border border-warn/25 bg-warn/5 px-2 py-1.5 text-[11px] text-warn/90">
                  {socialWarnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}
          {/* Upload declaration checklist — every item is a YouTube policy
              surface this pipeline touches. Always visible once rendered. */}
          <details className="mt-3 rounded-lg border border-border bg-surface2 px-3 py-2">
            <summary className="cursor-pointer text-[12px] font-medium text-muted">
              Before you upload — declaration checklist
            </summary>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-muted">
              {UPLOAD_CHECKLIST.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </details>
        </div>
      )}
      {phase === "running" && <Spinner className="mx-4 mb-4 text-accent" />}
    </div>
  );
}