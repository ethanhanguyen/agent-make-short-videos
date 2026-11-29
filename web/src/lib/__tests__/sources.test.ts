// Registry integrity tests. The engine set below is copied from the pinned
// engine tag (app/services/task.py:108 _SUPPORTED_VIDEO_SOURCES) — if an
// engine bump adds/removes sources, this test is the tripwire.

import { describe, expect, it } from "vitest";
import {
  MATERIAL_SOURCES,
  DEFAULT_VIDEO_SOURCE,
  getSource,
  isSupportedSource,
  sourceKeysConfigured,
} from "../sources";

const ENGINE_SUPPORTED_SOURCES = new Set([
  "pexels", "pixabay", "coverr", "aigei", "local", "wavespeed",
  "volcengine_seedance", "ofox", "metaso_minimax", "muapi", "useapi",
  "loomloom", "openai_image", "codex_image", "useapi_image", "infistar",
  "jalapeno",
]);

describe("MATERIAL_SOURCES registry", () => {
  it("has unique, non-empty ids", () => {
    const ids = MATERIAL_SOURCES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z_]+$/);
  });

  it("only exposes sources the engine actually supports", () => {
    for (const s of MATERIAL_SOURCES) {
      expect(ENGINE_SUPPORTED_SOURCES.has(s.id), `unknown engine source: ${s.id}`).toBe(true);
    }
  });

  it("keeps pexels the default and marks it free", () => {
    expect(DEFAULT_VIDEO_SOURCE).toBe("pexels");
    expect(getSource(DEFAULT_VIDEO_SOURCE)?.billable).toBe(false);
  });

  it("local needs no key; every stock/AI source names engine config keys", () => {
    for (const s of MATERIAL_SOURCES) {
      if (s.kind === "local") {
        expect(s.requiredKeys).toEqual([]);
      } else {
        expect(s.requiredKeys.length).toBeGreaterThan(0);
        for (const key of s.requiredKeys) expect(key).toMatch(/^(aigei|pexels|pixabay|coverr|wavespeed|volcengine_seedance|openai_image|muapi|ofox|metaso_minimax|useapi|infistar|jalapeno)(_(api_keys?|api_token|base_url|model|video_api_key|video_api_keys))$/);
      }
    }
  });

  it("array keys (rotation) end in _api_keys", () => {
    for (const s of MATERIAL_SOURCES) {
      for (const key of s.requiredKeys) {
        if (key.endsWith("_api_keys")) continue; // array — rotation
        expect(key.endsWith("_base_url") || key.endsWith("_model") || key.endsWith("_api_key") || key.endsWith("_api_token")).toBe(true);
      }
    }
  });

  it("billable sources are never free-stock ones", () => {
    for (const s of MATERIAL_SOURCES) {
      if (s.kind === "ai") expect(s.billable).toBe(true);
      if (s.kind === "stock" || s.kind === "local") expect(s.billable).toBe(false);
    }
  });
});

describe("isSupportedSource", () => {
  it("accepts registry ids and rejects arbitrary strings", () => {
    expect(isSupportedSource("pexels")).toBe(true);
    expect(isSupportedSource("local")).toBe(true);
    expect(isSupportedSource("codex_image")).toBe(false); // not exposed (OAuth)
    expect(isSupportedSource("../../etc")).toBe(false);
    expect(isSupportedSource("")).toBe(false);
  });
});

describe("sourceKeysConfigured", () => {
  it("is true when all required keys are non-empty", () => {
    expect(sourceKeysConfigured("pexels", { pexels_api_keys: "k1, k2" })).toBe(true);
    expect(sourceKeysConfigured("pexels", { pexels_api_keys: "" })).toBe(false);
    expect(sourceKeysConfigured("pexels", {})).toBe(false);
  });

  it("requires every key of multi-key sources", () => {
    expect(sourceKeysConfigured("openai_image", {
      openai_image_api_keys: "k",
      openai_image_base_url: "https://x",
      openai_image_model: "gpt-image-1",
    })).toBe(true);
    expect(sourceKeysConfigured("openai_image", {
      openai_image_api_keys: "k",
      openai_image_base_url: "https://x",
    })).toBe(false);
  });

  it("local is always configured", () => {
    expect(sourceKeysConfigured("local", {})).toBe(true);
  });

  it("unknown sources are never configured", () => {
    expect(sourceKeysConfigured("nonsense", { nonsense: "x" })).toBe(false);
  });
});
