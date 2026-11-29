import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CreatePage from "./page";
import type { ScoredIdea } from "@/lib/discovery";

// Create-page topic-context flow: applying a discovery idea must carry the
// FULL chosen subject into the topic field, keep the evidence visible as a
// detachable card, survive a reload, and integrate with "Improve topic".

const idea = (over: Partial<ScoredIdea> = {}): ScoredIdea => ({
  idea: {
    subject: "How people use AI agents to handle annoying tasks and save real money",
    keyword: "ai agents save money",
    angle: "Real dollar savings breakdown",
    heat: "agent adoption spiking this month",
    sources: ["Agent adoption report"],
  },
  rank: 1,
  score: 83,
  breakdown: { demand: 0.5, freshness: 1, specificity: 1 },
  evidence: {
    news: ["Agent adoption report"],
    queries: ["ai agents save money"],
    newestNewsAgeDays: 2,
  },
  footage: "empty",
  footageClips: 0,
  footageAlt: null,
  covered: false,
  ...over,
});

const TOPIC_PLACEHOLDER = "e.g. How AI is changing everyday life";

function seedDiscoverResults(...ideas: ScoredIdea[]) {
  localStorage.setItem(
    "discover:last-v1",
    JSON.stringify({ ideas, degraded: [], asOf: "2026-11-28T12:00:00Z" }),
  );
}

async function renderPage() {
  render(<CreatePage />);
  // DiscoverPanel hydrates its seeded results on mount.
  await waitFor(() => {
    if (!screen.queryAllByText(/Use this topic/).length) throw new Error("no results yet");
  });
}

/** Render + apply the first discovery idea; returns the topic textarea. */
async function applyFirstIdea() {
  await renderPage();
  fireEvent.click(screen.getAllByRole("button", { name: "Use this topic →" })[0]);
  const textarea = screen.getByPlaceholderText(TOPIC_PLACEHOLDER) as HTMLTextAreaElement;
  expect(textarea.value).toBe(idea().idea.subject);
  return textarea;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
    if (url.includes("/api/mpt/enhance")) {
      return json({ subjects: ["Enhanced variant one"], terms: ["city timelapse"], hook: "A hook" });
    }
    if (url.includes("/api/mpt/health")) {
      return json({ engine: { ok: true, url: "x" }, config: [] });
    }
    // ledger / config / activity / engine-logs / tasks — empty shells.
    return json({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CreatePage topic context", () => {
  it("applies the full subject into the topic field and shows the evidence card", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();

    const card = screen.getByTestId("applied-idea");
    expect(card).toHaveTextContent("How people use AI agents to handle annoying tasks and save real money");
    expect(card).toHaveTextContent("angle: Real dollar savings breakdown");
    expect(card).toHaveTextContent("why now: agent adoption spiking this month");
    expect(card).toHaveTextContent("evidence: 1 news item");
    expect(card).toHaveTextContent("footage: 0 clips");
  });

  it("keeps the context card while edits still contain the subject", async () => {
    seedDiscoverResults(idea());
    const textarea = await applyFirstIdea();

    fireEvent.change(textarea, {
      target: { value: `${idea().idea.subject} (2026 update)` },
    });
    expect(screen.getByTestId("applied-idea")).toBeInTheDocument();
  });

  it("detaches the context card when the topic is rewritten without the subject", async () => {
    seedDiscoverResults(idea());
    const textarea = await applyFirstIdea();

    fireEvent.change(textarea, { target: { value: "Something completely different" } });
    expect(screen.queryByTestId("applied-idea")).toBeNull();
  });

  it("× detaches the context card but keeps the topic text", async () => {
    seedDiscoverResults(idea());
    const textarea = await applyFirstIdea();

    fireEvent.click(screen.getByRole("button", { name: "Detach discovery context" }));
    expect(screen.queryByTestId("applied-idea")).toBeNull();
    expect(textarea.value).toBe(idea().idea.subject);
  });

  it("hook insert prepends the subject to the script exactly once (idempotent)", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();

    const openCopilot = () =>
      fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    const openTopic = () =>
      fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    const scriptBox = () =>
      screen.getByPlaceholderText(/Empty = engine writes the script/) as HTMLTextAreaElement;

    // First insert: the hook (the applied subject) opens the script.
    fireEvent.click(screen.getByRole("button", { name: /insert as opening line/ }));

    openCopilot();
    expect(scriptBox().value).toBe(idea().idea.subject);

    // A different opening re-enables the insert — prepend happens on top.
    fireEvent.change(scriptBox(), { target: { value: "Some narration body." } });
    openTopic();
    fireEvent.click(screen.getByRole("button", { name: /insert as opening line/ }));
    openCopilot();
    expect(scriptBox().value).toBe(`${idea().idea.subject}\n\nSome narration body.`);

    // While the hook still opens the script, the insert is guarded off.
    openTopic();
    expect(screen.queryByRole("button", { name: /insert as opening line/ })).toBeNull();
    expect(screen.getByText("hook already in script")).toBeInTheDocument();

    // Non-destructive: inserting the hook never detaches the card.
    expect(screen.getByTestId("applied-idea")).toBeInTheDocument();
  });

  it("restores the topic and context card after a reload", async () => {
    localStorage.setItem(
      "create:topic-v1",
      JSON.stringify({ topic: idea().idea.subject, appliedIdea: idea() }),
    );
    seedDiscoverResults(idea());

    await renderPage();
    // Steps start collapsed to "discover" — open the topic step to verify.
    fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    const textarea = screen.getByPlaceholderText(TOPIC_PLACEHOLDER) as HTMLTextAreaElement;
    expect(textarea.value).toBe(idea().idea.subject);
    expect(screen.getByTestId("applied-idea")).toBeInTheDocument();
    // The restored text is the anchor: an edit that keeps it holds the card.
    fireEvent.change(textarea, { target: { value: `${idea().idea.subject}!` } });
    expect(screen.getByTestId("applied-idea")).toBeInTheDocument();
  });

  it("Improve topic stays grounded in the applied idea; variant picks keep the card", async () => {
    seedDiscoverResults(idea());
    const textarea = await applyFirstIdea();

    fireEvent.click(screen.getByRole("button", { name: /Improve topic/ }));
    await waitFor(() => screen.getByText("Enhanced variant one"));

    const enhanceCall = fetchMock.mock.calls.find(
      ([url]) => String(url).includes("/api/mpt/enhance"),
    );
    expect(enhanceCall).toBeTruthy();
    const body = JSON.parse(String(enhanceCall?.[1]?.body)) as {
      topic: string;
      keyword?: string;
      context_hint?: string;
    };
    expect(body.topic).toBe(idea().idea.subject);
    expect(body.keyword).toBe(idea().idea.keyword);
    // The variants are grounded in the applied idea's evidence.
    expect(body.context_hint).toContain("hook: How people use AI agents");
    expect(body.context_hint).toContain("evidence: Agent adoption report");

    // Picking an enhanced variant keeps the discovery card (variants derive
    // from its evidence) and the variant becomes the new anchor: edits that
    // keep it hold the card, a rewrite detaches.
    fireEvent.click(screen.getByRole("button", { name: "Enhanced variant one" }));
    expect(textarea.value).toBe("Enhanced variant one");
    expect(screen.getByTestId("applied-idea")).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "Enhanced variant one: the sequel" } });
    expect(screen.getByTestId("applied-idea")).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "Something completely different" } });
    expect(screen.queryByTestId("applied-idea")).toBeNull();
  });
});
