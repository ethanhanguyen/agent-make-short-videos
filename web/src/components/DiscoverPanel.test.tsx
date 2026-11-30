import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { DiscoverPanel } from "./DiscoverPanel";
import type { ScoredIdea } from "@/lib/discovery";
import type { StoredResults } from "./DiscoverPanel";
const idea = (over: Partial<ScoredIdea> = {}): ScoredIdea => ({
  idea: {
    subject: "DeepSeek V4: 90% of quality for less?",
    keyword: "deepseek v4 pricing",
    angle: "Cost-per-task breakdown",
    heat: "price cut this week",
    sources: ["DeepSeek V4 price cut"],
  },
  rank: 1,
  score: 80,
  breakdown: { demand: 0.5, freshness: 1, specificity: 1 },
  evidence: {
    news: ["DeepSeek V4 price cut"],
    queries: ["deepseek v4 pricing"],
    newestNewsAgeDays: 1,
  },
  footage: "ok",
  footageClips: 12,
  footageAlt: null,
  covered: false,
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

afterEach(cleanup);

describe("DiscoverPanel", () => {
  it("shows the Serper-missing alert with a settings fix link", () => {
    render(<DiscoverPanel serperOk={false} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    expect(screen.getByText(/Serper API key/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Fix in Settings/ })).toHaveAttribute(
      "href",
      "/settings",
    );
  });

  it("renders ranked cards with score, keyword, footage and covered badges", () => {
    // Seed via localStorage hydration path (the mount effect reads it).
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({
        ideas: [idea(), idea({ rank: 2, score: 30, footage: "empty", covered: true })],
        degraded: [],
        asOf: "2026-11-28T12:00:00Z",
      }),
    );
    render(<DiscoverPanel serperOk={true} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    expect(screen.getAllByText("DeepSeek V4: 90% of quality for less?").length).toBeGreaterThan(0);
    expect(screen.getAllByText("deepseek v4 pricing").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/stock clips/).length).toBeGreaterThan(0);
    expect(screen.getByText("already made")).toBeInTheDocument();
    expect(screen.getByText(/search signals as of/)).toBeInTheDocument();
  });

  it("renders the ranked list inside a scrollable container", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({
        ideas: [idea(), idea({ rank: 2, score: 30 }), idea({ rank: 3, score: 20 })],
        degraded: [],
        asOf: "2026-11-28T12:00:00Z",
      }),
    );
    render(<DiscoverPanel serperOk={true} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    const list = screen.getByRole("list", { name: "Ranked topic ideas" });
    expect(list).toHaveClass("overflow-y-auto");
    expect(list.style.maxHeight).not.toBe("");
  });

  it("expands full evidence (no clamped text) and shows score breakdown", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({ ideas: [idea()], degraded: [], asOf: "" }),
    );
    render(<DiscoverPanel serperOk={true} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    const toggle = screen.getByRole("button", { name: /Evidence/ });
    expect(screen.queryByText("Cost-per-task breakdown")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByText("Cost-per-task breakdown")).toBeInTheDocument();
    expect(screen.getByText("price cut this week")).toBeInTheDocument();
    expect(screen.getByText(/demand 50 · freshness 100 · specificity 100/)).toBeInTheDocument();
    expect(screen.getByText("DeepSeek V4 price cut")).toBeInTheDocument();
  });

  it("shows the idea's content-shape badge when the discovery run typed it", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({
        ideas: [idea({ idea: { ...idea().idea, type: "ranking" } })],
        degraded: [],
        asOf: "",
      }),
    );
    render(<DiscoverPanel serperOk={true} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    expect(screen.getByText("ranking")).toBeInTheDocument();
  });

  it("applies via onApply with the scored idea", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({ ideas: [idea()], degraded: [], asOf: "" }),
    );
    const onApply = vi.fn();
    render(<DiscoverPanel
        serperOk={true}
        appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={onApply}
      />);
    fireEvent.click(screen.getByText("Use this topic →"));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].idea.keyword).toBe("deepseek v4 pricing");
  });

  it("highlights the applied card and shows degraded-signal warnings", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({
        ideas: [idea()],
        degraded: ["news", "footage"],
        asOf: "",
      }),
    );
    render(
      <DiscoverPanel serperOk={true} appliedKeyword="deepseek v4 pricing"
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />,
    );
    expect(screen.getByText("Applied")).toBeInTheDocument();
    expect(screen.getByText(/Partial signals: news headlines, footage probe/)).toBeInTheDocument();
  });

  it("shows the empty state when a run returned nothing", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({ ideas: [], degraded: [], asOf: "" }),
    );
    render(<DiscoverPanel serperOk={true} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    expect(screen.getByText(/No ideas surfaced/)).toBeInTheDocument();
  });

  it("shows the source-key-missing badge as a settings link when probing was skipped", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({
        ideas: [idea({ footage: "nokey" })],
        degraded: ["source_key"],
        asOf: "",
      }),
    );
    render(
      <DiscoverPanel
        serperOk={true}
        appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}}
      />,
    );
    const badge = screen.getByText("⚠ source key missing");
    expect(badge.closest("a")).toHaveAttribute("href", "/settings");
    expect(screen.getByText(/Partial signals: material source key unavailable/)).toBeInTheDocument();
  });

  it("runs discovery and persists the results for the next reload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ideas: [idea()],
          degraded: [],
          asOf: "2026-11-28T12:00:00Z",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <DiscoverPanel serperOk={true} appliedKeyword={null} source="pixabay" aspect="9:16" onApply={() => {}} />,
    );
    const input = screen.getByLabelText("Discovery niche");
    fireEvent.change(input, { target: { value: "ai tools" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText(/Use this topic/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][1]?.body).toContain('"source":"pixabay"'); // probe mirrors the form
    const stored = JSON.parse(localStorage.getItem("discover:last-v1") ?? "null") as StoredResults | null;
    expect(stored?.ideas).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("shows a named error when discovery fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Serper API key not configured" }), { status: 400 }),
      ),
    );
    render(
      <DiscoverPanel serperOk={true} appliedKeyword={null} source="pexels" aspect="9:16" onApply={() => {}} />,
    );
    fireEvent.change(screen.getByLabelText("Discovery niche"), { target: { value: "ai" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText(/Serper API key/)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("shows the AI-generated badge when the source is ofox", () => {
    localStorage.setItem(
      "discover:last-v1",
      JSON.stringify({ ideas: [idea({ footage: "gen" as never })], degraded: [], asOf: "" }),
    );
    render(
      <DiscoverPanel
        serperOk={true}
        appliedKeyword={null}
        source="ofox"
        aspect="9:16"
        onApply={() => {}}
      />,
    );
    expect(screen.getByText("✦ AI-generated")).toBeInTheDocument();
    expect(screen.queryByText(/stock clips/)).not.toBeInTheDocument();
  });

  it("discards corrupted localStorage state instead of crashing", () => {
    localStorage.setItem("discover:last-v1", "{not json");
    render(<DiscoverPanel serperOk={true} appliedKeyword={null}
        source="pexels"
        aspect="9:16"
        onApply={() => {}} />);
    expect(screen.queryByText(/Use this topic/)).not.toBeInTheDocument();
    expect(localStorage.getItem("discover:last-v1")).toBeNull();
  });
});
