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
    if (url.includes("/api/mpt/script")) {
      return json(scriptResponseOverride ?? scriptResponse());
    }
    if (url.includes("/api/mpt/terms")) {
      return json({ terms: ["city timelapse", "neon signs"] });
    }
    if (url.includes("/api/mpt/probe-terms")) {
      if (probeResponseOverride) return json(probeResponseOverride);
      return json({
        source: "pixabay",
        source_label: "Pixabay",
        aspect: "9:16",
        results: [
          { term: "city timelapse", state: "ok", clips: 12 },
          { term: "neon signs", state: "empty", clips: 0 },
        ],
        empty_terms: ["neon signs"],
      });
    }
    if (url.includes("/api/mpt/grounding")) {
      return json({
        grounded: true,
        block: "grounding-block",
        sources: [{ title: "t", link: "https://example.com" }],
      });
    }
    if (url.includes("/api/mpt/generate")) {
      return json({ data: { task_id: "t9" }, est_display: "$0.00" });
    }
    if (url.includes("/api/mpt/activity")) {
      return json({ ok: true });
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
  scriptResponseOverride = null;
  probeResponseOverride = null;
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

  it("hook guard survives punctuation and case drift (no duplicate insert)", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();

    // User inserts the hook, then hand-edits its punctuation/casing.
    fireEvent.click(screen.getByRole("button", { name: /insert as opening line/ }));
    const openCopilot = () =>
      fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    openCopilot();
    const scriptBox = () =>
      screen.getByPlaceholderText(/Empty = engine writes the script/) as HTMLTextAreaElement;
    fireEvent.change(scriptBox(), {
      target: { value: `${idea().idea.subject.toUpperCase()}!!` },
    });

    // Drifted text still counts as "hook present" — insert stays guarded off,
    // so the drifted hook can never be prepended a second time.
    openCopilot(); // collapse
    fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    expect(screen.queryByRole("button", { name: /insert as opening line/ })).toBeNull();
    expect(screen.getByText("hook already in script")).toBeInTheDocument();
  });

  it("hook-only script gets one guidance hint, not the three length scolds", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();

    // Stage the hook as the entire script, then open the co-pilot.
    fireEvent.click(screen.getByRole("button", { name: /insert as opening line/ }));
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));

    expect(
      screen.getByText(/Only the staged hook is in the script/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/beats requested/)).toBeNull();
    expect(screen.queryByText(/very short beats/)).toBeNull();
    expect(screen.queryByText(/ad bumper/)).toBeNull();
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

// ── Freshness + step-confirm contract ───────────────────────────────────────
// What must be true after implementation:
// F1  A generated script records its provenance and shows the prompt audit.
// F2  Applying a second discovery idea after generating flags the stale
//     script in the co-pilot AND above the "Generate video" money commit.
// F3  "Use as-is" explicitly accepts the staleness (banner clears).
// G1  Regenerating over a hand-edited script asks first (overwrite guard).
// S1/S2  Topic/Basics expose explicit confirm buttons that advance steps.
// T1  The applied-idea card shows the discovery run's age; stale runs link
//     back to Discover.
// W1  The submit carries the why-now context (context_hint) to the engine.

function scriptResponse() {
  return {
    script: "Hook line.\n\nSetup line.",
    // Fused-generation fields (empty = the engine fallback path ran).
    terms: [] as string[],
    titles: [] as { text: string; warnings: string[] }[],
    issues: [],
    mode: "narrative",
    variant: null,
    safety: { style: [], policy: [] },
    factWarnings: [],
    audit: null,
    grounded: false,
    sources: [],
    prompt_chars: 420,
    context_hint_chars: 60,
    dropped_blocks: [],
    hard_clamped: false,
  };
}

/** Per-test override for the script response (fused-path tests). */
let scriptResponseOverride: Record<string, unknown> | null = null;
/** Per-test override for the probe-terms response. */
let probeResponseOverride: Record<string, unknown> | null = null;

describe("CreatePage freshness + step confirms", () => {
  it("F1: generating a script shows the prompt audit and no staleness", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));
    expect(screen.getByText(/context 60 chars/)).toBeInTheDocument();
    expect(screen.getByText(/nothing dropped/)).toBeInTheDocument();
    expect(screen.queryByText(/out of date/)).toBeNull();
  });

  it("F2: applying a second idea after generating flags the stale script", async () => {
    seedDiscoverResults(
      idea(),
      idea({
        idea: {
          subject: "Second totally different subject about GPU prices",
          keyword: "gpu prices",
          angle: "Cost angle",
          heat: "pricing news",
        },
        evidence: { news: ["GPU headline"], queries: [], newestNewsAgeDays: 1 },
      }),
    );
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));

    // Apply the second idea from the discover step.
    fireEvent.click(screen.getByRole("button", { name: /Discover trending topics/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Use this topic →" })[1]);

    // The money commit warns immediately (outside the accordion) and the
    // co-pilot banner lists the same issue — both visible by design.
    expect(
      screen.getAllByText(/the topic changed since this script was generated/).length,
    ).toBeGreaterThan(0);

    // The co-pilot banner names the drift and offers the two exits.
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    expect(screen.getByText(/This script is out of date:/)).toBeInTheDocument();
    expect(screen.getByText(/the attached discovery context changed/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Regenerate now" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use as-is" })).toBeInTheDocument();
  });

  it("F3: Use as-is accepts the staleness and clears the banner", async () => {
    seedDiscoverResults(
      idea(),
      idea({
        idea: {
          subject: "Second totally different subject about GPU prices",
          keyword: "gpu prices",
          angle: "Cost angle",
          heat: "pricing news",
        },
        evidence: { news: [], queries: [], newestNewsAgeDays: 1 },
      }),
    );
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));
    fireEvent.click(screen.getByRole("button", { name: /Discover trending topics/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Use this topic →" })[1]);
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: "Use as-is" }));
    expect(screen.queryByText(/This script is out of date:/)).toBeNull();
    expect(screen.queryByText(/Stale script:/)).toBeNull();
  });

  it("G1: regenerating over a hand-edited script asks first", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    const scriptBox = () =>
      screen.getByPlaceholderText(/Empty = engine writes the script/) as HTMLTextAreaElement;
    // Hand edit first: the script box starts empty here, so type into it.
    fireEvent.change(scriptBox(), { target: { value: "My hand-written script." } });
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    // Guard: no fetch happened, the confirm shows instead.
    const scriptCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/mpt/script"));
    expect(scriptCalls()).toHaveLength(0);
    expect(screen.getByText(/Regenerating overwrites your edited script/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Yes, regenerate" }));
    await waitFor(() => expect(scriptBox().value).toBe("Hook line.\n\nSetup line."));
    expect(scriptCalls()).toHaveLength(1);
  });

  it("S1/S2: topic and basics expose confirm buttons that advance the steps", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    // Confirm topic → basics opens (language select visible).
    fireEvent.click(screen.getByRole("button", { name: "Confirm topic →" }));
    expect(screen.getByText("Language")).toBeInTheDocument();
    // Confirm setup → co-pilot opens (script box visible).
    fireEvent.click(screen.getByRole("button", { name: "Confirm setup →" }));
    expect(
      screen.getByPlaceholderText(/Empty = engine writes the script/),
    ).toBeInTheDocument();
  });

  it("S1b: Confirm topic is disabled while the topic is empty", async () => {
    seedDiscoverResults(idea());
    await renderPage();
    // Open the (empty) topic step; its confirm button must be disabled.
    fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    const confirm = screen.getByRole("button", { name: "Confirm topic →" });
    expect(confirm).toBeDisabled();
  });

  it("T1: the card shows the discovery run's age and flags a stale run", async () => {
    const old = new Date(Date.now() - 48 * 3600_000).toISOString();
    localStorage.setItem(
      "create:topic-v1",
      JSON.stringify({ topic: idea().idea.subject, appliedIdea: idea(), appliedAsOf: old }),
    );
    seedDiscoverResults(idea());
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    expect(screen.getByText(/discovered 2d ago/)).toBeInTheDocument();
    expect(screen.getByText(/stale — re-run Discover/)).toBeInTheDocument();
  });

  it("W1: submitting carries the why-now context to the engine path", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));
    fireEvent.click(screen.getByRole("button", { name: /Generate video/ }));
    await waitFor(() => {
      if (!fetchMock.mock.calls.some(([u]) => String(u).includes("/api/mpt/generate"))) {
        throw new Error("generate not called yet");
      }
    });
    const call = fetchMock.mock.calls.find(([u]) => String(u).includes("/api/mpt/generate"));
    const body = String((call![1] as RequestInit).body);
    expect(body).toContain("context_hint");
    expect(body).toContain("hook: How people use AI agents");
  });

  it("W2: footage terms generation anchors on the applied idea's keyword", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));
    fireEvent.click(screen.getByRole("button", { name: /Footage terms/ }));
    await waitFor(() => {
      if (!fetchMock.mock.calls.some(([u]) => String(u).includes("/api/mpt/terms"))) {
        throw new Error("terms not called yet");
      }
    });
    const call = fetchMock.mock.calls.find(([u]) => String(u).includes("/api/mpt/terms"));
    const body = JSON.parse(String((call![1] as RequestInit).body)) as { keyword?: string };
    expect(body.keyword).toBe("ai agents save money");
  });
});

describe("CreatePage confirm-topic seed hand-off", () => {
  const openCopilotBox = () => {
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    return screen.getByPlaceholderText(/Empty = engine writes the script/) as HTMLTextAreaElement;
  };

  it("confirming the topic stages the hook; the co-pilot treats it as a seed", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();

    fireEvent.click(screen.getByRole("button", { name: "Confirm topic →" }));
    const scriptBox = openCopilotBox();

    // The hook arrives pre-staged — no manual insert click needed.
    expect(scriptBox.value).toBe(idea().idea.subject);
    expect(screen.getByText(/Only the staged hook is in the script/)).toBeInTheDocument();
    // Seed state is not judged: neutral chip, never the warn duration badge.
    expect(screen.getByText("hook staged — no draft yet")).toBeInTheDocument();
    expect(screen.queryByText(/≈ \d+s narration/)).toBeNull();

    // Re-confirming (or drift edits) never duplicates the seed.
    fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm topic →" }));
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    expect(
      (screen.getByPlaceholderText(/Empty = engine writes the script/) as HTMLTextAreaElement)
        .value,
    ).toBe(idea().idea.subject);
  });

  it("confirming a typed topic (no discovery idea) leaves the script empty", async () => {
    seedDiscoverResults(idea());
    await renderPage();
    // Steps start collapsed to "discover" — open the topic step first.
    fireEvent.click(screen.getByRole("button", { name: /Topic or keyword/ }));
    const textarea = screen.getByPlaceholderText(TOPIC_PLACEHOLDER) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "A typed topic with no discovery idea" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm topic →" }));

    const scriptBox = openCopilotBox();
    expect(scriptBox.value).toBe("");
  });

  it("re-stages the hook after a reload (the script itself is not persisted)", async () => {
    localStorage.setItem(
      "create:topic-v1",
      JSON.stringify({ topic: idea().idea.subject, appliedIdea: idea() }),
    );
    seedDiscoverResults(idea());
    await renderPage();

    const scriptBox = openCopilotBox();
    expect(scriptBox.value).toBe(idea().idea.subject);
  });

  it("generating replaces the staged hook and auto-fetches beat-aligned terms once", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: "Confirm topic →" }));
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));

    // The engine draft replaces the seed.
    const scriptBox = screen.getByPlaceholderText(
      /Empty = engine writes the script/,
    ) as HTMLTextAreaElement;
    expect(scriptBox.value).toBe("Hook line.\n\nSetup line.");

    // Terms followed the draft — with the draft's text, not the stale hook.
    await waitFor(() => {
      if (!fetchMock.mock.calls.some(([u]) => String(u).includes("/api/mpt/terms"))) {
        throw new Error("terms not auto-fetched");
      }
    });
    const termsCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/mpt/terms"));
    expect(termsCalls).toHaveLength(1);
    const body = JSON.parse(String((termsCalls[0][1] as RequestInit).body)) as {
      video_script?: string;
    };
    expect(body.video_script).toBe("Hook line.\n\nSetup line.");
  });

  it("auto-terms never fire when curated terms already exist", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: "Confirm topic →" }));
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));

    // Hand-curate one term first.
    fireEvent.change(screen.getByPlaceholderText("Add the first footage term…"), {
      target: { value: "city skyline timelapse" },
    });
    fireEvent.click(screen.getByRole("button", { name: "+" }));

    // Curated terms arm the overwrite guard — confirm the regeneration.
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, regenerate" }));
    await waitFor(() => screen.getByText(/prompt 420\/2000 chars/));
    expect(scriptBoxValue()).toBe("Hook line.\n\nSetup line.");
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/mpt/terms")),
    ).toHaveLength(0);
  });
});

function scriptBoxValue(): string {
  return (screen.getByPlaceholderText(/Empty = engine writes the script/) as HTMLTextAreaElement)
    .value;
}

// ── Fused generation wiring in the co-pilot ─────────────────────────────────

describe("CreatePage fused generation", () => {
  it("a fused script response populates terms + titles WITHOUT a terms-route call, and probes the terms", async () => {
    seedDiscoverResults(idea());
    scriptResponseOverride = {
      ...scriptResponse(),
      terms: ["ocean liner night", "ship engine room"],
      titles: [
        { text: "How the Titanic Sank in 1912", warnings: [] },
        { text: "The 1943 raid that changed everything", warnings: ["Title promises “1943” but the script never says it"] },
      ],
    };
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    // Terms land straight from the fused response — the separate terms route
    // is only the fallback now.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/mpt/terms")),
      ).toHaveLength(0),
    );
    // Title candidates render with their per-title lint verdicts.
    expect(screen.getByText("How the Titanic Sank in 1912")).toBeInTheDocument();
    expect(screen.getByText(/The 1943 raid/)).toBeInTheDocument();
    expect(screen.getByText(/Title promises “1943”/)).toBeInTheDocument();
    // The footage probe ran with the fused terms and its verdict renders.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes("/api/mpt/probe-terms")),
      ).toBe(true),
    );
    await waitFor(() => screen.getByText(/footage check \(Pixabay\): 1\/2 terms have vertical clips/));
    expect(screen.getByText(/empty: neon signs/)).toBeInTheDocument();
  });

  it("a probe failure is surfaced, never rendered as a clean verdict", async () => {
    seedDiscoverResults(idea());
    probeResponseOverride = { error: "No stock-footage API key is configured." };
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/footage check failed: No stock-footage API key/));
    expect(screen.queryByText(/footage check \(/)).toBeNull();
  });

  it("error-state terms get their own clause — the verdict's arithmetic stays readable", async () => {
    seedDiscoverResults(idea());
    probeResponseOverride = {
      source: "pixabay",
      source_label: "Pixabay",
      aspect: "9:16",
      clip_duration: 4,
      results: [
        { term: "city timelapse", state: "ok", clips: 12, usable_durations: [12, 9, 8] },
        { term: "neon signs", state: "empty", clips: 0 },
        { term: "flaky term", state: "error", clips: 0, error: "probe failed" },
      ],
      empty_terms: ["neon signs"],
      error_terms: ["flaky term"],
    };
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/footage check \(Pixabay\): 1\/3 terms have vertical clips/));
    expect(screen.getByText(/empty: neon signs/)).toBeInTheDocument();
    expect(screen.getByText(/uncheckable \(probe failed\): flaky term/)).toBeInTheDocument();
  });

  it("broadened terms are adopted and shown — the rewritten set is never silent", async () => {
    seedDiscoverResults(idea());
    probeResponseOverride = {
      source: "pixabay",
      source_label: "Pixabay",
      aspect: "9:16",
      clip_duration: 4,
      results: [{ term: "laptop typing", state: "ok", clips: 5, usable_durations: [11] }],
      empty_terms: [],
      broadened: [
        { from: "person frustrated laptop typing", to: "laptop typing", clips: 5, rejected: [] },
      ],
      terms: ["laptop typing"],
    };
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() =>
      screen.getByText(/broadened for stock supply: “person frustrated laptop typing” → “laptop typing”/),
    );
    // The adopted term is what a subsequent submit sends.
    fireEvent.click(screen.getByRole("button", { name: /Generate video/ }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, b]) =>
            String(u).includes("/api/mpt/generate") &&
            String((b as RequestInit | undefined)?.body ?? "").includes('"video_terms":["laptop typing"]'),
        ),
      ).toBe(true),
    );
  });

  it("submit-time automatic decisions render as a notice — never silent", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/footage check/));
    // One-shot stub: the NEXT generate call (the submit below) reports the
    // route's automatic decisions for this task.
    const prev = fetchMock.getMockImplementation() as
      (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementationOnce(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/mpt/generate")) {
        return new Response(
          JSON.stringify({
            data: { task_id: "t10" },
            est_display: "$0.00",
            clip_duration: 2.5,
            clip_duration_derivation: { narration_seconds: 60, supply_seconds: 15, supply_short: true },
            source_switched: { from: "pixabay", to: "coverr", reason: "0 vertical clips" },
            terms_broadened: [{ from: "a b c d", to: "c d", clips: 3, rejected: [] }],
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      return prev(input as RequestInfo | URL);
    });
    fireEvent.click(screen.getByRole("button", { name: /Generate video/ }));
    await waitFor(() => screen.getByText(/task switched to Coverr/));
    expect(screen.getByText(/Clip duration auto: 2.5s \(60s narration, 15s footage supply, supply short\)/)).toBeInTheDocument();
    expect(screen.getByText(/1 footage term broadened for stock supply/)).toBeInTheDocument();
  });
});

// ── "Fix flagged issues" (forced fix round) ─────────────────────────────────
// The review panel's fix button re-runs the script route with force_revise
// plus the fact warnings currently on screen; the response swaps in exactly
// like a generate. A fix over a hand-edited script confirms first.

describe("CreatePage fix flagged issues", () => {
  const factWarning = '"2019" doesn\'t appear in your research — verify it or cut it.';

  it("the fix button re-runs the script route with force_revise + the shown fact warnings", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    scriptResponseOverride = { ...scriptResponse(), factWarnings: [factWarning] };
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByText(/Facts your research sources don't support/));
    expect(screen.getByTestId("fix-issues")).toBeInTheDocument();

    // The fix response: the claim is gone, a different script ships.
    scriptResponseOverride = { ...scriptResponse(), script: "Fixed hook.\n\nFixed body." };
    fireEvent.click(screen.getByTestId("fix-issues"));
    await waitFor(() => {
      const scriptCalls = fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("/api/mpt/script"),
      );
      expect(scriptCalls.length).toBe(2);
      const body = JSON.parse(String((scriptCalls[1] as unknown as [string, RequestInit])[1].body));
      expect(body.force_revise).toBe(true);
      expect(body.fact_warnings).toEqual([factWarning]);
    });
    // The fixed draft replaces the flagged one; the fact list is gone.
    await waitFor(() => expect(screen.getByDisplayValue(/Fixed hook\./)).toBeInTheDocument());
    expect(screen.queryByText(/Facts your research sources don't support/)).toBeNull();
  });

  it("a fix round that ran but didn't improve is reported under the button (never silent)", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    scriptResponseOverride = { ...scriptResponse(), factWarnings: [factWarning] };
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByTestId("fix-issues"));
    scriptResponseOverride = {
      ...scriptResponse(),
      factWarnings: [factWarning],
      fix_error: "revision kept — no improvement over the current draft",
    };
    fireEvent.click(screen.getByTestId("fix-issues"));
    await waitFor(() => screen.getByText(/Fix attempt: revision kept — no improvement/));
  });

  it("a fix over a hand-edited script confirms first, then dispatches back to the fix action", async () => {
    seedDiscoverResults(idea());
    await applyFirstIdea();
    fireEvent.click(screen.getByRole("button", { name: /Script co-pilot/ }));
    scriptResponseOverride = { ...scriptResponse(), factWarnings: [factWarning] };
    fireEvent.click(screen.getByRole("button", { name: /Generate script/ }));
    await waitFor(() => screen.getByTestId("fix-issues"));

    // Hand edit arms the overwrite guard…
    const scriptArea = screen.getByDisplayValue(/Hook line\./) as HTMLTextAreaElement;
    fireEvent.change(scriptArea, { target: { value: "Hook line.\n\nSetup line. My edit." } });
    // …so the fix asks first, with a fix-specific confirmation.
    fireEvent.click(screen.getByTestId("fix-issues"));
    expect(screen.getByText(/overwrites your edited script/)).toBeInTheDocument();
    // Confirming dispatches back to the FIX action, not a plain regenerate.
    scriptResponseOverride = { ...scriptResponse(), script: "Fixed hook.\n\nFixed body." };
    fireEvent.click(screen.getByRole("button", { name: "Yes, fix anyway" }));
    await waitFor(() => {
      const scriptCalls = fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("/api/mpt/script"),
      );
      expect(scriptCalls.length).toBe(2);
      const body = JSON.parse(String((scriptCalls[1] as unknown as [string, RequestInit])[1].body));
      expect(body.force_revise).toBe(true);
    });
    await waitFor(() => expect(screen.getByDisplayValue(/Fixed hook\./)).toBeInTheDocument());
  });
});
