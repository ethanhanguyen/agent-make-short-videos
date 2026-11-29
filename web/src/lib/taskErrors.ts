// Task-failure message mapping: engine errors are terse ("failed to download
// video materials from pexels") — this turns the common ones into a named fix
// path instead of a generic "check settings" shrug. Pure, so it's testable.

import { SOURCE_LABELS } from "./constants";

export interface TaskErrorHint {
  message: string;
  action?: { label: string; href: string };
}

const MATERIALS_SOURCE_PATTERN =
  /failed to download video materials from (pexels|pixabay|coverr)/i;

/** Map a failed task's engine error to a human hint with a fix action. */
export function describeTaskError(
  error: string,
  failedStage?: string | null,
): TaskErrorHint {
  const sourceMatch = error.match(MATERIALS_SOURCE_PATTERN);
  if (sourceMatch) {
    const source = sourceMatch[1].toLowerCase();
    const label = SOURCE_LABELS[source] ?? source;
    return {
      message: `The task searched ${label} but the ${label} API key is missing or rejected. Add a ${label} key in Settings`,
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
