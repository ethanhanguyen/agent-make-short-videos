import { beforeEach, describe, expect, it, vi } from "vitest";

// Config PUT: after writing config.toml the proxy must HOT-RELOAD the engine
// (the engine reads the file once at import — without the reload call, every
// freshly saved key stayed invisible until a manual restart, and tasks kept
// failing with "##### pixabay_api_keys is not set #####"). The response must
// say truthfully which of the two states applies.

vi.mock("@/lib/mpt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mpt")>()),
  mpt: {
    ...((await importOriginal<typeof import("@/lib/mpt")>() as { mpt: object }).mpt),
    reloadConfig: vi.fn().mockResolvedValue({ data: { reloaded: true, app_keys: 42 } }),
  },
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  writeEngineConfig: vi.fn().mockResolvedValue(undefined),
  readWebUiSettings: vi.fn().mockResolvedValue({ serper_api_key: "", persona: "", safety: {} }),
  writeWebUiSettings: vi.fn().mockResolvedValue({}),
}));

import { PUT } from "./route";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";
import { writeEngineConfig } from "@/lib/config";

const reloadMock = vi.mocked(mpt.reloadConfig);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/config", {
    method: "PUT",
    body: JSON.stringify(body),
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  reloadMock.mockResolvedValue({ data: { reloaded: true, app_keys: 42 } });
});

describe("PUT /api/mpt/config — engine hot-reload", () => {
  it("reloads the engine after a successful write and reports it applied", async () => {
    const res = await PUT(req({ pixabay_api_keys: "new-key" }));
    expect(res.status).toBe(200);
    expect(writeEngineConfig).toHaveBeenCalledWith({ pixabay_api_keys: "new-key" });
    expect(reloadMock).toHaveBeenCalledTimes(1);
    const json = (await res.json()) as { note: string; reloaded: boolean };
    expect(json.reloaded).toBe(true);
    expect(json.note).toContain("applied to the running engine");
    expect(json.note).not.toContain("./dev.sh");
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "config_reload", ok: true }),
    );
  });

  it("an unreachable engine keeps the restart note and logs the failure (never silent)", async () => {
    reloadMock.mockRejectedValueOnce(new Error("engine unreachable"));
    const res = await PUT(req({ pixabay_api_keys: "new-key" }));
    expect(res.status).toBe(200); // the WRITE succeeded; only the reload failed
    const json = (await res.json()) as { note: string; reloaded: boolean };
    expect(json.reloaded).toBe(false);
    expect(json.note).toContain("./dev.sh");
    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "config_reload",
        ok: false,
        error: "engine unreachable",
      }),
    );
  });
});
