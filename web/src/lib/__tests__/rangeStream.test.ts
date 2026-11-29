import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseByteRange, streamFileWithRanges } from "../rangeStream";

let dir = "";
let filePath = "";

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "range-fixture-"));
  filePath = path.join(dir, "clip.mp4");
  // 16 bytes of distinct content.
  await writeFile(filePath, "0123456789abcdef");
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("parseByteRange (RFC 7233)", () => {
  it("parses normal and suffix ranges", () => {
    expect(parseByteRange("bytes=0-3", 16)).toEqual({ start: 0, end: 3 });
    expect(parseByteRange("bytes=2-", 16)).toEqual({ start: 2, end: 15 });
    expect(parseByteRange("bytes=-4", 16)).toEqual({ start: 12, end: 15 });
    expect(parseByteRange("bytes=10-999", 16)).toEqual({ start: 10, end: 15 }); // clamped
  });

  it("returns null when no header was sent", () => {
    expect(parseByteRange(null, 16)).toBeNull();
    expect(parseByteRange("", 16)).toBeNull();
  });

  it("marks malformed and unsatisfiable ranges invalid (→ 416)", () => {
    expect(parseByteRange("bytes=16-", 16)).toBe("invalid"); // start ≥ size
    expect(parseByteRange("bytes=-0", 16)).toBe("invalid");
    expect(parseByteRange("chunk=1-2", 16)).toBe("invalid");
  });
});

describe("streamFileWithRanges", () => {
  it("serves the full file (200) without a Range header", async () => {
    const { response, rangeEnd } = await streamFileWithRanges({
      filePath, contentType: "video/mp4", rangeHeader: null,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("16");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await response.text()).toBe("0123456789abcdef");
    expect(rangeEnd).toBe(15);
  });

  it("serves 206 with Content-Range for a byte range", async () => {
    const { response } = await streamFileWithRanges({
      filePath, contentType: "video/mp4", rangeHeader: "bytes=2-5",
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 2-5/16");
    expect(response.headers.get("Content-Length")).toBe("4");
    expect(await response.text()).toBe("2345");
  });

  it("answers 416 with bytes */size for unsatisfiable ranges", async () => {
    const { response } = await streamFileWithRanges({
      filePath, contentType: "video/mp4", rangeHeader: "bytes=99-",
    });
    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe("bytes */16");
  });
});
