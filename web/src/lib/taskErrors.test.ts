import { describe, expect, it } from "vitest";
import { describeTaskError } from "./taskErrors";

const ENGINE_ERROR = "failed to download video materials from coverr";

describe("describeTaskError", () => {
  it("keyed source: reports 0 clips + suggests the configured alternative", () => {
    const hint = describeTaskError(ENGINE_ERROR, "materials", {
      source: "coverr",
      sourceKeyed: true,
      alternative: "pixabay",
    });
    expect(hint.message).toContain("0 vertical clips found on Coverr");
    expect(hint.message).toContain("Switch the material source to Pixabay, which is configured");
    expect(hint.action).toBeUndefined(); // no settings fix — it's a catalog gap
  });

  it("keyed source without alternative: suggests broadening terms", () => {
    const hint = describeTaskError(ENGINE_ERROR, "materials", {
      source: "coverr",
      sourceKeyed: true,
      alternative: null,
    });
    expect(hint.message).toContain("broaden the footage terms");
  });

  it("keyless source: reports the missing key (live case: pexels, task 951e7036)", () => {
    const hint = describeTaskError(
      "failed to download video materials from pexels",
      "materials",
      { source: "pexels", sourceKeyed: false, alternative: "coverr" },
    );
    expect(hint.message).toContain("Pexels API key is missing or rejected");
    expect(hint.message).toContain("switch the material source to Coverr, which is configured");
    expect(hint.action).toEqual({ label: "Fix in Settings", href: "/settings" });
  });

  it("live probe ok: footage exists → stale engine config, restart fixes it", () => {
    // The web preflight reads config.toml live; the engine reads it at
    // startup. A key added after engine start passes preflight, then the
    // engine runs WITHOUT it and fails with the generic message — while a
    // live probe with the same key finds footage. Restart, not a new key.
    const hint = describeTaskError(
      "failed to download video materials from pexels",
      "materials",
      { source: "pexels", sourceKeyed: true, alternative: null, live: "ok" },
    );
    expect(hint.message).toContain("Live check found Pexels footage");
    expect(hint.message).toContain("engine reads its config at startup");
    expect(hint.message).toContain("Restart, then resubmit");
  });

  it("live probe failed: key rejected or provider unreachable", () => {
    const hint = describeTaskError(
      "failed to download video materials from pixabay",
      "materials",
      { source: "pixabay", sourceKeyed: true, alternative: "coverr", live: "failed" },
    );
    expect(hint.message).toContain("rejected the configured API key or was unreachable");
    expect(hint.message).toContain("Replace the key in Settings");
    expect(hint.action).toEqual({ label: "Fix in Settings", href: "/settings" });
  });

  it("derives the source from the error when no enrichment is attached", () => {
    // Older tasks / proxy down → neutral wording that is TRUE for both causes
    // (the engine uses one error string for "key missing" and "0 results").
    const hint = describeTaskError("failed to download video materials from PIXABAY", "materials");
    expect(hint.message).toContain("no usable footage on Pixabay");
    expect(hint.message).toContain("Check the Pixabay API key");
    expect(hint.action).toEqual({ label: "Fix in Settings", href: "/settings" });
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
