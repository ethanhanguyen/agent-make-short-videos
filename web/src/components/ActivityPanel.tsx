"use client";

// Flow-status panel: recent helper-call activity (discover / enhance / script /
// terms / generate) plus a tail of the engine log, so diagnosis doesn't need
// a terminal.

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Spinner } from "./ui";

interface ActivityEntry {
  ts: number;
  kind: string;
  input?: string;
  ok: boolean;
  ms: number;
  error?: string;
  meta?: Record<string, string | number>;
}

const KIND_LABEL: Record<string, string> = {
  discover: "Discover",
  probe: "Footage probe",
  enhance: "Improve topic",
  script: "Script",
  terms: "Footage terms",
  generate: "Generate",
  engine: "Engine",
  preview: "Voice preview",
  flow: "Flow",
};

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export function ActivityPanel() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"activity" | "engine">("activity");
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [engineLines, setEngineLines] = useState<string[] | null>(null);
  const [engineErr, setEngineErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (which: "activity" | "engine") => {
    setLoading(true);
    try {
      if (which === "activity") {
        const r = await fetch("/api/mpt/activity", { cache: "no-store" });
        const j = await r.json();
        setEntries(j.entries ?? []);
      } else {
        setEngineErr(null);
        const r = await fetch("/api/mpt/engine-logs", { cache: "no-store" });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}) as { error?: string });
          setEngineErr(j.error ?? "engine log unavailable");
          setEngineLines(null);
        } else {
          const j = await r.json();
          setEngineLines(j.lines ?? []);
        }
      }
    } catch {
      if (which === "activity") setEntries([]);
      else setEngineErr("network error");
    } finally {
      setLoading(false);
    }
  }, []);

  // Refresh whenever the panel opens (and when switching tabs while open).
  useEffect(() => {
    if (open) load(tab);
  }, [open, tab, load]);

  const failureCount = entries?.filter((e) => !e.ok).length ?? 0;

  return (
    <div className="rounded-xl border border-border bg-surface">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:bg-surface2"
      >
        <span className="flex items-center gap-2 text-[13px] font-medium">
          Flow status
          {entries && entries.length > 0 && (
            <Badge tone={failureCount > 0 ? "warn" : "neutral"}>
              {entries.length} recent{failureCount > 0 ? ` · ${failureCount} failed` : ""}
            </Badge>
          )}
        </span>
        <span className={`text-muted transition-transform duration-200 ${open ? "rotate-90" : ""}`}>
          ›
        </span>
      </button>

      {open && (
        <div className="border-t border-border px-4 py-3">
          <div className="mb-3 flex items-center gap-2">
            {(["activity", "engine"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  tab === t
                    ? "bg-accent/15 text-accent"
                    : "text-muted hover:bg-surface2 hover:text-text"
                }`}
              >
                {t === "activity" ? "Recent activity" : "Engine log"}
              </button>
            ))}
            <Button variant="ghost" className="ml-auto px-2 py-1 text-[11px]" onClick={() => load(tab)} disabled={loading}>
              {loading ? <Spinner /> : "↻"} Refresh
            </Button>
          </div>

          {tab === "activity" && (
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {entries && entries.length === 0 && (
                <div className="py-6 text-center text-[12px] text-muted">
                  No helper activity yet — Discover, Improve topic, Script and
                  Generate calls will appear here.
                </div>
              )}
              {entries?.map((e, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2.5 rounded-lg bg-surface2 px-3 py-1.5 text-[12px]"
                >
                  <span className={e.ok ? "text-ok" : "text-err"}>{e.ok ? "✓" : "✕"}</span>
                  <span className="w-28 shrink-0 whitespace-nowrap font-medium">{KIND_LABEL[e.kind] ?? e.kind}</span>
                  <span className="min-w-0 flex-1 truncate text-muted" title={e.error ?? e.input}>
                    {e.error ? <span className="text-err">{e.error}</span> : e.input || "—"}
                  </span>
                  <span className="shrink-0 text-faint">{fmtMs(e.ms)}</span>
                  <span className="shrink-0 text-faint">{fmtTime(e.ts)}</span>
                </div>
              ))}
            </div>
          )}

          {tab === "engine" && (
            <div className="max-h-72 overflow-y-auto rounded-lg bg-black/40 p-3 font-mono text-[11px] leading-relaxed">
              {engineErr && <div className="text-warn">{engineErr}</div>}
              {engineLines && engineLines.length === 0 && (
                <div className="text-muted">Log is empty.</div>
              )}
              {engineLines?.map((l, i) => (
                <div key={i} className="whitespace-pre-wrap break-all text-muted">
                  {l}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}