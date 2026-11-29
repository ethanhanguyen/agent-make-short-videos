// Task-failure message mapping: engine errors are terse ("failed to download
// video materials from pexels") and — critically — the engine uses the SAME
// string for "API key missing (stale in-memory config)", "key rejected" and
// "0 usable clips found". This module turns the error plus the proxy's
// enrichment (config key status + live verification probe) into a truthful,
// actionable hint. Pure, so it's fully testable.

import { ENGINE_RESTART_NOTE, SOURCE_LABELS } from "./constants";

export interface TaskErrorHint {
  message: string;
  action?: { label: string; href: string };
}

/** Material-source context the task proxy attaches to failed materials
 *  tasks (tasks/[id] route). */
export interface MaterialFailure {
  source: string;
  sourceKeyed: boolean;
  alternative?: string | null;
  /** Outcome of the live verification probe run at failure time (1 free
   *  stock-API call, once per failed task): "ok" = footage exists for the
   *  terms → the engine's in-memory config predates the key (restart fixes
   *  it); "empty" = keyed + genuinely no clips; "failed" = the provider
   *  rejected/unreachable with this key; undefined = probe not run. */
  live?: "ok" | "empty" | "failed";
}

const MATERIALS_SOURCE_PATTERN =
  /failed to download video materials from (pexels|pixabay|coverr)/i;

/** Map a failed task's engine error to a human hint with a fix action. */
export function describeTaskError(
  error: string,
  failedStage?: string | null,
  material?: MaterialFailure | null,
): TaskErrorHint {
  const source = material?.source ?? MATERIALS_SOURCE_PATTERN.exec(error)?.[1]?.toLowerCase();
  if (source) {
    const label = SOURCE_LABELS[source] ?? source;
    if (material?.sourceKeyed && material.live === "ok") {
      // Footage exists and the key in config.toml works — the engine's
      // in-memory config predates the key. The engine reads its config at
      // startup only, so the fix is a restart, not a new key.
      return {
        message: `Live check found ${label} footage for this topic — the engine started before the key was configured (${ENGINE_RESTART_NOTE}). Restart, then resubmit.`,
        action: { label: "Fix in Settings", href: "/settings" },
      };
    }
    if (material?.sourceKeyed && material.live === "failed") {
      return {
        message: `${label} rejected the configured API key or was unreachable during a live check. Replace the key in Settings${ENGINE_RESTART_NOTE}`,
        action: { label: "Fix in Settings", href: "/settings" },
      };
    }
    if (material && !material.sourceKeyed) {
      // Key genuinely missing — named fix, plus a configured alternative.
      const alt = material.alternative
        ? `, or switch the material source to ${SOURCE_LABELS[material.alternative] ?? material.alternative}, which is configured`
        : "";
      return {
        message: `The task searched ${label} but the ${label} API key is missing or rejected. Add a ${label} key in Settings${alt}`,
        action: { label: "Fix in Settings", href: "/settings" },
      };
    }
    if (material?.sourceKeyed) {
      // Key present, probe verified empty → the source really returned
      // nothing usable. Live-verified case: Coverr's vertical catalog is
      // thin for niche terms.
      const alt = material.alternative
        ? ` Switch the material source to ${SOURCE_LABELS[material.alternative] ?? material.alternative}, which is configured`
        : " Switch the material source or broaden the footage terms.";
      return {
        message: `0 vertical clips found on ${label} for this topic's footage terms.${alt}`,
      };
    }
    // No enrichment attached (legacy state): a message true for ALL causes —
    // the engine uses one error string for key missing, key rejected and
    // 0 results.
    return {
      message: `The task found no usable footage on ${label}. Check the ${label} API key in Settings${ENGINE_RESTART_NOTE}`,
      action: { label: "Fix in Settings", href: "/settings" },
    };
  }
  if (failedStage === "voiceover") {
    return {
      message: "Voiceover synthesis failed — usually a transient TTS network error. Resubmit; custom audio upload is the escape hatch.",
    };
  }
  return { message: "Check Settings → the service badge for the failed stage, then resubmit." };
}
