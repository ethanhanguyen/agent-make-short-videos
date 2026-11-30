import { beforeEach, describe, expect, it, vi } from "vitest";

// Social route = engine metadata + the hook↔title consistency lint. The lint
// is the deceptive-practices guard: a title the script never delivers must
// surface as a warning next to the metadata it questions.

vi.mock("@/lib/mpt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mpt")>()),
  mpt: {
    socialMetadata: vi.fn(),
  },
}));
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  readWebUiSettings: vi.fn().mockResolvedValue({ serper_api_key: "", social_platform: "youtube_shorts" }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/costServer", () => ({
  readPricing: vi.fn().mockResolvedValue({ llm_per_1m_tokens: { default: { input: 0, output: 0 } } }),
  record: vi.fn().mockResolvedValue(undefined),
}));

import { POST } from "./route";
import { mpt } from "@/lib/mpt";

const socialMetadata = vi.mocked(mpt.socialMetadata);

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/mpt/social", {
    method: "POST",
    body: JSON.stringify(body),
  }) as never;
}

beforeEach(() => {
  socialMetadata.mockReset();
});

describe("social route", () => {
  it("rejects a missing subject with 400", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(socialMetadata).not.toHaveBeenCalled();
  });

  it("passes the engine payload through and clamps inputs", async () => {
    socialMetadata.mockResolvedValue({
      data: { title: "The Titanic", caption: "c", hashtags: ["#a"] },
    });
    const res = await POST(req({
      video_subject: "s".repeat(600),
      video_script: "x".repeat(9000),
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.title).toBe("The Titanic");
    expect(socialMetadata.mock.calls[0][0].video_subject).toHaveLength(500);
    expect(socialMetadata.mock.calls[0][0].video_script).toHaveLength(8000);
  });

  it("appends hook-consistency warnings when the title breaks the script's promise", async () => {
    socialMetadata.mockResolvedValue({
      data: { title: "The 1943 raid that changed everything", caption: "", hashtags: [] },
    });
    const res = await POST(req({
      video_subject: "t",
      video_script: "The raid started at dawn. Nobody expected what came next.",
    }));
    const json = await res.json();
    expect(json.warnings.length).toBeGreaterThan(0);
    expect(json.warnings[0]).toContain("1943");
  });

  it("returns no warnings when the hook delivers the title", async () => {
    socialMetadata.mockResolvedValue({
      data: { title: "How the Titanic Sank in 1912", caption: "", hashtags: [] },
    });
    const res = await POST(req({
      video_subject: "t",
      video_script: "In 1912, the Titanic hit an iceberg and sank in three hours.",
    }));
    const json = await res.json();
    expect(json.warnings).toEqual([]);
  });

  it("maps engine failures to 502", async () => {
    socialMetadata.mockRejectedValue(new Error("engine down"));
    const res = await POST(req({ video_subject: "t" }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("engine down");
  });
});

// ── Platform resolution + activity trail ────────────────────────────────────

describe("social route platform + logging", () => {
  it("uses the settings platform when the request doesn't name one", async () => {
    socialMetadata.mockResolvedValue({ data: { title: "t", caption: "c", hashtags: [] } });
    await POST(req({ video_subject: "t", video_script: "s" }));
    expect(socialMetadata.mock.calls[0][0].platform).toBe("youtube_shorts");
  });

  it("an explicit request platform overrides the settings default; an invalid one falls back", async () => {
    socialMetadata.mockResolvedValue({ data: { title: "t", caption: "c", hashtags: [] } });
    await POST(req({ video_subject: "t", video_script: "s", platform: "instagram_reels" }));
    expect(socialMetadata.mock.calls[0][0].platform).toBe("instagram_reels");
    await POST(req({ video_subject: "t", video_script: "s", platform: "myspace" }));
    expect(socialMetadata.mock.calls[1][0].platform).toBe("youtube_shorts");
  });

  it("logs success with the platform + lint outcome (this route used to log nothing)", async () => {
    const { logActivity } = await import("@/lib/activity");
    socialMetadata.mockResolvedValue({
      data: { title: "How the Titanic Sank in 1912", caption: "c", hashtags: ["#a"] },
    });
    await POST(req({ video_subject: "t", video_script: "In 1912, the Titanic hit an iceberg and sank." }));
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "social",
        ok: true,
        meta: expect.objectContaining({ platform: "youtube_shorts", lint_warnings: 0, hashtags: 1 }),
      }),
    );
  });

  it("logs failures too", async () => {
    const { logActivity } = await import("@/lib/activity");
    socialMetadata.mockRejectedValue(new Error("engine down"));
    await POST(req({ video_subject: "t" }));
    expect(vi.mocked(logActivity)).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "social", ok: false, error: "engine down" }),
    );
  });
});
