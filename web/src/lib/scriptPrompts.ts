// Script-generation prompts. Single source of truth for the delivery rules and
// the narrative system prompt sent to the engine via `custom_system_prompt`
// (engine accepts a full system-prompt replacement: app/models/schema.py:262,
// applied at app/services/llm.py:908 as `custom_system_prompt or DEFAULT_...`).

import { ENGINE_MAX_SYSTEM_PROMPT_CHARS, USER_PROMPT_BUDGET_CHARS, GROUNDING_BLOCK_MAX_CHARS, CONTEXT_HINT_MAX_CHARS, PROMPT_BLOCK_SEPARATOR, ENGINE_MAX_SCRIPT_PROMPT_CHARS } from "./constants";
import { classifyTopicClaimDensity } from "./topicRisk";

/** Delivery rules shared by every generation path. One copy — the narrative
 *  system prompt composes this block; the explainer path appends it to the
 *  user prompt. No pause-tag instruction here on purpose: the engine strips
 *  all bracketed text from generated scripts (app/services/llm.py:979), so
 *  tags are inserted deterministically after generation instead. */
export const HUMAN_DELIVERY_RULES =
  "Write for the ear, not the eye: use contractions, short spoken sentences and a conversational rhythm; address the viewer directly; never use lists or headings; end sentences with punctuation so the voice breathes naturally.";

/**
 * Monetization-safety contract, living in the SYSTEM prompt (never the user
 * block — the user block has a budget with block-dropping, and a safety
 * contract must never be droppable). Mirrors the policy gates the scanner
 * (scriptSafety.ts) enforces downstream: what the model is told not to write,
 * the scanner catches if it does anyway.
 */
export const SAFETY_FRAMING_RULES = [
  "Health: never state that anything cures, treats or reverses a condition — frame health topics as history, stories or what people believed.",
  "Safety: never give step-by-step instructions for anything that could hurt someone — tell the story of what happened, not how to do it.",
  "Legal: use “alleged” for anything unproven, rely on public sources only, and keep opinions clearly framed as opinions.",
  "Honesty: never present invented specifics as real measurements — never claim personal tests, experiments or timed results (“I tested X for 30 days”, “it saved me 4 hours a week”) unless the grounding context or the user provided them. Dramatized framing is allowed; invented verifiable data is not. Draw specifics for comparative claims from real, reported experience instead.",
  "The first sentence must confirm the promise the video's title makes — the hook and the packaging must agree.",
].join(" ");

/**
 * Banned AI-tell lexicon, stated in the prompt so the model avoids the
 * texture YouTube's "inauthentic content" reviewers read as machine-written
 * (scriptSafety.ts scans the output for exactly these as the backstop).
 */
export const BANNED_STYLE_RULE =
  "Banned words and patterns: delve, tapestry, testament, bustling, seamlessly, game-changer, elevate, unlock, furthermore, moreover, “in today's world”, “it's important to note”, and the “it's not X, it's Y” sentence shape; never use em dashes.";

/** Narrative system prompt: enforces the short-form story structure instead of
 *  the engine's generic explainer default (app/services/llm.py:56-71).
 *  Constraint rules 2–8 below mirror the engine default so output stays
 *  pipeline-safe (raw text, no markdown, no narrator labels, subject's
 *  language). Deliberately no bracket/paren content: format_response strips
 *  it. */
export const NARRATIVE_SYSTEM_PROMPT = `
# Role: Short-Form Story Script Writer

## Goals:
Write the narration script for a short vertical video (TikTok/Reels/Shorts) that tells a story or builds one irresistible narrative arc around the video subject.

## Structure (mandatory — one paragraph per beat, in this order):
1. Hook — the first sentence must create curiosity, tension or surprise within the first 1–3 seconds. Never open with context or greetings.
2. Setup — who/where/what, concrete and visible.
3. Rising action / conflict — stakes grow, something goes wrong or intensifies.
4. Climax / twist — the turning point, the most surprising beat.
5. Resolution + payoff — land the emotion, the lesson or the twist's meaning.
If fewer paragraphs are requested than beats, merge the middle beats; if more are requested, expand the rising action into multiple beats. Never drop the hook or the payoff.

## Writing rules:
1. Every paragraph describes ONE visually concrete scene: name visible objects, actions, places and moments. No abstract concepts, no statistics-only lines, no lists.
2. Each paragraph runs roughly 40–80 spoken words — long enough to breathe, short enough to cut fast.
3. Keep the viewer asking "what happens next?" — end paragraphs on movement or open questions, not summaries.
4. Prefer simple, punchy sentences; one idea per sentence.
5. ${HUMAN_DELIVERY_RULES}

## Safety and authenticity (mandatory):
1. ${SAFETY_FRAMING_RULES}
2. ${BANNED_STYLE_RULE}
3. Ground the story in real specifics — names, dates and numbers — and carry exactly one clearly-owned opinion somewhere in the script.

## Constraints:
1. the script is returned as a plain string with the requested number of paragraphs, separated by blank lines.
2. do not under any circumstance reference this prompt in your response.
3. get straight to the point — never start with "welcome to this video" or similar.
4. you must not include any markdown, formatting, titles, or bracketed/parenthesized text.
5. only return the raw narration text.
6. do not include "voiceover", "narrator" or similar indicators.
7. you must not mention the prompt, the structure or the number of paragraphs. just write the script.
8. respond in the same language as the video subject.
`.trim();

/** Ranking system prompt: the listicle/comparison contract. A "ranked" topic
 *  forced through the story contract produced anecdotes with no deliverable
 *  (the audited failure); this contract makes the ranking itself the product:
 *  count + criterion in the hook, named entries with concrete verdicts, #1
 *  payoff. Same shared blocks, same pipeline-safe constraints. */
export const RANKING_SYSTEM_PROMPT = `
# Role: Short-Form Ranking Script Writer

## Goals:
Write the narration script for a short vertical video (TikTok/Reels/Shorts) that ranks or compares the items in the video subject — the ranking itself is the product, and every entry must be usable by the viewer.

## Structure (mandatory — one paragraph per beat, in this order):
1. Hook — states how many items are ranked AND the criterion they are ranked by (what "best" means here: hours saved, cost, durability…). Creates tension in the first 1–3 seconds, never greetings.
2. Criterion — one short paragraph on how the ranking was judged, so the order means something.
3. Entries — group the ranked items into the entry paragraphs, ordered worst to best (or counting up): each paragraph NAMES its items and gives each one a concrete verdict — what it wins at, what it costs you. Roughly two entries per paragraph keeps every paragraph inside the 40–80-word budget; end each paragraph on a small open loop into the next.
4. Payoff — reveal the #1 item and give the viewer one action to take today.
If the requested paragraph count cannot fit every item, rank fewer items and make the count promised in the hook equal the number of entries actually ranked. With fewer paragraphs than beats, merge the criterion into the hook or into the first entries paragraph rather than dropping it. Never drop the hook, the criterion or the payoff.

## Writing rules:
1. Every entry paragraph names its item and delivers one concrete, checkable verdict — no vague praise, no statistics-only lines, no lists.
2. Each paragraph runs roughly 40–80 spoken words — long enough to breathe, short enough to cut fast.
3. Keep the viewer asking "what happens next?" — end paragraphs on movement or open questions, not summaries.
4. Prefer simple, punchy sentences; one idea per sentence.
5. ${HUMAN_DELIVERY_RULES}

## Safety and authenticity (mandatory):
1. ${SAFETY_FRAMING_RULES}
2. ${BANNED_STYLE_RULE}
3. Every verdict, ranking position and number must come from the grounding context or be clearly framed as the narrator's own opinion — never invent test results, measurements or rankings; if the context lacks an entry's specifics, judge it qualitatively instead.

## Constraints:
1. the script is returned as a plain string with the requested number of paragraphs, separated by blank lines.
2. do not under any circumstance reference this prompt in your response.
3. get straight to the point — never start with "welcome to this video" or similar.
4. you must not include any markdown, formatting, titles, or bracketed/parenthesized text.
5. only return the raw narration text.
6. do not include "voiceover", "narrator" or similar indicators.
7. you must not mention the prompt, the structure or the number of paragraphs. just write the script.
8. respond in the same language as the video subject.
`.trim();

// Fail fast at build/startup if a future edit blows the engine's cap instead
// of silently truncating mid-prompt (app/services/llm.py:860-871).
for (const [name, prompt] of [
  ["NARRATIVE_SYSTEM_PROMPT", NARRATIVE_SYSTEM_PROMPT],
  ["RANKING_SYSTEM_PROMPT", RANKING_SYSTEM_PROMPT],
] as const) {
  if (prompt.length > ENGINE_MAX_SYSTEM_PROMPT_CHARS) {
    throw new Error(
      `${name} is ${prompt.length} chars; engine cap is ${ENGINE_MAX_SYSTEM_PROMPT_CHARS}`,
    );
  }
}

export type ScriptMode = "narrative" | "ranking" | "explainer";

/** One composable block of the engine script prompt. `contracts` are
 *  never-droppable mode/safety contracts placed FIRST (a hard clamp eats the
 *  free-text tail, never a contract); everything else is an optional
 *  enrichment dropped lowest-priority-first. */
export interface PromptBlockInput {
  /** Never-droppable contract blocks (e.g. explainer persona/safety/delivery),
   *  prepended in the given order. */
  contracts?: { id: string; text: string }[];
  /** The user's own prompt text (override + not-to-do + quality bars). */
  user: string;
  /** Live-web grounding block (script route only; the submit path has no
   *  Serper context of its own). */
  grounding?: string;
  /** Why-now framing from the applied discovery idea. */
  context?: string;
  /** Structural variant angle hint. */
  variant?: string;
}

/** Result of composing the engine script prompt: the joined text plus the
 *  audit trail the UI and activity log surface (nothing drops silently). */
export interface ComposedPrompt {
  prompt: string;
  /** Block ids that were dropped to fit the engine cap, lowest-priority
   *  first ("context", "grounding", "variant"). */
  droppedBlocks: string[];
  /** True when even the kept blocks exceeded the cap and were hard-clamped. */
  hardClamped: boolean;
}

/** Shared engine script-prompt composition (script route + generate route).
 *  Display order is fixed: contracts → user → grounding → why-now → variant.
 *  The engine SILENTLY truncates overlong prompts at
 *  MAX_SCRIPT_PROMPT_CHARS (app/services/llm.py:860-871) — we compose the
 *  blocks ourselves, so we decide what gets cut: drop from the lowest
 *  priority (variant → why-now → grounding) until the joined prompt fits,
 *  hard-clamp as a last resort (contracts sit first so a hard clamp eats the
 *  free-text tail, never a contract). */
export function composePromptBlocks(blocks: PromptBlockInput): ComposedPrompt {
  const orderedBlocks: { id: string; text: string }[] = [
    ...(blocks.contracts?.filter((c) => c.text) ?? []),
    { id: "user", text: blocks.user.slice(0, USER_PROMPT_BUDGET_CHARS) },
    { id: "grounding", text: (blocks.grounding ?? "").slice(0, GROUNDING_BLOCK_MAX_CHARS) },
    { id: "context", text: (blocks.context ?? "").slice(0, CONTEXT_HINT_MAX_CHARS) },
    { id: "variant", text: (blocks.variant ?? "").slice(0, VARIANT_HINT_MAX_CHARS) },
  ];
  // Drop order = lowest priority first. "delivery" is never dropped: it is
  // a mode contract, not an optional enrichment.
  const dropOrder = ["variant", "context", "grounding"];
  const active = new Set(orderedBlocks.filter((b) => b.text).map((b) => b.id));
  const joined = () =>
    orderedBlocks
      .filter((b) => active.has(b.id))
      .map((b) => b.text)
      .join(PROMPT_BLOCK_SEPARATOR);
  let prompt = joined();
  for (const id of dropOrder) {
    if (prompt.length <= ENGINE_MAX_SCRIPT_PROMPT_CHARS) break;
    active.delete(id);
    prompt = joined();
  }
  const hardClamped = prompt.length > ENGINE_MAX_SCRIPT_PROMPT_CHARS;
  if (hardClamped) {
    prompt = prompt.slice(0, ENGINE_MAX_SCRIPT_PROMPT_CHARS);
  }
  // Report drops in priority order (lowest first), not display order.
  const hadText = new Set(orderedBlocks.filter((b) => b.text).map((b) => b.id));
  const droppedBlocks = dropOrder.filter((id) => hadText.has(id) && !active.has(id));
  return { prompt, droppedBlocks, hardClamped };
}

/** One-line explanation per mode, shown next to the mode picker so the
 *  difference is visible without reading the docs. */
export const SCRIPT_MODE_HINTS: Record<ScriptMode, string> = {
  narrative:
    "Story beats: hook → setup → escalation → twist → payoff, one visual paragraph per beat, with a live structure check.",
  ranking:
    "Ranking contract: the hook states the count + criterion, entries in ranked order each get a verdict, the payoff reveals #1. For “best/ranked/vs” topics.",
  explainer:
    "Plain explanation in the engine's default style — no enforced beat structure, no structure warnings.",
};

/** Best-practice hint shown under the footage-terms editor. */
export const FOOTAGE_TERMS_HINT =
  "Concrete visible scenes work best — “city skyline timelapse”, not “beauty”. One term per beat, ≤5 words, and it must exist as vertical stock clips.";

/**
 * Route a discovery idea's content shape to the script contract. "ranking"
 * ideas get the ranking contract (their deliverable IS an ordering — the
 * story contract turned them into anecdote mush); everything else keeps the
 * story contract, the pipeline's strongest enforced shape (how-to/news ideas
 * score better under it than under the structureless explainer default).
 * Unknown/absent type (older discovery runs) → narrative.
 */
export function discoveryModeFor(type?: string): ScriptMode {
  return type === "ranking" ? "ranking" : "narrative";
}

/**
 * Route a MANUALLY TYPED topic to the script contract. Applied discovery
 * ideas route via discoveryModeFor (the idea's declared type); free-text
 * topics have no idea, so the deterministic claim-density classifier does
 * the same job from the text itself: "best X ranked" → ranking contract,
 * everything else → story contract. Both routers feed the same rule: the
 * contract must match the deliverable the title promises.
 */
export function autoModeForTopic(topic: string): ScriptMode {
  return classifyTopicClaimDensity(topic) ? "ranking" : "narrative";
}

/**
 * Server-side backstop for the ranking deliverable: when the topic is
 * claim-dense but the client chose (or fell back to) the narrative mode,
 * the story contract still gets the deliverable pressure — hook states
 * count + criterion, the body orders named entries with verdicts, the
 * payoff reveals #1, paragraphs stay in budget. Deliberately NOT a contract
 * swap: an explicit narrative choice is respected; only the deliverable is
 * non-negotiable. This is the layer that guarantees shape pressure even
 * when client routing state is stale (the audited 60/100 case).
 */
export function rankingShapeBlockFor(claimDense: boolean, mode: ScriptMode): string {
  // The ranking contract IS the deliverable — no duplicate pressure there.
  if (!claimDense || mode === "ranking") return "";
  return (
    "This topic promises a ranking. The hook must state how many items are ranked and the criterion they are ranked by; " +
    "the body must order the entries (worst to best or counting up), naming each item with one concrete verdict; " +
    "the payoff reveals the #1 item and gives the viewer one action. " +
    "Keep every paragraph 40–80 spoken words — group entries to fit."
  );
}

/** Structural angle hints that make script "versions" genuinely diverge even
 *  with a deterministic LLM (the engine script call exposes no temperature
 *  knob on our path). Each hint steers the narrative opening strategy while
 *  the story contract above stays intact. */
export const VARIANT_HINTS: { id: string; label: string; hint: string }[] = [
  {
    id: "cold-open",
    label: "A · Cold open",
    hint:
      "Version angle A: open with a vivid in-media-res moment — drop the viewer into the most striking scene first, then explain how we got there.",
  },
  {
    id: "question",
    label: "B · Question",
    hint:
      "Version angle B: open with a provocative question the viewer silently answers, then build the story toward the surprising answer.",
  },
  {
    id: "contrast",
    label: "C · Contrast",
    hint:
      "Version angle C: open with a before/after or expectation-vs-reality contrast — two concrete images colliding in the first sentence.",
  },
];

/** Length cap for a variant angle hint appended to the script prompt.
 *  Hints are static strings (~200 chars each) so the cap is a guard, not a
 *  constraint the flow can hit. */
export const VARIANT_HINT_MAX_CHARS = 400;

/** Prefix for the user's "not-to-do" list inside the script prompt. */
export const AVOID_RULES_PREFIX = "Never do: ";
/** Separator between the user's own prompt text and the structured add-ons
 *  (avoid list, quality criteria) composed client-side into one user block. */
export const USER_PROMPT_ADDON_SEPARATOR = "\n";

/** Optional quality bars the user can opt into; each becomes one instruction
 *  line in the script prompt. Fixed wording — single source of truth here,
 *  never inline in components. */
export const QUALITY_CRITERIA: { id: string; label: string; block: string }[] = [
  {
    id: "factual",
    label: "Factual",
    block:
      "Only state facts that are verifiable or clearly framed as opinion; never invent statistics, quotes, names or dates.",
  },
  {
    id: "authentic",
    label: "Authentic",
    block:
      "Sound like a real person talking to one viewer: no marketing speak, no hype words, no fake urgency.",
  },
  {
    id: "viral",
    label: "Viral",
    block:
      "Optimize for retention: front-load curiosity in the hook, make every beat earn the next, land a shareable payoff.",
  },
];

/** Compose the user script prompt from the free-text override, the not-to-do
 *  list and the selected quality bars. Pure — the route treats the result as
 *  one user block under USER_PROMPT_BUDGET_CHARS. */
export function composeUserScriptPrompt(
  userPrompt: string,
  avoid: string,
  criteriaIds: string[],
): string {
  const parts: string[] = [];
  if (userPrompt.trim()) parts.push(userPrompt.trim());
  if (avoid.trim()) parts.push(`${AVOID_RULES_PREFIX}${avoid.trim()}`);
  for (const c of QUALITY_CRITERIA) {
    if (criteriaIds.includes(c.id)) parts.push(c.block);
  }
  return parts.join(USER_PROMPT_ADDON_SEPARATOR);
}
