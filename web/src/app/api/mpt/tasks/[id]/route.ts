import { NextRequest, NextResponse } from "next/server";
import { mpt, TaskState, type TaskStatus } from "@/lib/mpt";
import { readEngineConfig, sourceKeyField, sourceKeyStatus } from "@/lib/config";
import { probeIdeas, type ProbeAspect, type ProbeSource } from "@/lib/footage";
import { readTaskIndex } from "@/lib/tasksIndex";
import { logActivity } from "@/lib/activity";
import { FOOTAGE_PROBE_TERMS_CAP } from "@/lib/constants";

export const dynamic = "force-dynamic";

/**
 * The engine reports "failed to download video materials from <source>" for
 * key missing (stale in-memory config), key rejected AND 0 usable clips —
 * indistinguishable from the error string alone. The proxy enriches failed
 * materials tasks with (a) the source's config key status and (b) a live
 * verification probe (1 free stock-API call with the configured key on the
 * task's own term) so the UI can tell all three apart. No lying hints.
 */
/** Failed tasks already verified this process — the probe runs once per
 *  task, never on every 2s poll. */
const verifiedTasks = new Set<string>();

async function enrichMaterialFailure(
  taskId: string,
  r: { data?: TaskStatus },
): Promise<void> {
  const data = r.data;
  if (data?.state !== TaskState.FAILED || data?.failed_stage !== "materials") return;
  const match = /failed to download video materials from (pexels|pixabay|coverr)/i.exec(
    data.error ?? "",
  );
  if (!match) return;
  const source = match[1].toLowerCase();
  const status = await sourceKeyStatus(source);

  // Live verification — only for keyed sources (a missing key is already
  // unambiguous) and only once per task per process.
  let live: "ok" | "empty" | "failed" | undefined;
  let usableCount = 0;
  let termsProbed = 0;
  if (status.keyPresent && !verifiedTasks.has(taskId)) {
    verifiedTasks.add(taskId);
    const started = Date.now();
    try {
      const cfg = await readEngineConfig();
      const apiKey = (cfg[sourceKeyField(source) as keyof typeof cfg] as string | undefined)
        ?.split(",")[0]
        ?.trim() ?? "";
      const entry = (await readTaskIndex())[taskId];
      const aspect = (["9:16", "16:9", "1:1"].includes(entry?.aspect ?? "")
        ? entry?.aspect
        : "9:16") as ProbeAspect;
      // ALL the task's terms, not just the first: the verify verdict must
      // mirror the preflight's own semantics (usable > 0). The live case:
      // verifying only terms[0] — which happened to be an empty term —
      // produced "0 vertical clips found" when other terms had footage, and
      // the hint blamed the catalog instead of the stale engine config.
      const terms = (entry?.terms ?? [])
        .map((t) => String(t).trim())
        .filter(Boolean)
        .slice(0, FOOTAGE_PROBE_TERMS_CAP);
      const term = terms[0] || (entry?.subject || "").trim().slice(0, 60);
      const verifyTerms = terms.length > 0 ? terms : [term];
      if (apiKey && term) {
        const { probes, failures } = await probeIdeas(
          verifyTerms,
          source as ProbeSource,
          apiKey,
          aspect,
        );
        const usable = verifyTerms.filter((t) => (probes.get(t)?.clips ?? 0) > 0).length;
        const probed = verifyTerms.filter((t) => probes.has(t)).length;
        usableCount = usable;
        termsProbed = probed;
        live =
          probed === 0
            ? failures.length > 0
              ? "failed"
              : undefined
            : usable > 0
              ? "ok"
              : "empty";
      }
    } catch {
      live = "failed";
    }
    await logActivity({
      kind: "probe",
      input: `verify:${taskId.slice(0, 8)}`,
      ok: live !== "failed",
      ms: Date.now() - started,
      ...(live === "failed" ? { error: "live verification probe failed" } : {}),
      meta: {
        source,
        verify: live ?? "skipped",
        terms_probed: termsProbed,
        ...(live !== undefined ? { usable_terms: usableCount } : {}),
      },
    });
  }

  data.material = {
    source,
    sourceKeyed: status.keyPresent,
    alternative: status.alternative,
    ...(live ? { live } : {}),
  };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const r = await mpt.getTask(id);
    await enrichMaterialFailure(id, r as { data?: TaskStatus });
    return NextResponse.json(r);
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    // Engine lost the task (restart with in-memory state) → 410 tells the UI
    // to stop polling and show a "record lost" state instead of a spinner.
    if (/404|not found/i.test(message)) {
      return NextResponse.json({ error: "task not found" }, { status: 410 });
    }
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    await mpt.deleteTask(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "engine request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
