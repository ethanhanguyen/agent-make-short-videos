// Local-material path-guard tests. ENGINE_DIR is pointed at a temp fixture so
// the module under test resolves engine/storage/local_videos there.

import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let fixtureDir = "";
let mod: typeof import("../localMaterials");

beforeAll(async () => {
  fixtureDir = await mkdtemp(path.join(os.tmpdir(), "mpt-fixture-"));
  process.env.ENGINE_DIR = fixtureDir;
  // Modules cache ENGINE_DIR at import time — import after the env is set.
  mod = await import("../localMaterials");
  await mkdir(path.join(fixtureDir, "storage", "local_videos"), { recursive: true });
  await writeFile(path.join(fixtureDir, "storage", "local_videos", "abc123.mp4"), "x");
});

afterAll(async () => {
  await rm(fixtureDir, { recursive: true, force: true });
});

describe("safeMaterialFilename", () => {
  it("accepts plain stored filenames (uuid + extension)", () => {
    expect(mod.safeMaterialFilename("abc123.mp4")).toBe("abc123.mp4");
    expect(mod.safeMaterialFilename("abc%20123.webm")).toBe("abc 123.webm"); // decoded once
  });

  it("rejects traversal, nested paths, dotfiles and extension-less names", () => {
    expect(mod.safeMaterialFilename("../secret.mp4")).toBeNull();
    expect(mod.safeMaterialFilename("a/b.mp4")).toBeNull();
    expect(mod.safeMaterialFilename("..%2Fsecret.mp4")).toBeNull();
    expect(mod.safeMaterialFilename(".hidden")).toBeNull();
    expect(mod.safeMaterialFilename("noext")).toBeNull();
    expect(mod.safeMaterialFilename("")).toBeNull();
  });
});

describe("deleteLocalMaterial", () => {
  it("deletes a file inside the storage dir", async () => {
    const result = await mod.deleteLocalMaterial("abc123.mp4");
    expect(result).toEqual({ ok: true, file: "abc123.mp4" });
    await expect(stat(path.join(fixtureDir, "storage", "local_videos", "abc123.mp4"))).rejects.toThrow();
  });

  it("reports not_found for missing files and unsafe for traversal", async () => {
    expect(await mod.deleteLocalMaterial("ghost.mp4")).toEqual({ ok: false, reason: "not_found" });
    expect(await mod.deleteLocalMaterial("../escape.mp4")).toEqual({ ok: false, reason: "unsafe" });
  });
});
