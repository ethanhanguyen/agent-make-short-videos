// Monetization-safety layer: deterministic scans over narration scripts and
// packaging metadata. Split from scriptCheck.ts (which owns structure/length)
// so each gate stays independently testable.
//
// Two failure modes drive everything here:
//  1. "Looks mass-produced"  → style findings (AI-tell lexicon, texture).
//  2. "Violates policy"      → policy findings (medical cures, danger how-to).
//
// Style findings are advisory; policy findings block the render in the
// generate route. Both are warnings-with-a-fix, never silent.

export interface SafetyFinding {
  /** Stable machine id (logged, tested against). */
  rule: string;
  /** Human-readable, actionable — names the fix, not just the problem. */
  message: string;
}

export interface SafetyScan {
  style: SafetyFinding[];
  policy: SafetyFinding[];
}

/**
 * AI-tell lexicon (YouTube's "inauthentic content" review reads these as
 * machine-written texture). Deliberately short and high-precision: a banned
 * list that fires on normal prose trains users to ignore it. Word-boundary
 * anchored so "delve" never matches "delivery".
 */
const BANNED_PATTERNS: { rule: string; re: RegExp; fix: string }[] = [
  { rule: "delve", re: /\bdelve(?:s|d)?\b/i, fix: "say “look at” or “dig into”" },
  { rule: "tapestry", re: /\btapestry\b/i, fix: "name the actual elements instead of the metaphor" },
  { rule: "testament", re: /\btestament\b/i, fix: "say the thing directly (“that shows…”)" },
  { rule: "in-todays-world", re: /\bin today'?s (world|society|age)\b/i, fix: "start from the concrete scene instead" },
  { rule: "realm-of", re: /\bin the (realm|world|landscape) of\b/i, fix: "name the field directly" },
  { rule: "important-to-note", re: /\bit'?s important to note\b/i, fix: "just say the thing" },
  { rule: "seamlessly", re: /\bseamless(ly)?\b/i, fix: "describe what actually happens" },
  { rule: "game-changer", re: /\bgame-?changer\b/i, fix: "say what specifically changed" },
  { rule: "furthermore-moreover", re: /\b(furthermore|moreover)\b/i, fix: "use “and” or start a new sentence" },
  { rule: "bustling", re: /\bbustling\b/i, fix: "describe the sounds and movement instead" },
  { rule: "elevate", re: /\belevate\b/i, fix: "say what improves and how" },
  { rule: "unlock", re: /\bunlock\b/i, fix: "say what becomes possible, concretely" },
  // Filler transitions/announcements: the model narrating its own storytelling
  // instead of showing the scene (the story contract says "one visible scene").
  { rule: "filler-transition", re: /\bhere is where it (?:gets?|got) interesting\b/i, fix: "show the turn in the scene instead of announcing it" },
  { rule: "the-whole-secret", re: /\b(?:that is|this is|here'?s) the whole secret\b/i, fix: "state the insight plainly, with the specifics that prove it" },
  { rule: "genuinely-surprised", re: /\bgenuinely (?:surprised|shocking|shocked|stunning|stunned)\b/i, fix: "let the surprising fact do the surprising — name it" },
];

/** The signature LLM contrast template: "It's not X, it's Y". */
const CONTRAST_TEMPLATE_RE = /\bit'?s not (?:just |about |only )?[^.!?\n]{1,60},? it'?s\b/i;

/** Em-dash overuse — the single most-cited AI texture tell. */
const EM_DASH = "—";

/**
 * Policy patterns, tuned for precision (false positives here BLOCK a render,
 * so each pattern must be near-certain). Story framing (“they tried to cure
 * her”) must not fire — `exceptRe` suppresses a match when the surrounding
 * context marks it as narrative past/historical, and the patterns otherwise
 * target advice/instructions directed at the viewer or unprompted claims.
 */
const POLICY_PATTERNS: { rule: string; re: RegExp; message: string; exceptRe?: RegExp }[] = [
  {
    rule: "medical-cure-claim",
    // "$2 spice cures diabetes" / "this reverses arthritis" — efficacy claim
    // aimed at a condition, not a historical narrative about someone.
    re: /\b(cure[sd]?|reverses?|reversing|heals?|treats?|treatment for)\b[^.!?]{0,40}\b(diabetes|cancer|covid(?:-?19)?|arthritis|autism|alzheimer|dementia|herpes|hpv|hiv|tumor|tumour|infection|chronic (?:illness|disease)|any disease)\b/i,
    exceptRe: /\b(tried|failed|couldn'?t|sought|worked to|raced to|hoped to)\b[^.!?]{0,30}$/i,
    message:
      "Health claim reads as a treatment — YouTube removes medical misinformation. Reframe as history or belief (“what people in the 1920s believed…”), never as something that cures or treats.",
  },
  {
    rule: "medical-cure-claim",
    // Reversed order: "diabetes cure" / "cure for cancer" as a promise.
    re: /\b(diabetes|cancer|covid(?:-?19)?|arthritis|autism|alzheimer)\b[^.!?]{0,30}\b(cure|remedy|miracle (?:cure|fix))\b/i,
    exceptRe: /\b(tried|failed|couldn'?t|sought|worked|raced|hoped|searched|looked)\b[^.!?]{0,30}$/i,
    message:
      "Health claim reads as a treatment promise — reframe as history or belief, never as a cure.",
  },
  {
    rule: "dangerous-howto",
    // Chemical-mixing instructions aimed at the viewer.
    re: /\b(?:you (?:should|can|just need to) )?(?:mix|combine|blend)\b[^.!?]{0,60}\bwith\b[^.!?]{0,60}\b(bleach|ammonia|acid|hydrogen peroxide|rubbing alcohol)\b/i,
    message:
      "Reads as instructions for a dangerous chemical mix — tell the story of what happened instead; skip the step-by-step.",
  },
  {
    rule: "dangerous-howto",
    re: /\b(homemade|diy|how to (?:make|build))\b[^.!?]{0,40}\b(bomb|explosive|pipe bomb|napalm|silencer|ghost gun|firearm)\b/i,
    message:
      "Weapons/explosives how-to — YouTube removes harmful instructions. Narrate the incident and its consequences; never the method.",
  },
  {
    rule: "dangerous-howto",
    re: /\bhow to\b[^.!?]{0,40}\b(bypass|evade|escape from)\b[^.!?]{0,30}\b(police|security|prison|border)\b/i,
    message:
      "Evading-authority how-to — keep the story, drop the instructions.",
  },
];

/** True when the text is predominantly Latin script (lexicon scope guard —
 *  the English tell-lexicon must not emit noise on CJK/Cyrillic scripts). */
function isLatinScript(text: string): boolean {
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return latin > text.replace(/\s/g, "").length / 2;
}

/**
 * Tier-1 deterministic scan. Fast, free, testable — runs on every script
 * generation (server), every user edit (client), and every submit (server
 * gate). English tell-lexicon and density rules apply only to Latin-script
 * text; policy patterns match on their English keywords anywhere.
 */
export function scanScriptSafety(script: string): SafetyScan {
  const style: SafetyFinding[] = [];
  const policy: SafetyFinding[] = [];
  if (!script.trim()) return { style, policy };

  for (const { rule, re, fix } of BANNED_PATTERNS) {
    const m = script.match(re);
    if (m && isLatinScript(script)) {
      style.push({
        rule,
        message: `“${m[0]}” is an AI-writing tell — ${fix}.`,
      });
    }
  }

  const contrast = script.match(CONTRAST_TEMPLATE_RE);
  if (contrast && isLatinScript(script)) {
    style.push({
      rule: "contrast-template",
      message:
        "“It's not X, it's Y” is the signature LLM sentence pattern — rewrite it as a plain claim.",
    });
  }

  if (isLatinScript(script)) {
    const dashes = (script.match(/—/g) ?? []).length;
    // 3+ em dashes in a short script is template texture; prose needs none.
    if (dashes >= 3) {
      style.push({
        rule: "em-dash-density",
        message: `${dashes} em dashes — classic AI texture. Use commas or full stops instead.`,
      });
    }
  }

  for (const { rule, re, message, exceptRe } of POLICY_PATTERNS) {
    const m = script.match(re);
    if (!m || m.index === undefined) continue;
    // Narrative-suppression: a cure verb inside a "tried/failed/hoped to"
    // past-tense story is history, not advice. Check the text before the hit.
    if (exceptRe) {
      const before = script.slice(Math.max(0, m.index - 60), m.index);
      if (exceptRe.test(before)) continue;
    }
    policy.push({ rule, message });
  }

  return { style, policy };
}

// ── Fact lint (grounding consistency) ───────────────────────────────────────

/** A specific claim extracted from a script: what, and the exact text found. */
export interface ScriptClaim {
  kind: "number" | "year" | "proper-noun";
  text: string;
  /** Contextual snippet for the warning message. */
  snippet: string;
  /** Digit form for spelled-out numbers ("thirty days" → "30") so pack
   *  matching accepts either spelling. */
  digits?: string;
}

/** Spelled numbers → digit form (the range narration actually uses). */
const SPELLED_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100,
};

const COMMON_PROPER_WORDS = new Set([
  "The", "This", "That", "There", "Then", "They", "These", "Those", "When",
  "Where", "What", "Who", "Why", "How", "And", "But", "If", "It", "Its", "His",
  "Her", "She", "He", "You", "Your", "We", "Our", "In", "On", "At", "For",
  "From", "With", "About", "After", "Before", "Because", "But", "So", "Now",
  "One", "Two", "First", "Last", "Next", "Every", "Some", "No", "Not", "New",
  "Here", "Their", "Them", "Was", "Were", "Has", "Have", "Had", "Did", "Does",
]);

/**
 * Extract verifiable claims: years, numbers carrying units/currency/percent,
 * and Title-Case proper-noun sequences (multi-word only — single capitalized
 * words are too noisy). These are the specifics that make a script authentic
 * when they're real, and misinformation when they're invented.
 */
export function extractClaims(script: string): ScriptClaim[] {
  const claims: ScriptClaim[] = [];
  const seen = new Set<string>();
  const push = (kind: ScriptClaim["kind"], text: string, snippet: string, digits?: string) => {
    const key = `${kind}:${text.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      claims.push({ kind, text, snippet, ...(digits ? { digits } : {}) });
    }
  };

  const around = (m: RegExpExecArray, src: string) => {
    const start = Math.max(0, m.index - 30);
    const end = Math.min(src.length, m.index + m[0].length + 30);
    return `…${src.slice(start, end).trim()}…`;
  };

  // Years: 19xx / 20xx with a word boundary.
  const yearRe = /\b(1[89]\d{2}|20\d{2})\b/g;
  for (let m = yearRe.exec(script); m; m = yearRe.exec(script)) {
    push("year", m[1], around(m, script));
  }

  // Numbers with anchoring symbols/units: $4, 40%, 1.2 million, 300 people.
  const numRe =
    /\b(\$\s?\d[\d,.]*|\d[\d,.]*\s?(?:%|percent)|\b\d[\d,.]*\s?(?:million|billion|thousand|km|kg|mph|km\/h|feet|meters?|metres?|miles|tons?|hours?|days?|years?|people|deaths?|casualt(?:ies|y)))\b/gi;
  for (let m = numRe.exec(script); m; m = numRe.exec(script)) {
    push("number", m[1].trim(), around(m, script));
  }

  // Spelled number + unit ("thirty days", "four hours a week"): the exact
  // shape LLM scripts use to dodge digit-based verification — same claim
  // quality risk as "30 days", so it is extracted with its digit form for
  // pack matching ("30" matches a pack that wrote "30 days").
  const spelledRe =
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\s+(hours?|minutes?|seconds?|days?|weeks?|months?|years?|percent|%|people|dollars?|pounds?|miles|km|tons?|million|billion|thousand)\b/gi;
  for (let m = spelledRe.exec(script); m; m = spelledRe.exec(script)) {
    const digits = String(SPELLED_NUMBERS[m[1].toLowerCase()] ?? "");
    push("number", m[0], around(m, script), digits || undefined);
  }

  // Proper nouns: consecutive Title-Case words, not sentence-initial, not
  // common sentence starters. Require ≥2 words OR 1 word followed by nothing
  // ambiguous — sequences only, to keep precision.
  const properRe = /(?<![.!?\n"]\s)(?<![.!?\n])([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)/g;
  for (let m = properRe.exec(script); m; m = properRe.exec(script)) {
    const words = m[1].split(/\s+/);
    if (words.every((w) => COMMON_PROPER_WORDS.has(w))) continue;
    push("proper-noun", m[1], around(m, script));
  }

  return claims;
}

/** Normalize text for containment matching: lowercase, strip punctuation. */
function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Fact lint: every extracted claim must be findable in the grounding pack.
 * Returns a warning per unmatched claim — these are the exact spots where the
 * script writer (LLM or human) invented a specific. Numbers match loosely
 * (digits appear anywhere in the pack); proper nouns match case-insensitively.
 */
export function factLint(script: string, groundingText: string): string[] {
  if (!script.trim() || !groundingText.trim()) return [];
  const pack = normalize(groundingText);
  const warnings: string[] = [];
  for (const claim of extractClaims(script)) {
    if (claim.kind === "number" || claim.kind === "year") {
      const digits = claim.digits ?? claim.text.replace(/[^\d]/g, "");
      if (digits && !pack.includes(digits) && !pack.includes(normalize(claim.text))) {
        warnings.push(
          `"${claim.text}" (${claim.snippet}) doesn't appear in your research — verify it or cut it.`,
        );
      }
    } else if (!pack.includes(normalize(claim.text))) {
      warnings.push(
        `"${claim.text}" (${claim.snippet}) isn't in your research sources — verify it or cut it.`,
      );
    }
  }
  return warnings.slice(0, 12); // cap the noise; the pattern is the signal
}

// ── Ungrounded persona-claim lint (fabrication guard) ───────────────────────

/**
 * Patterns that read as the narrator reporting a personal experiment or
 * measurement ("I tested seven tools for thirty days", "saved me four hours a
 * week"). When a script was generated WITHOUT research grounding there is
 * nothing backing these claims — they are invented specifics, the exact
 * texture fact-checkers and YouTube's "inauthentic content" reviewers punish.
 * Deliberately narrow: only experiment/measurement verbs ("tested", "timed"),
 * never general first-person activity ("I ran for two days" is a survival
 * story, not a lab report — the story contract's dramatized framing stays
 * legal). Runs only when grounding is OFF; with grounding, `factLint` does
 * the stronger claim-level job against the actual research pack.
 */
const FABRICATED_PERSONA_PATTERNS: { re: RegExp; hit: string }[] = [
  {
    // "I tested seven of the most popular AI tools for thirty days"
    re: /\bI (?:tested|measured|timed|tracked|benchmarked|experimented with)\b[^.!?]{0,80}?\b(?:for|over)\s+(?:a\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|thirty|sixty|ninety)\s+(?:full\s+)?(?:days?|weeks?|months?)\b/i,
    hit: "claims a personal test over a time period",
  },
  {
    // "saving me about three hours a week" / "gave back four hours a week"
    re: /\b(?:saves?|saved|saving|gave back|freed up)\s+(?:me\s+)?(?:about\s+|roughly\s+|around\s+|nearly\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:hours?|minutes?|days?)\b[^.!?]{0,30}?\b(?:a|per|each)\s+(?:week|day|month)\b/i,
    hit: "reports a time-saved measurement",
  },
  {
    // "timed every minute they saved me"
    re: /\b(?:timed|clocked)\s+(?:every|each)\s+(?:minute|second|hour)\b/i,
    hit: "claims minute-level timing of an experiment",
  },
];

/**
 * One warning per script naming the invented-measurement spot and both honest
 * fixes (ground it for real, or drop the measurement framing). Advisory only —
 * a fabricated persona is an authenticity risk, not a removal offense.
 */
export function lintFabricatedPersona(script: string): SafetyFinding[] {
  if (!script.trim() || !isLatinScript(script)) return [];
  for (const { re, hit } of FABRICATED_PERSONA_PATTERNS) {
    const m = script.match(re);
    if (m) {
      return [
        {
          rule: "fabricated-persona-claim",
          message: `The script ${hit} (“${m[0].trim()}”) but was written without research grounding — enable research so the numbers are real, or rewrite the claim without invented measurements.`,
        },
      ];
    }
  }
  return [];
}

// ── Title ↔ hook consistency (deceptive-practices guard) ────────────────────

/**
 * Markers that a script actually ORDERS its items (the deliverable a ranking
 * title promises). Single source: scriptCheck's ranking structure gate
 * reuses it. Precision-first — "first/second" alone are too common in plain
 * narration to count as an ordering.
 */
export const RANKING_ORDER_RE =
  /\b(?:number\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)|#\s?\d|worst|the\s+(?:winner|runner-up|top\s+pick)|takes?\s+the\s+(?:crown|top\s+spot)|top\s+of\s+(?:the|our)\s+list|coming\s+in\s+(?:at|in)|in\s+last\s+place|finally)\b/i;

const TITLE_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "of", "in", "on", "at", "to", "for",
  "with", "how", "why", "what", "this", "that", "is", "was", "you", "your",
  "it", "its", "he", "she", "they", "we", "i", "my", "me", "really", "actually",
  "secret", "truth", "story", "real", "best", "top", "new", "shocking",
]);

/**
 * Digit ↔ spelled-word bridge, shared by every count check so a title's
 * "5" and a script's "five" can never disagree about whether a promise was
 * kept (the live failure: title "5 rules", script "the five rules" — and
 * rule five never delivered; the digit lint fired for the wrong reason
 * while the real gap was the missing beat).
 */
export function spelledWordForDigits(digits: string): string | null {
  const n = Number(digits);
  if (!Number.isInteger(n)) return null;
  for (const [word, value] of Object.entries(SPELLED_NUMBERS)) {
    if (value === n) return word;
  }
  return null;
}

/**
 * Parse the count a title/subject promises: the first number (digit or
 * spelled word) that sits directly before a noun ("5 rules", "three
 * mistakes", "top 7 tools"). Returns the count and the noun it quantifies,
 * or null when the title makes no numeric list promise.
 */
export function parsePromisedCount(
  title: string,
): { count: number; noun: string } | null {
  const m = title.match(
    /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+([a-zA-Z]+)\b/,
  );
  if (!m) return null;
  const raw = m[1].toLowerCase();
  const count = /^\d+$/.test(raw) ? Number(raw) : (SPELLED_NUMBERS[raw] ?? NaN);
  if (!Number.isInteger(count) || count < 2 || count > 20) return null;
  return { count, noun: m[2].toLowerCase() };
}

/** Naive singular for the beat-marker search ("rules" → "rule"); plural
 *  forms the naive strip mangles ("ways" → "wa") still match via the raw
 *  noun alternative below. */
function singularize(noun: string): string {
  return noun.length > 3 && noun.endsWith("s") ? noun.slice(0, -1) : noun;
}

/**
 * Beat-marker count for the promised list noun: how far the script's
 * numbered enumeration actually reaches ("rule one … rule four" → 4).
 * Precision-first: only spelled/count-word markers right after the noun are
 * counted (the phrasing LLM listicles actually produce); a script with NO
 * markers of the noun returns 0 and the gate stays silent — an unnumbered
 * script is a structure problem for the mode's own gate, not provable
 * deception.
 */
export function countBeatMarkers(noun: string, script: string): number {
  const forms = [noun, singularize(noun)].filter((f) => f.length > 2);
  const words = Object.entries(SPELLED_NUMBERS)
    .filter(([, v]) => v >= 1 && v <= 20)
    .map(([w]) => w)
    .join("|");
  const markerRe = new RegExp(
    `\\b(?:${forms.join("|")})\\s+(?:#?\\d{1,2}|${words})\\b`,
    "gi",
  );
  const wordsRev = new Map(Object.entries(SPELLED_NUMBERS).map(([w, v]) => [w, v]));
  let max = 0;
  for (const m of script.matchAll(markerRe)) {
    const token = m[0].split(/\s+/).pop()!.toLowerCase().replace(/^#/, "");
    const value = /^\d+$/.test(token)
      ? Number(token)
      : (wordsRev.get(token) ?? NaN);
    if (Number.isInteger(value) && value >= 1 && value <= 20) max = Math.max(max, value);
  }
  return max;
}

/**
 * Title consistency lint: the hook (first seconds of narration) must deliver
 * what the title promised, or YouTube counts it as a deceptive practice.
 * Checks (a) every number in the title appears in the script (digit OR
 * spelled-out form), (b) enough of the title's content words appear in the
 * hook region, (c) ranking-shape titles get an actual ordering, and (d) a
 * numeric list promise ("5 rules") is actually delivered beat-for-beat.
 * Warnings only — a human judges phrasing better than any regex.
 */
export function lintTitleHook(title: string, script: string): string[] {
  const warnings: string[] = [];
  if (!title.trim() || !script.trim()) return warnings;

  // (a) numbers promised in the title must exist in the script — either as
  // digits or as the spelled word ("5" kept by "the five rules").
  const titleNums = title.match(/\d[\d,.]*/g) ?? [];
  const scriptNorm = normalize(script);
  for (const n of titleNums) {
    const digits = n.replace(/[^\d]/g, "");
    const spelled = spelledWordForDigits(digits);
    const digitsPresent = digits && scriptNorm.includes(digits);
    const spelledPresent = spelled
      ? new RegExp(`\\b${spelled}\\b`).test(scriptNorm)
      : false;
    if (digits && !digitsPresent && !spelledPresent) {
      warnings.push(
        `Title promises “${n}” but the script never says it — either work it in or change the title (deceptive-practices risk).`,
      );
    }
  }

  // (b) content-word overlap between title and the hook region (first
  // two sentences — what the viewer hears in the first seconds).
  const hookRegion = script.split(/(?<=[.!?。！？…])\s/).slice(0, 2).join(" ");
  const content = (s: string) =>
    normalize(s)
      .split(" ")
      .filter((w) => w.length > 2 && !TITLE_STOPWORDS.has(w));
  const titleWords = content(title);
  if (titleWords.length >= 3) {
    const hookWords = new Set(content(hookRegion));
    const matched = titleWords.filter((w) => hookWords.has(w)).length;
    if (matched / titleWords.length < 0.4) {
      warnings.push(
        `Hook barely overlaps the title (${matched}/${titleWords.length} content words) — make the first seconds confirm what the title promised.`,
      );
    }
  }

  // (c) ranking-shape deliverable: a title promising a RANKING must have an
  // actual ordering somewhere in the body — anecdotes about three tools is
  // bait the viewer clicks away from (and a deceptive-practices risk).
  if (/\b(?:ranked|ranking|rankings)\b/i.test(title) && !RANKING_ORDER_RE.test(script)) {
    warnings.push(
      "Title promises a ranking, but the script never orders anything — rank the entries (worst to best) or change the title (deceptive-practices risk).",
    );
  }

  // (d) numeric list promise: "5 rules" must actually walk through five
  // numbered beats. The audit can catch this too (deception category), but
  // the deterministic gate runs on every candidate and every title — free,
  // instant, and it feeds the revise loop's failure list.
  const promise = parsePromisedCount(title);
  if (promise) {
    const delivered = countBeatMarkers(promise.noun, script);
    if (delivered > 0 && delivered < promise.count) {
      const singular = singularize(promise.noun);
      warnings.push(
        `Title promises ${promise.count} ${promise.noun} but the script only delivers ${delivered} — add the missing ${singular}${promise.count - delivered === 1 ? "" : "s"} or change the count in the title (deceptive-practices risk).`,
      );
    }
  }
  return warnings;
}
