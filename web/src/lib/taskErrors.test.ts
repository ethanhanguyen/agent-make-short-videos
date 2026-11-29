import { describe, expect, it } from "vitest";
import { describeTaskError } from "./taskErrors";

describe("describeTaskError", () => {
  it("maps a pexels materials failure to a named key fix", () => {
    const hint = describeTaskError(
      "failed to download video materials from pexels",
      "materials",
    );
    expect(hint.message).toContain("Pexels API key");
    expect(hint.action).toEqual({ label: "Fix in Settings", href: "/settings" });
  });

  it("maps the other stock sources case-insensitively", () => {
    expect(
      describeTaskError("failed to download video materials from Coverr", "materials").message,
    ).toContain("Coverr API key");
    expect(
      describeTaskError("failed to download video materials from PIXABAY", "materials").message,
    ).toContain("Pixabay API key");
  });

  it("maps voiceover failures to a resubmit hint", () => {
    const hint = describeTaskError("edge tts crashed", "voiceover");
    expect(hint.message).toContain("transient");
    expect(hint.action).toBeUndefined();
  });

  it("falls back to the generic settings hint for unknown errors", () => {
    const hint = describeTaskError("ffmpeg stall", "rendering");
    expect(hint.message).toContain("Check Settings");
    expect(hint.action).toBeUndefined();
  });

  it("handles a missing error string", () => {
    expect(describeTaskError("", "materials").message).toContain("Check Settings");
  });
});
