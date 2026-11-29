// Task-failure message mapping: engine errors are terse ("failed to download
// video materials from pexels") and — critically — the engine uses the SAME
// string for "API key missing" and "0 usable clips found". This module turns
// the error plus the submit-time key status into a truthful, actionable hint.
// Pure, so it's fully testable.

import { SOURCE_LABELS } from "./constants";

export interface TaskErrorHint {
  message: string;
  action?: { label: string; href: string };
}

/** Material-source context the task proxy attaches to failed materials
 *  tasks (tasks/[id] route) — without it the two failure causes are
 *  indistinguishable from the error string alone. */
export interface MaterialFailure {
  source: string;
  sourceKeyed: boolean;
  alternative?: string | null;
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
      // Key present → the source really returned nothing usable. Live-verified
      // case: Coverr's vertical catalog is thin for niche terms.
      const alt = material.alternative
        ? ` Switch the material source to ${SOURCE_LABELS[material.alternative] ?? material.alternative}, which is configured`
        : " Switch the material source or broaden the footage terms.";
      return {
        message: `0 vertical clips found on ${label} for this topic's footage terms.${alt}`,
      };
    }
    // No enrichment attached (legacy state): a message true for BOTH causes —
    // the engine uses one error string for "key missing" and "0 results".
    return {
      message: `The task found no usable footage on ${label}. Check the ${label} API key in Settings`,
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
