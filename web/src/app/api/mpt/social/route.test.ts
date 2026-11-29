import { beforeEach, describe, expect, it, vi } from "vitest";

// Social route = engine metadata + the hook↔title consistency lint. The lint
// is the deceptive-practices guard: a title the script never delivers must
// surface as a warning next to the metadata it questions.

vi.mock("@/lib/mpt", () => ({
  mpt: {
    socialMetadata: vi.fn(),
  },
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
