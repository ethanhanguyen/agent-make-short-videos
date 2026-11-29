// Config read/write round-trip with a fixture config.toml. ENGINE_DIR is set
// before import because config.ts resolves its file paths at module load.

import { mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let fixtureDir = "";
let mod: typeof import("../config");

const BASE_CONFIG = `
llm_provider = "openai"

[app]
video_source = "pexels"
pexels_api_keys = ["k1", "k2"]
`;

beforeAll(async () => {
  fixtureDir = await mkdtemp(path.join(os.tmpdir(), "config-fixture-"));
  process.env.ENGINE_DIR = fixtureDir;
  await writeFile(path.join(fixtureDir, "config.toml"), BASE_CONFIG);
  mod = await import("../config");
});

afterAll(async () => {
  await rm(fixtureDir, { recursive: true, force: true });
});

describe("readEngineConfig with the source registry", () => {
  it("exposes every registry key via sourceKeys, arrays comma-joined", async () => {
    const view = await mod.readEngineConfig();
    expect(view.video_source).toBe("pexels");
    expect(view.sourceKeys.pexels_api_keys).toBe("k1, k2");
    // All registry keys present, missing ones empty — the settings form can
    // bind every field without null checks.
    for (const key of ["pixabay_api_keys", "coverr_api_keys", "wavespeed_api_keys", "volcengine_seedance_api_key"]) {
      expect(view.sourceKeys[key]).toBe("");
    }
  });
});

describe("writeEngineConfig round-trip", () => {
  it("writes array keys back as TOML arrays and preserves other values", async () => {
    await mod.writeEngineConfig({
      sourceKeys: { pexels_api_keys: "new1, new2", volcengine_seedance_api_key: "vk" },
      video_source: "volcengine_seedance",
    });
    const raw = await readFile(path.join(fixtureDir, "config.toml"), "utf8");
    expect(raw).toContain('volcengine_seedance_api_key = "vk"');
    expect(raw).toContain('"new1", "new2"'); // rotation array preserved as array
    const view = await mod.readEngineConfig();
    expect(view.video_source).toBe("volcengine_seedance");
    expect(view.sourceKeys.pexels_api_keys).toBe("new1, new2");
  });
});

describe("configBadges with the registry", () => {
  it("flags a source whose key is missing and passes local without a key", async () => {
    await mod.writeEngineConfig({ video_source: "volcengine_seedance", sourceKeys: { volcengine_seedance_api_key: "" } });
    let badges = await mod.configBadges();
    let sourceBadge = badges.find((b) => b.name === "Video material source");
    expect(sourceBadge?.ok).toBe(false);
    expect(sourceBadge?.hint).toMatch(/volcengine_seedance_api_key/);

    await mod.writeEngineConfig({ video_source: "local" });
    badges = await mod.configBadges();
    sourceBadge = badges.find((b) => b.name === "Video material source");
    expect(sourceBadge?.ok).toBe(true);
  });
});
