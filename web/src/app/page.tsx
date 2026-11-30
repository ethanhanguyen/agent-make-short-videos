"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Label,
  Select,
  Spinner,
  StepAccordion,
  StepContinue,
  TextArea,
  TextInput,
  Toggle,
} from "@/components/ui";
import { TaskCard, type TaskPhase } from "@/components/TaskCard";
import { ActivityPanel } from "@/components/ActivityPanel";
import { LANGUAGES, voicesFor } from "@/lib/voices";
import { estimateTaskCost, formatCost, type Pricing } from "@/lib/cost";
import {
  estimateNarrationSeconds,
  resolveVoiceProvider,
} from "@/lib/narration";
import {
  CREATE_GRID_IDLE,
  CREATE_GRID_RENDERING,
  DEFAULT_CLIP_DURATION_S,
  DEFAULT_FONT_SIZE,
  DEFAULT_SUBTITLE_POSITION,
  DEFAULT_VOICE_RATE,
  DEFAULT_MATCH_MATERIALS_TO_SCRIPT,
  DISCOVERY_CARD_STALE_HOURS,
  DISCOVERY_EVIDENCE_MAX_CHARS,
  DISCOVERY_EVIDENCE_MAX_TITLES,
  ENGINE_MAX_SCRIPT_PROMPT_CHARS,
  MAX_PARAGRAPH_OPTION,
  MAX_TERMS_UI,
  SOURCE_LABELS,
  TARGET_DURATION_MAX_S,
  TARGET_DURATION_MIN_S,
  USER_PROMPT_BUDGET_CHARS,
  VOICE_RATE_MAX,
  VOICE_RATE_MIN,
} from "@/lib/constants";
import { deriveClipDuration } from "@/lib/footage";
import type { ScriptMode } from "@/lib/scriptPrompts";
import {
  composeUserScriptPrompt,
  FOOTAGE_TERMS_HINT,
  QUALITY_CRITERIA,
  SCRIPT_MODE_HINTS,
  VARIANT_HINTS,
  autoModeForTopic,
  discoveryModeFor,
} from "@/lib/scriptPrompts";
import {
  checkNarrativeScript,
  checkRankingScript,
  countParagraphs,
  isHookOnlyScript,
  scriptStartsWithHook,
} from "@/lib/scriptCheck";
import {
  hashText,
  hoursSince,
  relativeAge,
  snapshotCopilotInputs,
  stalenessIssues,
  type CopilotInputs,
  type CopilotProvenance,
} from "@/lib/provenance";
import { lintTitleHook, scanScriptSafety, type SafetyScan } from "@/lib/scriptSafety";
import type { ScriptAudit } from "@/lib/audit";
import { DiscoverPanel } from "@/components/DiscoverPanel";
import { ScriptReview } from "@/components/ScriptReview";
import type { ScoredIdea } from "@/lib/discovery";
import type { GenerateTaskRequest, VideoAspect } from "@/lib/mpt";
import { Alert, describeHelperError } from "@/components/ui";

interface Health {
  engine: { ok: boolean; url: string; model?: string };
  config: { name: string; ok: boolean; hint: string; action?: { source: string } }[];
}

const ASPECTS: { value: VideoAspect; label: string }[] = [
  { value: "9:16", label: "9:16 · Portrait (TikTok/Reels)" },
  { value: "16:9", label: "16:9 · Landscape (YouTube)" },
  { value: "1:1", label: "1:1 · Square" },
];

const SOURCES = [
  { value: "auto", label: "Auto (best configured source)" },
  { value: "pixabay", label: "Pixabay (stock, free)" },
  { value: "coverr", label: "Coverr (stock, free)" },
  { value: "ofox", label: "OFox AI (generated, paid)" },
  { value: "pexels", label: "Pexels (legacy — keys no longer issued)" },
];

/** localStorage key for the topic + applied discovery idea pair (reload-safe). */
const TOPIC_STATE_KEY = "create:topic-v1";

/** Rough narration duration estimate — language/pause/pace aware. */
const estimateSeconds = (script: string, voiceRate: number) =>
  estimateNarrationSeconds(script, { voiceRate });

/** Create-page steps, in execution order. One open at a time. */
type CreateStep = "discover" | "topic" | "basics" | "copilot" | "advanced";

/** Single builder for the discovery context hint — used by BOTH the single
 *  script path and the variants path (previously duplicated inline). Carries
 *  the applied idea's hook/angle/why-now PLUS the matched news titles (the
 *  factual evidence that ranked it), capped for the script route's hint clamp. */
/** Human-readable warnings from a submit-time safety preflight payload
 *  (channel similarity + persona adherence). Empty-safe: a missing/null
 *  payload means "nothing to warn about". */
function preflightWarningsFrom(pf: unknown): string[] {
  if (!pf || typeof pf !== "object") return [];
  const o = pf as {
    similarity?: {
      findings?: { task_id: string; subject: string; overlapPct: number }[];
      hookRepeat?: { task_id: string; subject: string } | null;
    };
    persona?: { message: string }[];
  };
  const out: string[] = [];
  for (const f of o.similarity?.findings ?? []) {
    out.push(
      `${f.overlapPct}% of this script's phrasing repeats task ${f.task_id.slice(0, 8)} (“${f.subject}”) — change the angle or adjust the threshold in Settings.`,
    );
  }
  if (o.similarity?.hookRepeat) {
    out.push(
      `The hook opens the same way as task ${o.similarity.hookRepeat.task_id.slice(0, 8)} (“${o.similarity.hookRepeat.subject}”) — vary the opening to avoid the template-farm pattern.`,
    );
  }
  for (const f of o.persona ?? []) out.push(f.message);
  return out;
}

function buildContextHint(scored: ScoredIdea | null): string | undefined {  if (!scored) return undefined;
  const { idea, evidence } = scored;
  const news = evidence.news
    .slice(0, DISCOVERY_EVIDENCE_MAX_TITLES)
    .join(" | ")
    .slice(0, DISCOVERY_EVIDENCE_MAX_CHARS);
  return [
    `hook: ${idea.subject}`,
    `angle: ${idea.angle}`,
    `why now: ${idea.heat}`,
    news ? `evidence: ${news}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export default function CreatePage() {  const [health, setHealth] = useState<Health | null>(null);
  const [pricing, setPricing] = useState<Pricing | null>(null);

  // form state
  const [topic, setTopic] = useState("");
  const [language, setLanguage] = useState("en");
  const [aspect, setAspect] = useState<VideoAspect>("9:16");
  const [videoCount, setVideoCount] = useState(1);
  const [voice, setVoice] = useState(voicesFor("en")[0].value);
  const [subtitles, setSubtitles] = useState(true);
  // Voice pacing: 0.9–1.1 — slightly slower reads distinctly more human.
  const [voiceRate, setVoiceRate] = useState(DEFAULT_VOICE_RATE);

  // co-pilot state
  const [script, setScript] = useState("");
  const [scriptStatus, setScriptStatus] = useState<"none" | "loading" | "ready">("none");
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [terms, setTerms] = useState<string[]>([]);
  const [termsStatus, setTermsStatus] = useState<"none" | "loading" | "ready">("none");
  const [termsError, setTermsError] = useState<string | null>(null);
  // Fused-generation outputs: title candidates (linted against the script at
  // generation time) and the footage probe verdict for the current terms.
  const [titles, setTitles] = useState<{ text: string; warnings: string[] }[]>([]);
  const [footageProbe, setFootageProbe] = useState<{
    source_label: string;
    results: { term: string; state: string; clips: number; usable_durations?: number[] }[];
    empty_terms: string[];
    error_terms?: string[];
    broadened?: { from: string; to: string; clips: number; rejected: string[] }[];
    terms?: string[];
    clip_duration?: number;
  } | null>(null);
  const [probeStatus, setProbeStatus] = useState<"idle" | "loading">("idle");
  const [probeError, setProbeError] = useState<string | null>(null);
  // Beat-aligned terms: exactly one visual term per script paragraph, in order.
  const [beatTerms, setBeatTerms] = useState(true);
  // Manual term curation: true once the user adds/edits/deletes a term —
  // regeneration then asks before overwriting hand work.
  const [termsEdited, setTermsEdited] = useState(false);
  const [confirmReplaceTerms, setConfirmReplaceTerms] = useState(false);
  // Inline chip editing state: index being renamed + its draft text.
  const [editingTermIndex, setEditingTermIndex] = useState<number | null>(null);
  const [editingTermValue, setEditingTermValue] = useState("");
  const [newTermValue, setNewTermValue] = useState("");

  // Provenance: which inputs produced the current co-pilot artifacts
  // (script + terms + variants). Compared live against page state so a topic
  // / context / settings change can never leave the script silently stale —
  // the user sees exactly what drifted (lib/provenance.ts).
  const [copilotProvenance, setCopilotProvenance] = useState<CopilotProvenance | null>(null);
  // True once the script text was touched by hand (generation, variant
  // promotion and hook inserts reset it) — drives the overwrite guard.
  const [scriptEdited, setScriptEdited] = useState(false);
  // Manual-topic shape routing: claim-dense typed topics auto-switch to the
  // ranking contract. `modeChoiceTopicRef` records the topic the last
  // EXPLICIT mode choice was made for — auto-routing runs for any other
  // topic, so choosing Narrative for the Titanic story never pins Narrative
  // onto the AI-tools ranking typed next. (A permanent boolean flag was the
  // audited bug: one early choice disabled routing for the whole session.)
  const modeChoiceTopicRef = useRef("");
  const [modeAutoNote, setModeAutoNote] = useState<string | null>(null);
  // Generation-loop artifacts: the winner's deterministic score and the
  // losing candidates (best-of-N), swappable until the script is hand-edited.
  const [scriptScore, setScriptScore] = useState<number | null>(null);
  const [alternates, setAlternates] = useState<
    { variant: string | null; script: string; score: number }[]
  >([]);
  const [confirmReplaceScript, setConfirmReplaceScript] = useState(false);
  // Which action the overwrite-confirm belongs to: the fix button and
  // Generate share the guard, so "Yes, regenerate" must dispatch back to
  // the action that triggered it.
  const [pendingFix, setPendingFix] = useState(false);
  // Last generation's prompt audit (what rode along to the engine, what the
  // 2000-char budget dropped) — surfaced in the co-pilot so budget drops are
  // never silent.
  const [promptAudit, setPromptAudit] = useState<{
    prompt_chars: number;
    context_hint_chars: number;
    dropped_blocks: string[];
    hard_clamped: boolean;
  } | null>(null);

  // Voice preview: one <audio> element driven imperatively; blobs cached
  // client-side per (voice, rate, text) so repeat clicks are instant.
  const [previewState, setPreviewState] = useState<"idle" | "loading" | "playing" | "error">("idle");
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewCacheRef = useRef<Map<string, string>>(new Map());

  // Script versions (variant workflow): parallel script+terms generation,
  // judged side-by-side before any render minutes are spent.
  interface ScriptVariant {
    id: string;
    label: string;
    script: string;
    terms: string[];
    issues: string[];
    error: string | null;
  }
  const [variants, setVariants] = useState<ScriptVariant[] | null>(null);
  const [variantsLoading, setVariantsLoading] = useState(false);
  const [activeVariant, setActiveVariant] = useState<"custom" | number>("custom");
  const [variantsError, setVariantsError] = useState<string | null>(null);
  // Hydration notice for the "Edit & re-render" entry point.
  const [editNotice, setEditNotice] = useState<string | null>(null);
  // True once the co-pilot was hydrated from a prior task — the submit is
  // then attributed as a re-edit in the ledger/activity log.
  const [reediting, setReediting] = useState(false);

  // enhancer / discovery
  const [enhance, setEnhance] = useState<{
    subjects: string[];
    terms: string[];
    hook: string;
  } | null>(null);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const [serperOk, setSerperOk] = useState<boolean | null>(null);

  // advanced
  const [paragraphNumber, setParagraphNumber] = useState(3);
  const [scriptPrompt, setScriptPrompt] = useState("");
  // Script mode: narrative enforces the story-beat structure via the engine's
  // system-prompt replacement; explainer keeps the legacy generic prompt.
  const [scriptMode, setScriptMode] = useState<ScriptMode>("narrative");
  // "auto" = server resolves the best keyed stock source per task
  // (generate route preflight). A concrete value is an explicit pin.
  const [source, setSource] = useState("auto");
  // Server-side resolution of "auto" (from the config GET's resolved
  // video_source) — feeds the live cost estimate until a task resolves again.
  const [autoResolvedSource, setAutoResolvedSource] = useState("");
  // Set once the user changes the source — blocks the config hydration from
  // overwriting an explicit in-session choice.
  const sourceTouchedRef = useRef(false);
  const [clipDuration, setClipDuration] = useState(DEFAULT_CLIP_DURATION_S);
  // Clip duration "auto": the cut length is derived from the script's
  // narration length (pacing ceiling) and the footage probe's measured
  // supply (engine discards sources shorter than a cut, so a big cut
  // shrinks the catalog). Editing the number switches to a manual pin.
  const [clipDurationAuto, setClipDurationAuto] = useState(true);
  // Submit-time automatic decisions, rendered so they are never silent:
  // source failover, broadened terms, the derived clip duration.
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [concatMode, setConcatMode] = useState<"random" | "sequential">("sequential");
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [subtitlePosition, setSubtitlePosition] = useState(DEFAULT_SUBTITLE_POSITION);
  const [bgmVolume, setBgmVolume] = useState(0.2);
  // Story ordering: visuals follow the script narration (engine forces
  // sequential concat in this mode). Default on — see docs/QUALITY.md.
  const [matchScript, setMatchScript] = useState(DEFAULT_MATCH_MATERIALS_TO_SCRIPT);
  // Optional live-web grounding for the script (one Serper query per run).
  // Unchecked = "auto": the server force-enables grounding on risky topics
  // (Settings → Monetization safety); checked/unchecked explicit states win.
  const [groundContext, setGroundContext] = useState(false);
  const [groundAutoNote, setGroundAutoNote] = useState<string | null>(null);
  // Monetization-safety state from the last script generation: the tier-2
  // LLM audit verdict, fact-lint warnings (grounding consistency) and the
  // number of research sources behind the script. The deterministic scan
  // itself is recomputed live on every edit — never stale.
  const [audit, setAudit] = useState<ScriptAudit | null>(null);
  const [factWarnings, setFactWarnings] = useState<string[]>([]);
  // Verdict of the last "Fix flagged issues" round (route fix_error) —
  // rendered under the button so a fix that ran but didn't improve is visible.
  const [fixError, setFixError] = useState<string | null>(null);
  const [groundingSourceCount, setGroundingSourceCount] = useState(0);
  // Why-now context from the applied discovery idea, carried into the script.
  // The field holds the chosen subject; the applied idea's keyword anchors
  // footage terms and its evidence shows in the context card. Detached only
  // by an explicit × , or a rewrite that no longer contains the anchor — the
  // text the idea last wrote into the field (its subject, or an enhance
  // variant picked from its evidence).
  const [appliedIdea, setAppliedIdea] = useState<ScoredIdea | null>(null);
  // When the discovery run that produced the applied idea happened (ISO
  // string from the discover results) — drives the card's age hint so a
  // "2-day-old story" can visibly age out of its own why-now framing.
  const [appliedAsOf, setAppliedAsOf] = useState("");
  const topicAnchorRef = useRef<string | null>(null);
  // Topic + applied idea survive a reload as one consistent pair. The save
  // effect waits for hydration so it never overwrites the stored pair with
  // the initial empty state.
  const [topicHydrated, setTopicHydrated] = useState(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(TOPIC_STATE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as {
          topic?: string;
          appliedIdea?: ScoredIdea | null;
          appliedAsOf?: string;
        };
        if (typeof saved.topic === "string") setTopic(saved.topic);
        const restoredIdea = saved.appliedIdea;
        if (restoredIdea) {
          setAppliedIdea(restoredIdea);
          // Confirm-topic seeds the script with the hook. The script itself
          // is not persisted, so re-stage the seed on reload to restore the
          // same post-confirm state (idempotent — never overwrites content).
          setScript((prev) => (prev.trim() ? prev : restoredIdea.idea.subject));
        }
        if (typeof saved.appliedAsOf === "string") setAppliedAsOf(saved.appliedAsOf);
        // The restored field text becomes the anchor so the card survives
        // edits that keep it.
        topicAnchorRef.current =
          typeof saved.topic === "string"
            ? saved.topic
            : (saved.appliedIdea?.idea.subject ?? null);
      }
    } catch {
      localStorage.removeItem(TOPIC_STATE_KEY); // corrupted → honest empty
    }
    setTopicHydrated(true);
  }, []);
  useEffect(() => {
    if (!topicHydrated) return;
    try {
      localStorage.setItem(
        TOPIC_STATE_KEY,
        JSON.stringify({ topic, appliedIdea, appliedAsOf }),
      );
    } catch {
      // Private mode / quota — topic stays in memory for this session.
    }
  }, [topicHydrated, topic, appliedIdea, appliedAsOf]);
  // Manual-topic shape routing: with no applied idea making the choice, the
  // topic text itself routes the contract — a claim-dense topic ("best X
  // ranked") gets the ranking contract instead of the story one. A visible
  // note names the switch; an explicit picker change (modeTouchedRef) is
  // never overridden.
  useEffect(() => {
    if (!topicHydrated) return;
    // An explicit choice made FOR this topic wins silently — including its
    // note (the user decided; no guidance needed).
    if (modeChoiceTopicRef.current === topic) return;
    const next = autoModeForTopic(topic);
    // The note explains the contract while auto-routing governs this topic
    // (not just the transition instant — a transition-scoped note is
    // cleared by this effect's own re-run after scriptMode settles).
    setModeAutoNote(
      next === "ranking"
        ? "Ranking topic detected — using the ranking contract (change it in the Delivery row)."
        : null,
    );
    if (next !== scriptMode) setScriptMode(next);
  }, [topicHydrated, topic, scriptMode]);
  // User prompt add-ons (co-pilot section): a not-to-do list and opt-in
  // quality bars, composed with the Advanced override into one user block.
  const [avoid, setAvoid] = useState("");
  // Quality bars default ON: they are strictly-good instructions (factual /
  // authentic / viral) — a knob the user has to discover and switch on is a
  // decision the pipeline should have made. Unchecking stays possible.
  const [criteria, setCriteria] = useState<string[]>(QUALITY_CRITERIA.map((c) => c.id));

  // Create-page steps: exactly one open at a time (null = all collapsed).
  const [openStep, setOpenStep] = useState<CreateStep | null>("discover");
  const toggleStep = (step: CreateStep) =>
    setOpenStep((cur) => (cur === step ? null : step));

  /** Client-side flow telemetry (step confirms, staleness accepts, overwrite
   *  confirms) — posts to /api/mpt/activity so the server-side log carries
   *  the same "no silent state change" trail as the API routes. Best effort:
   *  a telemetry failure warns to the console, never blocks the UI. */
  const flowLog = useCallback((action: string, input: string, detail: string) => {
    fetch("/api/mpt/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, input: input.slice(0, 120), detail }),
    }).catch((err) => console.warn("[flow] activity log failed:", err));
  }, []);

  /** Explicit step advance: open the next step and scroll its header into
   *  view after paint. The collapse/expand motion itself is the accordion's
   *  CSS grid-rows transition (ui.tsx). */
  const advanceTo = useCallback(
    (next: CreateStep, from: CreateStep) => {
      setOpenStep(next);
      flowLog("step_confirm", topic, `from:${from} to:${next}`);
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-step="${next}"]`);
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    },
    [flowLog, topic],
  );

  // Task phases reported by TaskCard (single source: the card's own poll).
  const [taskPhases, setTaskPhases] = useState<Record<string, TaskPhase>>({});
  const reportPhase = useCallback((id: string, phase: TaskPhase) => {
    setTaskPhases((prev) => (prev[id] === phase ? prev : { ...prev, [id]: phase }));
  }, []);

  // tasks
  const [tasks, setTasks] = useState<
    { id: string; subject: string; aspect: string; est?: string }[]
  >([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Channel-corpus preflight warnings from the last submit (similarity +
  // persona adherence) — visible next to the task list, never log-only.
  const [preflightWarn, setPreflightWarn] = useState<string[]>([]);
  // The task being re-rendered (from ?edit=) — sent as source_task_id so the
  // similarity preflight excludes its own snapshot (no self-match at 100%).
  const [editTaskId, setEditTaskId] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const r = await fetch("/api/mpt/health", { cache: "no-store" });
      setHealth(await r.json());
    } catch {
      setHealth({ engine: { ok: false, url: "unreachable" }, config: [] });
    }
  }, []);

  useEffect(() => {
    loadHealth();
    fetch("/api/mpt/ledger")
      .then((r) => r.json())
      .then((j) => j.pricing && setPricing(j.pricing))
      .catch(() => undefined);
    fetch("/api/mpt/config")
      .then((r) => r.json())
      .then((j) => {
        setSerperOk(Boolean(j?.webui?.serper_api_key));
        // Hydrate the material source so the form can never contradict what's
        // actually keyed up. An explicitly configured source pins the form;
        // a resolved (auto) default keeps the form on "auto" so later key
        // additions are followed. One-shot: an in-session choice wins over a
        // late config load.
        const cfgSource = j?.config?.video_source;
        const explicit = Boolean(j?.config?.video_source_explicit);
        setAutoResolvedSource(cfgSource ? String(cfgSource) : "");
        if (explicit && cfgSource && !sourceTouchedRef.current) setSource(String(cfgSource));
      })
      .catch(() => setSerperOk(null));
  }, [loadHealth]);

  /** One-click fix from the config-gap banner: switch the material source to
   *  the configured alternative. Immediate effect — the form sends it with
   *  the next task and task params override engine config, so no engine
   *  restart is needed (only KEY changes require one). Persistence to
   *  config.toml is best-effort; a failure is logged, never silent. */
  const applySourceFix = useCallback(
    async (next: string) => {
      sourceTouchedRef.current = true;
      setSource(next);
      try {
        const r = await fetch("/api/mpt/config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ video_source: next }),
        });
        if (!r.ok) console.error("[source-fix] config persist failed:", r.status);
      } catch (err) {
        console.error("[source-fix] config persist failed:", err);
      }
      await loadHealth();
    },
    [loadHealth],
  );

  const refreshTasks = useCallback(async () => {
    try {
      const [r, idxRes] = await Promise.all([
        fetch("/api/mpt/tasks?size=20", { cache: "no-store" }),
        fetch("/api/mpt/tasks-index", { cache: "no-store" }).catch(() => null),
      ]);
      const json = await r.json();
      const list = (json?.data?.tasks ?? []) as {
        task_id: string;
        state: number;
        created_at?: number;
      }[];
      const index = idxRes
        ? ((await idxRes.json())?.tasks ?? {}) as Record<string, { subject: string; aspect?: string }>
        : {};
      // Merge engine tasks with persisted subjects; terminal tasks (done/
      // failed) are kept so a page reload doesn't erase history.
      setTasks((prev) => {
        const byId = new Map(prev.map((t) => [t.id, t]));
        for (const t of list) {
          if (!byId.has(t.task_id)) {
            byId.set(t.task_id, {
              id: t.task_id,
              subject: index[t.task_id]?.subject ?? "Video",
              aspect: index[t.task_id]?.aspect ?? "",
            });
          }
        }
        return [...byId.values()];
      });
    } catch {
      /* engine offline — banner already shows it */
    }
  }, []);

  useEffect(() => {
    refreshTasks();
  }, [refreshTasks]);

  // "Edit & re-render": hydrate the co-pilot from a finished task's submit-time
  // snapshot (web/data/tasks-index.jsonl via GET /api/mpt/tasks-index).
  useEffect(() => {
    const editId = new URLSearchParams(window.location.search).get("edit");
    if (!editId) return;
    window.history.replaceState({}, "", window.location.pathname); // one-shot
    fetch("/api/mpt/tasks-index", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        const e = j?.tasks?.[editId];
        if (!e) {
          setEditNotice(`Task ${editId.slice(0, 8)} has no stored script snapshot to edit.`);
          return;
        }
        setTopic(e.subject ?? "");
        if (e.language) setLanguage(e.language);
        if (e.voice) setVoice(e.voice);
        if (e.script) {
          setScript(e.script);
          setScriptStatus("ready");
          // Reedit provenance: staleness checks tolerate the snapshot's
          // unknowns (the task index stores only script/terms/voice/
          // language) — the user explicitly chose this task to edit.
          setCopilotProvenance({
            topic: e.subject ?? "",
            appliedKeyword: null,
            appliedSubject: null,
            evidenceTitles: [],
            language: e.language ?? "",
            scriptMode: "narrative",
            paragraphNumber: 0,
            promptHash: "",
            at: Date.now(),
            source: "reedit",
          });
        }
        if (Array.isArray(e.terms) && e.terms.length > 0) {
          setTerms(e.terms);
          setTermsStatus("ready");
        }
        setEditNotice(`Editing the script and terms from task ${editId.slice(0, 8)} — tweak, then Generate video.`);
        setReediting(true);
        setEditTaskId(editId);
      })
      .catch(() => setEditNotice(`Could not load task ${editId.slice(0, 8)} for editing.`));
  }, []);

  const voices = useMemo(() => {
    const list = voicesFor(language).map((v) => ({
      value: v.value,
      label: v.label,
    }));
    if (!list.some((v) => v.value === voice)) setVoice(list[0].value);
    return list;
  }, [language]); // eslint-disable-line react-hooks/exhaustive-deps

  const runEnhance = async () => {
    if (!topic.trim()) return;
    setEnhancing(true);
    setEnhance(null);
    setEnhanceError(null);
    try {
      const contextHint = buildContextHint(appliedIdea);
      const r = await fetch("/api/mpt/enhance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic,
          language,
          // With a discovery idea applied, footage terms anchor on its
          // searchable keyword instead of the (longer) subject title, and
          // the variants stay grounded in its evidence instead of drifting
          // into generic rewrites.
          ...(appliedIdea ? { keyword: appliedIdea.idea.keyword } : {}),
          ...(contextHint ? { context_hint: contextHint } : {}),
        }),
      });
      const json = await r.json();
      if (json.error) setEnhanceError(json.error);
      else setEnhance(json);
    } catch (err) {
      setEnhanceError(err instanceof Error ? err.message : "network error");
    } finally {
      setEnhancing(false);
    }
  };

  /** Footage feasibility probe for the CURRENT terms — runs right after the
   *  script/terms exist, before any voiceover/render spend. Advisory: every
   *  outcome (ok/empty/failed/error) is surfaced in the co-pilot, none silent. */
  const runProbe = async (termsList: string[]) => {
    if (termsList.length === 0) return;
    setProbeStatus("loading");
    setProbeError(null);
    try {
      const r = await fetch("/api/mpt/probe-terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          terms: termsList,
          video_subject: topic,
          aspect,
          // Explicit source selection is respected; "auto" lets the route
          // resolve the best keyed source, same as the submit preflight.
          ...(source !== "auto" ? { source } : {}),
        }),
      });
      const j = await r.json();
      if (j.error) {
        setProbeError(j.error);
        setFootageProbe(null);
      } else if (Array.isArray(j.results)) {
        setFootageProbe(j);
        // Broadened terms are adopted as the working set — the submit must
        // send exactly the terms this verdict describes. Hand-curated terms
        // keep their edited guard (regeneration still asks), and every
        // replacement is shown in the verdict line below, never silent.
        if (Array.isArray(j.terms) && Array.isArray(j.broadened) && j.broadened.length > 0) {
          setTerms(j.terms as string[]);
        }
      } else {
        // A malformed response is a failure, not an empty verdict — surface
        // it, never render garbage as "0/N terms have clips".
        setProbeError("unexpected probe response");
        setFootageProbe(null);
      }
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : "network error");
      setFootageProbe(null);
    } finally {
      setProbeStatus("idle");
    }
  };

  /** One script pipeline run, shared by Generate and "Fix flagged issues":
   *  a fix re-runs the exact same request plus force_revise + the fact
   *  warnings currently on screen, so the revise round is diagnosed with
   *  the findings the user is looking at. */
  const runScriptCore = async (opts: { force?: boolean; forceRevise?: boolean }) => {
    const force = opts.force ?? false;
    const forceRevise = opts.forceRevise === true;
    if (!topic.trim()) return;
    // Overwrite guard (mirrors runTerms' terms guard): a hand-edited script
    // or curated terms are work — regeneration must never clobber them
    // silently. `force` comes from the inline confirmation.
    if (!force && (scriptEdited || termsEdited) && !confirmReplaceScript) {
      setPendingFix(forceRevise);
      setConfirmReplaceScript(true);
      return;
    }
    setPendingFix(false);
    setConfirmReplaceScript(false);
    setScriptStatus("loading");
    setScriptError(null);
    setFixError(null);
    const contextHint = buildContextHint(appliedIdea);
    // Snapshot BEFORE the await: these are the inputs the LLM actually saw,
    // even if the user edits something while the request is in flight.
    const provenance = snapshotCopilotInputs(liveInputs, "generate");
    try {
      const r = await fetch("/api/mpt/script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_subject: topic,
          video_language: language,
          paragraph_number: paragraphNumber,
          video_script_prompt: composedUserPrompt,
          // Unset (not false) = auto: the server force-enables grounding on
          // risky topics per the safety settings.
          ...(groundContext ? { ground_context: true } : {}),
          mode: scriptMode,
          voice_rate: voiceRate,
          ...(contextHint ? { context_hint: contextHint } : {}),
          // The applied idea's searchable keyword: claim-dense topics search
          // it as a second grounding lane (rankings need the entry-level
          // sources, not the title's phrasing).
          ...(appliedIdea ? { video_keyword: appliedIdea.idea.keyword } : {}),
          // Best-of-N: three variant candidates generated in parallel and
          // scored by the deterministic scorecard; the winner ships, the
          // losers come back as viewable alternatives.
          best_of_n: true,
          // Fix round: force one revise + send the fact warnings the review
          // panel is showing, so the revision targets them by name.
          ...(forceRevise ? { force_revise: true, fact_warnings: factWarnings } : {}),
        }),
      });
      const json = await r.json();
      if (json.error) {
        setScriptError(json.error);
        setScriptStatus("none");
      } else {
        setScript(json.script);
        setScriptStatus("ready");
        setScriptEdited(false);
        setScriptScore(json.scorecard?.score ?? null);
        setAlternates(json.alternates ?? []);
        // Fused generation returns beat-aligned terms + linted title
        // candidates alongside the script. Terms respect the curated-terms
        // guard (a hand edit is work, never silently replaced); with no fused
        // terms the beat-aligned terms route runs as before.
        setTitles(Array.isArray(json.titles) ? json.titles : []);
        if (Array.isArray(json.terms) && json.terms.length > 0 && !termsEdited) {
          setTerms(json.terms);
          setTermsStatus("ready");
          setTermsEdited(false);
          void runProbe(json.terms);
        } else if (beatTerms && !termsEdited && terms.length === 0) {
          // Beat-aligned terms need beats; the first finished draft is the
          // first moment terms can be right. Fetch once, only when there are
          // no curated terms to protect. Explicit script: the closure still
          // holds the pre-generation textarea.
          void runTerms(false, json.script);
        }
        setAudit(json.audit ?? null);
        setFactWarnings(json.factWarnings ?? []);
        setFixError(forceRevise ? (json.fix_error ?? null) : null);
        setGroundingSourceCount(json.sources?.length ?? 0);
        setGroundAutoNote(
          json.ground_auto
            ? json.claim_dense
              ? "Research grounding auto-enabled — claim-dense topic (rankings need real sources)."
              : `Research grounding auto-enabled — risky topic detected (${(json.risk_domains ?? []).join(", ")}).`
            : null,
        );
        setCopilotProvenance(provenance);
        // Prompt audit from the server's own composition — the UI renders
        // it so budget drops are visible, not log-only.
        setPromptAudit({
          prompt_chars: json.prompt_chars ?? 0,
          context_hint_chars: json.context_hint_chars ?? 0,
          dropped_blocks: json.dropped_blocks ?? [],
          hard_clamped: json.hard_clamped === true,
        });
      }
    } catch (err) {
      setScriptError(err instanceof Error ? err.message : "network error");
      setScriptStatus("none");
    }
  };
  const runScript = async (force = false) => runScriptCore({ force });
  /** "Fix flagged issues": the same pipeline with one diagnosed revise round
   *  forced on (even at a passing score) + a title regen for any failing
   *  candidate. Ships only by the route's improvement rule — never regresses. */
  const runFix = async (force = false) => runScriptCore({ force, forceRevise: true });

  /** scriptOverride: the fetch that just produced a fresh draft passes it in —
   *  the runScript closure still sees the pre-generation textarea. */
  const runTerms = async (force = false, scriptOverride?: string) => {
    const scriptText = scriptOverride ?? script;
    if (!scriptText.trim()) return;
    // Hand-curated terms are work — never overwrite them silently. `force`
    // comes from the inline confirmation, dodging stale-closure state.
    if (termsEdited && !force && !confirmReplaceTerms) {
      setConfirmReplaceTerms(true);
      return;
    }
    setConfirmReplaceTerms(false);
    setTermsStatus("loading");
    setTermsError(null);
    try {
      const r = await fetch("/api/mpt/terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_subject: topic,
          // The applied idea's searchable keyword produces better stock
          // searches than the hook sentence (discovery.ts:30 contract).
          ...(appliedIdea ? { keyword: appliedIdea.idea.keyword } : {}),
          video_script: scriptText,
          match_materials_to_script: matchScript,
          per_paragraph: beatTerms,
        }),
      });
      const json = await r.json();
      if (json.error) {
        setTermsError(json.error);
        setTermsStatus("none");
      } else {
        setTerms(json.terms ?? []);
        setTermsStatus("ready");
        setTermsEdited(false);
        // Fresh terms → fresh probe verdict (the previous one is stale).
        if ((json.terms ?? []).length > 0) void runProbe(json.terms);
      }
    } catch (err) {
      setTermsError(err instanceof Error ? err.message : "network error");
      setTermsStatus("none");
    }
  };

  /** Preview the selected voice: server synthesizes a short sample (fast
   *  edge-tts CLI path, engine audio-task fallback) and returns MP3 bytes.
   *  Client caches blobs per (voice, rate, text) so repeat clicks are free. */
  const runVoicePreview = async () => {
    if (previewState === "loading") return;
    setPreviewError(null);
    // Hear the script's own opening when there is one; else server default.
    const firstBeat = script.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean)[0] ?? "";
    const firstSentence = (firstBeat.match(/^[^.!?。！？…\[]*[.!?。！？…]/)?.[0] ?? firstBeat).trim();
    const key = `${voice}|${voiceRate}|${language}|${firstSentence}`;
    // Stop whatever is playing before (re)fetching.
    previewAudioRef.current?.pause();
    previewAudioRef.current = null;
    const cached = previewCacheRef.current.get(key);
    if (cached) {
      playPreviewBlob(cached);
      return;
    }
    setPreviewState("loading");
    try {
      const r = await fetch("/api/mpt/voice-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voice_name: voice,
          voice_rate: voiceRate,
          language,
          ...(firstSentence ? { text: firstSentence } : {}),
        }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j?.error ?? `preview failed (HTTP ${r.status})`);
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      previewCacheRef.current.set(key, url);
      playPreviewBlob(url);
    } catch (err) {
      setPreviewState("error");
      setPreviewError(err instanceof Error ? err.message : "voice preview failed");
    }
  };

  const playPreviewBlob = (url: string) => {
    const audio = new Audio(url);
    previewAudioRef.current = audio;
    audio.onplay = () => setPreviewState("playing");
    audio.onended = () => setPreviewState("idle");
    audio.onerror = () => {
      setPreviewState("error");
      setPreviewError("audio playback failed");
    };
    audio.play().catch((err) => {
      setPreviewState("error");
      setPreviewError(err instanceof Error ? err.message : "audio playback failed");
    });
  };

  /** Generate 2–3 full script versions in parallel (structural angle hints
   *  keep them genuinely different), then beat terms per version in parallel.
   *  Judged before rendering — visual alignment is decided on terms + script,
   *  not after minutes of render. */
  const runVariants = async () => {
    if (!topic.trim() || variantsLoading) return;
    setVariantsLoading(true);
    setVariantsError(null);
    const contextHint = buildContextHint(appliedIdea);
    // Same provenance contract as the single-script path: one snapshot covers
    // the whole run (every variant shares these inputs by construction).
    const provenance = snapshotCopilotInputs(liveInputs, "variant");
    setVariants(
      VARIANT_HINTS.map((v) => ({
        id: v.id,
        label: v.label,
        script: "",
        terms: [],
        issues: [],
        error: null,
      })),
    );
    setActiveVariant(0);
    try {
      // ONE grounding research for the whole variant run (the script route
      // re-runs Serper per call otherwise) — fetched here, passed to every
      // candidate. If the fetch fails, the per-call auto-grounding fallback
      // still applies (degraded, not broken).
      let groundingBlock = "";
      let groundingSources: { title: string; link: string }[] = [];
      if (groundContext) {
        try {
          const gr = await fetch("/api/mpt/grounding", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              video_subject: topic,
              ...(appliedIdea ? { video_keyword: appliedIdea.idea.keyword } : {}),
            }),
          }).then((r) => r.json());
          if (gr.error) throw new Error(gr.error);
          if (gr.block) {
            groundingBlock = gr.block;
            groundingSources = gr.sources ?? [];
          }
        } catch (err) {
          console.error("[grounding] variant run fell back to per-call research:", err);
        }
      }
      const scriptResults = await Promise.allSettled(
        VARIANT_HINTS.map((v) =>
          fetch("/api/mpt/script", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              video_subject: topic,
              video_language: language,
              paragraph_number: paragraphNumber,
              video_script_prompt: composedUserPrompt,
              // Pre-fetched grounding wins; the boolean is the fallback when
              // the shared fetch failed (each call re-researches itself).
              ...(groundingBlock
                ? { grounding_block: groundingBlock, grounding_sources: groundingSources }
                : groundContext
                  ? { ground_context: true }
                  : {}),
              mode: scriptMode,
              voice_rate: voiceRate,
              variant_hint: v.id,
              ...(contextHint ? { context_hint: contextHint } : {}),
              ...(appliedIdea ? { video_keyword: appliedIdea.idea.keyword } : {}),
            }),
          }).then(async (r) => {
            const j = await r.json();
            if (j.error) throw new Error(j.error);
            return j as {
              script: string;
              issues: string[];
              terms?: string[];
              prompt_chars?: number;
              context_hint_chars?: number;
              dropped_blocks?: string[];
              hard_clamped?: boolean;
            };
          }),
        ),
      );
      // Terms per successful variant, also in parallel (beat-aligned, one per
      // paragraph — the same judgment data the single path shows). The applied
      // idea's keyword anchors the search, same as the single path. Fused
      // script responses already carry their terms — those skip the extra
      // call entirely.
      const termResults = await Promise.allSettled(
        scriptResults.map((sr) =>
          sr.status !== "fulfilled"
            ? Promise.reject(sr.reason)
            : (sr.value.terms?.length ?? 0) > 0
              ? Promise.resolve(sr.value.terms as string[])
              : fetch("/api/mpt/terms", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  video_subject: topic,
                  ...(appliedIdea ? { keyword: appliedIdea.idea.keyword } : {}),
                  video_script: sr.value.script,
                  match_materials_to_script: matchScript,
                  per_paragraph: beatTerms,
                }),
              }).then(async (r) => {
                const j = await r.json();
                if (j.error) throw new Error(j.error);
                return (j.terms ?? []) as string[];
              }),
        ),
      );
      const next = VARIANT_HINTS.map((hint, i) => {
        const sr = scriptResults[i];
        const tr = termResults[i];
        return {
          id: hint.id,
          label: hint.label,
          script: sr.status === "fulfilled" ? sr.value.script : "",
          terms: tr.status === "fulfilled" ? tr.value : [],
          issues: sr.status === "fulfilled" ? sr.value.issues : [],
          error:
            sr.status === "rejected"
              ? sr.reason instanceof Error
                ? sr.reason.message
                : String(sr.reason)
              : tr.status === "rejected"
                ? tr.reason instanceof Error
                  ? tr.reason.message
                  : String(tr.reason)
                : null,
        };
      });
      setVariants(next);
      // The run's artifacts (any variant) share this provenance; the prompt
      // audit comes from the first successful script response.
      setCopilotProvenance(provenance);
      const firstOk = scriptResults.find((sr) => sr.status === "fulfilled");
      if (firstOk && firstOk.status === "fulfilled") {
        setPromptAudit({
          prompt_chars: firstOk.value.prompt_chars ?? 0,
          context_hint_chars: firstOk.value.context_hint_chars ?? 0,
          dropped_blocks: firstOk.value.dropped_blocks ?? [],
          hard_clamped: firstOk.value.hard_clamped === true,
        });
      }
      if (next.every((v) => v.error)) {
        setVariantsError(next[0]?.error ?? "variant generation failed");
      }
    } catch (err) {
      setVariantsError(err instanceof Error ? err.message : "variant generation failed");
    } finally {
      setVariantsLoading(false);
    }
  };

  /** Promote a variant into the main co-pilot (script + terms + beat gate). */
  const applyVariant = (i: number) => {
    const v = variants?.[i];
    if (!v || v.error) return;
    setScript(v.script);
    setTerms(v.terms);
    setTermsEdited(false);
    setScriptEdited(false);
    setConfirmReplaceTerms(false);
    setActiveVariant("custom");
    setScriptStatus("ready");
    setTermsStatus(v.terms.length ? "ready" : "none");
    // The promoted variant's terms are new to the co-pilot — its footage
    // verdict must be re-probed, the old one is stale.
    if (v.terms.length) void runProbe(v.terms);
    // Per-variant titles are not carried through promotion — no stale title
    // display from a script that is no longer on screen.
    setTitles([]);
    // The promoted variant carries the run's provenance — staleness checks
    // treat it exactly like a single-path generation (same inputs).
    setCopilotProvenance(
      copilotProvenance?.source === "variant"
        ? copilotProvenance
        : snapshotCopilotInputs(liveInputs, "variant"),
    );
    // Variant scripts carry no per-variant audit/fact trail — clear the
    // generation-scoped safety state so the panel never shows stale verdicts.
    setAudit(null);
    setFactWarnings([]);
    setFixError(null);
    setGroundingSourceCount(0);
  };

  const commitTermEdit = (index: number) => {
    const value = editingTermValue.trim().slice(0, 120);
    setEditingTermIndex(null);
    if (!value || terms[index] === value) return;
    setTerms(terms.map((t, j) => (j === index ? value : t)));
    setTermsEdited(true);
  };

  const addTerm = () => {
    const value = newTermValue.trim().slice(0, 120);
    if (!value || terms.length >= MAX_TERMS_UI) return;
    setTerms([...terms, value]);
    setTermsEdited(true);
    setNewTermValue("");
  };

  const submit = async () => {
    if (!topic.trim()) return;
    const submitContextHint = buildContextHint(appliedIdea);
    // Client-side safety pre-check for instant feedback — the server
    // re-scans and enforces this anyway (400), but a blocked render after
    // the cost estimate is the worse failure order.
    const policyHits = scanScriptSafety(script).policy;
    if (policyHits.length > 0) {
      setSubmitError(
        `Fix the policy problems in your script first: ${policyHits.map((f) => f.message).join(" ")}`,
      );
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setPreflightWarn([]);
    setSubmitNotice(null);
    const body: GenerateTaskRequest = {
      video_subject: topic.trim(),
      ...(script.trim() ? { video_script: script.trim() } : {}),
      ...(terms.length ? { video_terms: terms } : {}),
      video_language: language,
      video_aspect: aspect,
      video_count: videoCount,
      voice_name: voice,
      voice_rate: voiceRate,
      subtitle_enabled: subtitles,
      subtitle_position: subtitlePosition,
      font_size: fontSize,
      bgm_volume: bgmVolume,
      // "auto" omits the field — the server resolves the best keyed source
      // per task (STOCK_SOURCE_PREFERENCE) and records the decision.
      ...(source !== "auto" ? { video_source: source } : {}),
      video_clip_duration: Math.round(effectiveClipDuration * 10) / 10,
      clip_duration_auto: clipDurationAuto,
      video_concat_mode: concatMode,
      match_materials_to_script: matchScript,
      n_threads: 4,
      paragraph_number: paragraphNumber,
      reedit: reediting,
      ...(composedUserPrompt ? { video_script_prompt: composedUserPrompt } : {}),
      // Discovery carry-through: when no script is supplied the ENGINE writes
      // one, and it reads video_script_prompt only in that case
      // (app/services/task.py:373-379) — so this is the only way the
      // why-now framing reaches the engine-written path. With a script
      // supplied the field is inert.
      ...(submitContextHint ? { context_hint: submitContextHint } : {}),
      ...(reediting && editTaskId ? { source_task_id: editTaskId } : {}),
    };
    try {
      const r = await fetch("/api/mpt/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await r.json();
      if (!r.ok) {
        setSubmitError(json?.error ?? "submit failed");
        // A blocked preflight is not an error message — it's a named finding
        // list; surface it in the warnings panel too.
        if (json?.preflight) setPreflightWarn(preflightWarningsFrom(json.preflight));
        return;
      }
      setPreflightWarn(preflightWarningsFrom(json.safety_preflight));
      // Automatic decisions the server made for this task — each one is a
      // sentence, never a silent default.
      const notices: string[] = [];
      if (json.source_switched) {
        notices.push(
          `${SOURCE_LABELS[json.source_switched.from] ?? json.source_switched.from} had no clips for the footage terms — task switched to ${
            SOURCE_LABELS[json.source_switched.to] ?? json.source_switched.to
          }.`,
        );
      }
      if (Array.isArray(json.terms_broadened) && json.terms_broadened.length > 0) {
        notices.push(
          `${json.terms_broadened.length} footage term${json.terms_broadened.length === 1 ? "" : "s"} broadened for stock supply: ${json.terms_broadened
            .map((b: { from: string; to: string }) => `“${b.from}” → “${b.to}”`)
            .join(", ")}.`,
        );
      }
      if (json.clip_duration !== undefined) {
        notices.push(
          json.clip_duration_derivation
            ? `Clip duration auto: ${json.clip_duration}s (${Math.round(json.clip_duration_derivation.narration_seconds)}s narration, ${json.clip_duration_derivation.supply_seconds}s footage supply${json.clip_duration_derivation.supply_short ? ", supply short" : ""}).`
            : `Clip duration: ${json.clip_duration}s.`,
        );
      }
      if (notices.length > 0) setSubmitNotice(notices.join(" "));
      setTasks((t) => [
        {
          id: json.data.task_id,
          subject: topic.trim(),
          aspect,
          est: json.est_display as string | undefined,
        },
        ...t,
      ]);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "submit failed");
    } finally {
      setSubmitting(false);
    }
  };

  const blocking = health?.config.filter((c) => !c.ok) ?? [];
  const est = script ? estimateSeconds(script, voiceRate) : 0;

  // One composed user prompt: Advanced override + not-to-do list + quality
  // bars. Every script path (single, variants) and the submit share it.
  const composedUserPrompt = useMemo(
    () => composeUserScriptPrompt(scriptPrompt, avoid, criteria),
    [scriptPrompt, avoid, criteria],
  );
  const promptOverBudget = composedUserPrompt.length > USER_PROMPT_BUDGET_CHARS;

  // Live co-pilot inputs + staleness: the single source of truth for "does
  // the script still match what the user is looking at". voiceRate and
  // groundContext are deliberately not staleness keys — see
  // lib/provenance.ts for the reasoning.
  const liveInputs = useMemo(
    () =>
      ({
        topic,
        appliedKeyword: appliedIdea?.idea.keyword ?? null,
        appliedSubject: appliedIdea?.idea.subject ?? null,
        evidenceTitles: appliedIdea?.evidence.news ?? [],
        language,
        scriptMode,
        paragraphNumber,
        promptHash: hashText(composedUserPrompt),
      }) satisfies CopilotInputs,
    [topic, appliedIdea, language, scriptMode, paragraphNumber, composedUserPrompt],
  );
  // Freshness verdict for the co-pilot artifacts; empty while there is
  // nothing generated yet (or the artifact came from an explicit
  // "Edit & re-render" task, whose provenance the user chose).
  const staleness = useMemo(
    () =>
      copilotProvenance && script.trim()
        ? stalenessIssues(liveInputs, copilotProvenance)
        : [],
    [liveInputs, copilotProvenance, script],
  );

  // Live title↔script promise check — the scorecard's promise dimension,
  // recomputed on every edit so the review panel explains the score's missing
  // points (the audited case: score 80 with the ranking deliverable unmet and
  // nothing on screen saying why).
  const promiseWarnings = useMemo(
    () => (script.trim() ? lintTitleHook(topic, script) : []),
    [topic, script],
  );

  // Any task currently rendering → the form collapses to a sidebar (P6 grid).
  const anyTaskRunning = useMemo(
    () => Object.values(taskPhases).some((p) => p === "running"),
    [taskPhases],
  );

  // Live structural gate for contracted scripts — recomputed on every edit
  // (pure, local), so warnings never go stale after the user changes the text.
  // A script that is exactly the staged hook is a topic-step artifact, not a
  // draft: one "generate the full script" hint instead of three length scolds.
  const scriptIssues = useMemo(() => {
    if (scriptMode === "explainer" || !script.trim()) return [];
    const hook = appliedIdea?.idea.subject;
    if (hook && isHookOnlyScript(script, hook)) {
      return [
        "Only the staged hook is in the script — click Generate script to draft the full story around it.",
      ];
    }
    const input = { script, requestedParagraphs: paragraphNumber, voiceRate };
    return scriptMode === "ranking" ? checkRankingScript(input) : checkNarrativeScript(input);
  }, [script, scriptMode, paragraphNumber, voiceRate, appliedIdea]);

  // Live monetization-safety scan — recomputed on every edit, so the panel
  // always reflects the text that will actually be submitted. Policy hits
  // block the render (server re-checks and enforces); style hits warn.
  const safetyScan: SafetyScan = useMemo(
    () => (script.trim() ? scanScriptSafety(script) : { style: [], policy: [] }),
    [script],
  );

  // Adaptive clip duration recommendation — client-side preview of exactly
  // what the server derives at submit (same pure function, same inputs):
  // pacing ideal from the narration length, walked down until the probe's
  // measured footage supply covers it. The server re-derives authoritatively
  // at submit; this exists so the Advanced panel shows the value BEFORE any
  // spend instead of revealing it after.
  const clipRecommendation = useMemo(() => {
    if (!clipDurationAuto || !script.trim() || !footageProbe) return null;
    const usable = (footageProbe.results ?? []).flatMap(
      (r) => (Array.isArray(r.usable_durations) ? r.usable_durations : []),
    );
    if (usable.length === 0) return null;
    return deriveClipDuration(estimateNarrationSeconds(script, { voiceRate }), usable);
  }, [clipDurationAuto, script, footageProbe, voiceRate]);
  // The clip duration the submit actually sends.
  const effectiveClipDuration = clipDurationAuto
    ? clipRecommendation?.value ?? DEFAULT_CLIP_DURATION_S
    : clipDuration;

  // Live pre-flight cost estimate (only meaningful when pricing is loaded)
  const costEst = useMemo(() => {
    if (!pricing) return null;
    const seconds = script ? estimateNarrationSeconds(script, { voiceRate }) : undefined;
    return estimateTaskCost(
      {
        // "auto" prices with the server-resolved source; unset only when the
        // config hasn't loaded yet (estimateTaskCost falls back to pexels=free).
        video_source: source === "auto" ? autoResolvedSource || undefined : source,
        video_clip_duration: effectiveClipDuration,
        paragraph_number: paragraphNumber,
        video_count: videoCount,
        narration_seconds: seconds,
        script_chars: script.length,
        voice_provider: resolveVoiceProvider(voice),
      },
      pricing,
      health?.engine.model ?? "default",
    );
  }, [pricing, source, autoResolvedSource, effectiveClipDuration, paragraphNumber, videoCount, script, voiceRate, voice, health?.engine.model]);

  return (
    <div
      className={`mx-auto grid max-w-7xl grid-cols-1 gap-6 px-6 py-6 ${
        anyTaskRunning ? CREATE_GRID_RENDERING : CREATE_GRID_IDLE
      }`}
    >
      {/* ── Left: create form ─────────────────────────────── */}
      <div className="space-y-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:pr-2">
        {health && !health.engine.ok && (
          <div className="rounded-xl border border-warn/30 bg-warn/10 px-4 py-3 text-[12px] text-warn">
            Engine is not reachable at <code>{health.engine.url}</code>. Run{" "}
            <code>./dev.sh</code> in the repo root. Tasks can’t start until it’s up.
          </div>
        )}
        {health && health.engine.ok && blocking.length > 0 && (
          <div className="rounded-xl border border-warn/30 bg-warn/10 px-4 py-3 text-[12px] text-warn">
            <div className="mb-1 font-medium">Configuration gaps:</div>
            {blocking.map((b) => (
              <div key={b.name}>
                • <b>{b.name}</b> — {b.hint}{" "}
                {b.action && (
                  <>
                    <button
                      type="button"
                      className="underline"
                      onClick={() => applySourceFix(b.action!.source)}
                    >
                      Use {SOURCE_LABELS[b.action.source] ?? b.action.source} instead →
                    </button>{" "}
                  </>
                )}
                <a href="/settings" className="underline">
                  Fix in Settings →
                </a>
              </div>
            ))}
          </div>
        )}

        {/* Step 1 — Discover (one step open at a time; ✓ once an idea applied) */}
        <StepAccordion
          step="discover"
          title="Discover trending topics"
          complete={appliedIdea ? true : undefined}
          open={openStep === "discover"}
          onToggle={() => toggleStep("discover")}
        >
          <DiscoverPanel
            embedded
            serperOk={serperOk}
            appliedKeyword={appliedIdea?.idea.keyword ?? null}
            source={source}
            aspect={aspect}
            onApply={(scored, asOf) => {
              // The chosen subject (the title the user actually picked)
              // becomes the topic — it's what the script writer wants as
              // video_subject. The searchable keyword stays on the applied
              // idea and anchors footage terms instead. Applying enables web
              // grounding (the user can untoggle) and advances to the next
              // step. The run's asOf rides along so the card can age honestly.
              setTopic(scored.idea.subject);
              topicAnchorRef.current = scored.idea.subject;
              setAppliedIdea(scored);
              setAppliedAsOf(asOf);
              setGroundContext(true);
              // Shape routing: the idea's content type picks the script
              // contract, so the user never has to know the modes exist.
              setScriptMode(discoveryModeFor(scored.idea.type));
              // The idea made the explicit mode choice — scoped to this
              // topic: editing the topic re-arms auto-routing.
              modeChoiceTopicRef.current = scored.idea.subject;
              setModeAutoNote(null);
              setOpenStep("topic");
            }}
          />
        </StepAccordion>

        {/* Step 2 — Topic */}
        <StepAccordion
          step="topic"
          title="Topic or keyword *"
          complete={topic.trim().length > 0}
          open={openStep === "topic"}
          onToggle={() => toggleStep("topic")}
        >
          {/* Applied discovery context: the evidence card. The field holds
              the topic; this card shows the grounding that rides along with
              it into the script, plus the hook (the applied subject) with a
              one-click insert. Detached via × or a rewrite that drops the
              anchor. */}
          {appliedIdea && (
            <div
              data-testid="applied-idea"
              className="mb-2 rounded-lg border border-accent/30 bg-accent/5 px-3 py-2 text-[12px]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium leading-snug">{appliedIdea.idea.subject}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                    angle: {appliedIdea.idea.angle || "—"} · why now: {appliedIdea.idea.heat || "—"}
                    {" · "}evidence: {appliedIdea.evidence.news.length} news item
                    {appliedIdea.evidence.news.length === 1 ? "" : "s"}
                    {" · "}footage: {appliedIdea.footageClips} clip
                    {appliedIdea.footageClips === 1 ? "" : "s"}
                  </p>
                  {/* Time freshness: an applied idea is a snapshot of a
                      discovery run — past the card-stale window it visibly
                      ages and points back to Discover instead of silently
                      drifting out of date. */}
                  {(() => {
                    const age = appliedAsOf ? hoursSince(appliedAsOf, Date.now()) : null;
                    if (age === null) return null;
                    return (
                      <p className="mt-0.5 text-[11px] text-muted">
                        discovered {relativeAge(appliedAsOf, Date.now()) ?? "unknown time ago"}
                        {age > DISCOVERY_CARD_STALE_HOURS && (
                          <>
                            {" · "}
                            <button
                              type="button"
                              onClick={() => setOpenStep("discover")}
                              className="text-warn underline underline-offset-2"
                            >
                              stale — re-run Discover
                            </button>
                          </>
                        )}
                      </p>
                    );
                  })()}
                </div>
                <button
                  type="button"
                  aria-label="Detach discovery context"
                  onClick={() => {
                    setAppliedIdea(null);
                    setAppliedAsOf("");
                    topicAnchorRef.current = null;
                  }}
                  className="shrink-0 text-muted transition-opacity hover:opacity-70"
                >
                  ×
                </button>
              </div>
              {/* Hook prep: the subject IS the hook. Inserting it verbatim
                  opens the script; idempotent so it can never appear twice.
                  A punchier enhance hook (evidence-grounded) remains the
                  explicit alternative in the enhance results. */}
              {(() => {
                const hook = appliedIdea.idea.subject;
                const inScript = scriptStartsWithHook(script, hook);
                return (
                  <button
                    type="button"
                    disabled={inScript}
                    onClick={() => {
                      // Belt and braces: even if state shifted between
                      // render and click, never prepend a duplicate hook.
                      if (scriptStartsWithHook(script, hook)) return;
                      // A hook insert is a hand edit — it arms the overwrite
                      // guard for the next regeneration.
                      setScriptEdited(true);
                      setScript((prev) => (prev.trim() ? `${hook}\n\n${prev}` : hook));
                    }}
                    className="mt-1.5 text-[11px] text-accent underline underline-offset-2 disabled:text-muted disabled:no-underline"
                  >
                    {inScript ? "hook already in script" : "↓ insert as opening line"}
                  </button>
                );
              })()}
            </div>
          )}
          <Label hint={`${topic.length}/500`}>Topic or keyword *</Label>
          <TextArea
            rows={2}
            maxLength={500}
            placeholder="e.g. How AI is changing everyday life"
            value={topic}
            onChange={(e) => {
              const next = e.target.value;
              setTopic(next);
              // Keep the applied idea while the field still contains the
              // anchor — small refinements preserve the evidence context; a
              // rewrite that no longer contains it drops it.
              const anchor = topicAnchorRef.current;
              if (appliedIdea && (!anchor || !next.toLowerCase().includes(anchor.toLowerCase()))) {
                setAppliedIdea(null);
                setAppliedAsOf("");
              }
            }}
          />
          <div className="mt-2 flex items-center gap-2">
            <Button variant="ghost" onClick={runEnhance} disabled={enhancing || !topic.trim()}>
              {enhancing ? <Spinner /> : "✨"} Improve topic
            </Button>
          </div>
          {/* Explicit step commit: validates, snapshots provenance (the
              generation buttons read live state anyway) and advances with the
              collapse+expand accordion motion. */}
          <StepContinue
            label="Confirm topic →"
            disabled={!topic.trim()}
            onClick={() => {
              // Confirm = the topic step's job is done. Hand the co-pilot its
              // seed: stage the hook as the opening line. A system action, not
              // a hand edit — regeneration may replace it without the
              // overwrite prompt. Idempotent; the manual insert stays as the
              // fallback after the user clears the textarea.
              const hook = appliedIdea?.idea.subject;
              if (hook && !scriptStartsWithHook(script, hook)) {
                setScript((prev) => (prev.trim() ? `${hook}\n\n${prev}` : hook));
              }
              advanceTo("basics", "topic");
            }}
          />
          {enhanceError && (
            <Alert
              tone="error"
              className="mt-2"
              action={enhanceError.includes("LLM") ? { label: "Fix in Settings", href: "/settings" } : undefined}
            >
              {describeHelperError(enhanceError).message}
            </Alert>
          )}
          {enhance && (
            <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1" role="list" aria-label="Topic suggestions">
              {enhance.hook && (
                <div className="rounded-lg bg-accent/10 px-3 py-2 text-[12px] text-accent">
                  Hook: “{enhance.hook}”
                  <button
                    onClick={() => {
                      // Hand edit — arms the overwrite guard, same as the
                      // discovery hook insert.
                      setScriptEdited(true);
                      setScript((prev) =>
                        prev.trim() ? `${enhance.hook}\n\n${prev}` : (enhance.hook ?? ""),
                      );
                    }}
                    className="ml-2 underline transition-opacity hover:opacity-80"
                  >
                    insert into script
                  </button>
                </div>
              )}
              {enhance.subjects.map((s, i) => (
                <button
                  key={i}
                  onClick={() => {
                    // Enhanced variants are derived from the applied idea's
                    // evidence, so the card stays. The variant becomes the
                    // new anchor: refine it and the evidence holds; rewrite
                    // and it detaches.
                    setTopic(s);
                    topicAnchorRef.current = s;
                  }}
                  className="block w-full rounded-lg border border-border bg-surface2 px-3 py-1.5 text-left text-[12px] transition-colors hover:border-accent/50"
                >
                  {s}
                </button>
              ))}
              {enhance.terms.length > 0 && (
                <button
                  onClick={() => {
                    setTerms(enhance.terms);
                    setTermsEdited(true);
                  }}
                  className="text-[11px] text-accent underline"
                >
                  {terms.length === 0
                    ? `+ use suggested footage terms (${enhance.terms.length})`
                    : `↻ replace footage terms with the suggested ${enhance.terms.length}`}
                </button>
              )}
            </div>
          )}
        </StepAccordion>

        {/* Step 3 — Basics (defaults are always valid: neutral badge) */}
        <StepAccordion
          step="basics"
          title="Basics"
          open={openStep === "basics"}
          onToggle={() => toggleStep("basics")}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Language</Label>
              <Select
                value={language}
                onChange={setLanguage}
                options={LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
              />
            </div>
            <div>
              <Label>Aspect</Label>
              <Select value={aspect} onChange={(v) => setAspect(v as VideoAspect)} options={ASPECTS} />
            </div>
            <div>
              <Label>Videos</Label>
              <Select
                value={String(videoCount)}
                onChange={(v) => setVideoCount(Number(v))}
                options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n}` }))}
              />
            </div>
            <div>
              <Label>Voice</Label>
              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <Select value={voice} onChange={setVoice} options={voices} />
                </div>
                <Button
                  variant="ghost"
                  className="shrink-0 px-2"
                  title="Preview this voice on your script's opening line"
                  onClick={runVoicePreview}
                  disabled={previewState === "loading"}
                >
                  {previewState === "loading" ? <Spinner /> : previewState === "playing" ? "◼" : "▶"}
                </Button>
              </div>
              {previewState === "error" && previewError && (
                <Alert tone="error" className="mt-1.5">
                  {describeHelperError(previewError).message}
                </Alert>
              )}
            </div>
          </div>
          <div className="mt-2">
            <Toggle checked={subtitles} onChange={setSubtitles} label="Burn subtitles" />
          </div>
          <div className="mt-2">
            <Label hint={`${voiceRate.toFixed(2)}× — ${DEFAULT_VOICE_RATE} reads more human`}>Voice pace</Label>
            <input
              type="range"
              min={VOICE_RATE_MIN}
              max={VOICE_RATE_MAX}
              step={0.05}
              value={voiceRate}
              onChange={(e) => setVoiceRate(Number(e.target.value))}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
          <StepContinue label="Confirm setup →" onClick={() => advanceTo("copilot", "basics")} />
        </StepAccordion>

        {/* Step 4 — Script co-pilot (✓ once a script exists) */}
        <StepAccordion
          step="copilot"
          title="Script co-pilot"
          complete={script.trim().length > 0}
          open={openStep === "copilot"}
          onToggle={() => toggleStep("copilot")}
        >
          {editNotice && (
            <Alert tone="info" className="mb-3">
              {editNotice}
            </Alert>
          )}
          {/* Freshness banner: the co-pilot artifacts were generated for a
              different topic/context/settings than the user is looking at
              now. The issues name exactly what drifted — never a silent
              mismatch (live case: applying discovery idea #2 after
              generating the script for idea #1). */}
          {staleness.length > 0 && (
            <Alert tone="warn" className="mb-3">
              <div className="mb-1 font-medium">This script is out of date:</div>
              <ul className="list-disc pl-4">
                {staleness.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
              <div className="mt-1 flex items-center gap-3">
                <button
                  onClick={() => void runScript(true)}
                  className="underline"
                >
                  Regenerate now
                </button>
                <button
                  onClick={() => {
                    // Explicit acceptance: re-snapshot the current inputs so
                    // the banner clears — logged, never a silent pass.
                    setCopilotProvenance(snapshotCopilotInputs(liveInputs, copilotProvenance!.source));
                    flowLog("accept_stale", topic, staleness.join("; "));
                  }}
                  className="underline"
                >
                  Use as-is
                </button>
              </div>
            </Alert>
          )}
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium">Delivery</span>
            <div className="flex items-center gap-2">
              {script &&
                (isHookOnlyScript(script, appliedIdea?.idea.subject ?? "") ? (
                  // A staged seed is not a draft — never judge it with the
                  // quality gate's warn color.
                  <span className="text-[11px] text-faint">hook staged — no draft yet</span>
                ) : (
                  <span
                    className={`text-[11px] ${est < TARGET_DURATION_MIN_S || est > TARGET_DURATION_MAX_S ? "text-warn" : "text-ok"}`}
                  >
                    ≈ {est}s narration
                    {est > TARGET_DURATION_MAX_S
                      ? " — long for a short"
                      : est < TARGET_DURATION_MIN_S
                        ? " — short"
                        : ""}
                  </span>
                ))}
              <Select
                className="w-[9.5rem]"
                value={scriptMode}
                onChange={(v) => {
                  // Explicit user choice — scoped to THIS topic: a different
                  // topic re-arms auto-routing (see modeChoiceTopicRef).
                  modeChoiceTopicRef.current = topic;
                  setModeAutoNote(null);
                  setScriptMode(v as ScriptMode);
                }}
                options={[
                  { value: "narrative", label: "Narrative story" },
                  { value: "ranking", label: "Ranking / listicle" },
                  { value: "explainer", label: "Explainer" },
                ]}
              />
            </div>
          </div>
          <p className="-mt-1 mb-2 text-[11px] leading-relaxed text-muted">
            {SCRIPT_MODE_HINTS[scriptMode]}
          </p>
          {modeAutoNote && (
            <p className="-mt-1 mb-2 text-[11px] text-warn">{modeAutoNote}</p>
          )}
          <TextArea
            rows={script ? 6 : 3}
            placeholder="Empty = engine writes the script. Click Generate to draft one, then edit before rendering."
            value={script}
            onChange={(e) => {
              setScript(e.target.value);
              // Hand edit: arms the regeneration overwrite guard.
              setScriptEdited(true);
            }}
          />
          {/* Prompt audit: what actually rode along to the engine and what
              the 2000-char budget dropped — rendered, never log-only. */}
          {promptAudit && script.trim() && (
            <p className={`mt-1 text-[11px] ${promptAudit.dropped_blocks.length > 0 || promptAudit.hard_clamped ? "text-warn" : "text-faint"}`}>
              prompt {promptAudit.prompt_chars}/{ENGINE_MAX_SCRIPT_PROMPT_CHARS} chars · context {promptAudit.context_hint_chars} chars
              {promptAudit.dropped_blocks.length > 0
                ? ` · dropped: ${promptAudit.dropped_blocks.join(", ")} (budget)`
                : promptAudit.hard_clamped
                  ? " · hard-clamped (budget)"
                  : " · nothing dropped"}
            </p>
          )}
          {/* Generation-loop alternatives: the losing candidates from
              best-of-N. Swap is disabled once the script is hand-edited —
              an edit is work the swap must not clobber. The score lives in
              the Script review panel now. */}
          {alternates.length > 0 && script.trim() && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
              {scriptEdited ? (
                <span className="text-faint">alternatives hidden — you edited this draft</span>
              ) : (
                alternates.map((alt, i) => (
                  <button
                    key={alt.variant ?? i}
                    onClick={() => {
                      setAlternates([
                        ...alternates.filter((a) => a !== alt),
                        { variant: null, script, score: scriptScore ?? 0 },
                      ]);
                      setScript(alt.script);
                      setScriptScore(alt.score);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    className="text-muted underline-offset-2 hover:text-text hover:underline"
                  >
                    alt {i + 1} ({alt.score})
                  </button>
                ))
              )}
            </div>
          )}
          {/* ONE consolidated review list (severity-ordered, blocking pinned
              top) instead of four stacked alert boxes — see ScriptReview. */}
          {script.trim() && (
            <ScriptReview
              issues={scriptIssues}
              promiseWarnings={promiseWarnings}
              policy={safetyScan.policy}
              style={safetyScan.style}
              factWarnings={factWarnings}
              audit={audit}
              groundingSourceCount={groundingSourceCount}
              score={scriptScore}
              onFix={() => void runFix()}
              fixing={scriptStatus === "loading"}
              fixError={fixError}
            />
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="default"
              // No direct handler reference: runScript(force) — an event
              // object would count as force=true and bypass the overwrite
              // guard.
              onClick={() => void runScript()}
              disabled={scriptStatus === "loading" || !topic.trim()}
            >
              {scriptStatus === "loading" ? <Spinner /> : "📝"} Generate script
            </Button>
            <Button
              variant="ghost"
              onClick={() => runTerms()}
              disabled={termsStatus === "loading" || !script.trim()}
            >
              {termsStatus === "loading" ? <Spinner /> : "🏷"} Footage terms
            </Button>
          </div>
          {scriptError && (
            <Alert
              tone="error"
              className="mt-2"
              action={scriptError.includes("LLM") ? { label: "Fix in Settings", href: "/settings" } : undefined}
            >
              {describeHelperError(scriptError).message}
            </Alert>
          )}
          {termsError && (
            <Alert
              tone="error"
              className="mt-2"
              action={termsError.includes("LLM") ? { label: "Fix in Settings", href: "/settings" } : undefined}
            >
              {describeHelperError(termsError).message}
            </Alert>
          )}
          <div className="mt-1">
            <Toggle
              checked={beatTerms}
              onChange={setBeatTerms}
              label="Beat-aligned terms — one visual term per paragraph"
            />
          </div>
          {terms.length > 0 && beatTerms && script.trim() && terms.length !== countParagraphs(script) && (
            <p className="mt-2 text-[11px] text-warn">
              {terms.length} terms but {countParagraphs(script)} script beats — beat-aligned matching
              works best with exactly one term per paragraph.
            </p>
          )}
          {/* Fused-generation title candidates — linted against THIS script at
              generation time (title↔hook consistency moved from post-render
              to script time). Copy-paste ready for the upload. */}
          {titles.length > 0 && script.trim() && (
            <div className="mt-2 rounded-lg border border-border bg-surface2 p-3">
              <div className="text-[10px] uppercase tracking-wide text-muted">
                Suggested titles — checked against this script
              </div>
              {titles.map((t, i) => (
                <div key={i} className="mt-1.5">
                  <div className="flex items-start gap-2">
                    <div className="flex-1 text-[12px] leading-relaxed">{t.text}</div>
                    <button
                      onClick={() => navigator.clipboard.writeText(t.text)}
                      className="shrink-0 text-[11px] text-muted transition-colors hover:text-text"
                    >
                      copy
                    </button>
                  </div>
                  {t.warnings.map((w, j) => (
                    <div key={j} className="text-[11px] text-warn">• {w}</div>
                  ))}
                </div>
              ))}
            </div>
          )}
          {/* Footage probe verdict for the current terms — catches
              keyed-but-empty terms before any voiceover/render spend. */}
          {probeStatus === "loading" && (
            <p className="mt-1 text-[11px] text-muted">checking footage availability…</p>
          )}
          {probeError && (
            <p className="mt-1 text-[11px] text-warn">footage check failed: {probeError}</p>
          )}
          {footageProbe && probeStatus === "idle" && !probeError && (
            <>
              <p className={`mt-1 text-[11px] ${footageProbe.empty_terms.length > 0 ? "text-warn" : "text-ok"}`}>
                footage check ({footageProbe.source_label}):{" "}
                {footageProbe.results.filter((r) => r.state === "ok").length}/{footageProbe.results.length} terms have
                vertical clips
                {footageProbe.empty_terms.length > 0
                  ? ` — empty: ${footageProbe.empty_terms.join(", ")} (broaden or replace before rendering)`
                  : ""}
                {footageProbe.error_terms && footageProbe.error_terms.length > 0
                  ? ` — uncheckable (probe failed): ${footageProbe.error_terms.join(", ")}`
                  : ""}
              </p>
              {footageProbe.broadened && footageProbe.broadened.length > 0 && (
                <p className="mt-0.5 text-[11px] text-muted">
                  broadened for stock supply:{" "}
                  {footageProbe.broadened.map((b) => `“${b.from}” → “${b.to}”`).join(", ")}
                </p>
              )}
            </>
          )}
          {confirmReplaceTerms && termsEdited && (
            <Alert tone="warn" className="mt-2">
              Replace your {terms.length} edited term{terms.length === 1 ? "" : "s"} with a fresh
              generation?{" "}
              <button
                onClick={() => {
                  setConfirmReplaceTerms(false);
                  runTerms(true);
                }}
                className="underline"
              >
                Yes, replace
              </button>{" "}
              ·{" "}
              <button onClick={() => setConfirmReplaceTerms(false)} className="underline">
                Keep mine
              </button>
            </Alert>
          )}
          {confirmReplaceScript && (scriptEdited || termsEdited) && (
            <Alert tone="warn" className="mt-2">
              Regenerating overwrites your {scriptEdited ? "edited script" : "curated terms"}
              {scriptEdited && termsEdited ? " and terms" : ""}. Continue?{" "}
              <button
                onClick={() => {
                  setConfirmReplaceScript(false);
                  flowLog(
                    pendingFix ? "fix_over_edit" : "regen_over_edit",
                    topic,
                    scriptEdited ? "script" : "terms",
                  );
                  if (pendingFix) void runFix(true);
                  else void runScript(true);
                }}
                className="underline"
              >
                Yes, {pendingFix ? "fix anyway" : "regenerate"}
              </button>{" "}
              ·{" "}
              <button
                onClick={() => {
                  setConfirmReplaceScript(false);
                  setPendingFix(false);
                }}
                className="underline"
              >
                Keep mine
              </button>
            </Alert>
          )}
          {terms.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {terms.map((t, i) =>
                editingTermIndex === i ? (
                  <input
                    key={i}
                    autoFocus
                    value={editingTermValue}
                    onChange={(e) => setEditingTermValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitTermEdit(i);
                      if (e.key === "Escape") setEditingTermIndex(null);
                    }}
                    onBlur={() => commitTermEdit(i)}
                    className="w-40 rounded-md border border-accent/50 bg-surface px-2 py-1 text-[11px] outline-none"
                  />
                ) : (
                  <span
                    key={i}
                    className="group flex items-center gap-1 rounded-md bg-surface2 px-2 py-1 text-[11px] text-muted"
                  >
                    <button
                      onClick={() => {
                        setEditingTermIndex(i);
                        setEditingTermValue(t);
                      }}
                      title="Click to edit this term"
                      className="transition-colors hover:text-text"
                    >
                      {t}
                    </button>
                    <button
                      onClick={() => {
                        setTerms(terms.filter((_, j) => j !== i));
                        setTermsEdited(true);
                      }}
                      className="text-faint transition-colors hover:text-err"
                    >
                      ✕
                    </button>
                  </span>
                ),
              )}
            </div>
          )}
          <form
            className="mt-2 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              addTerm();
            }}
          >
            <TextInput
              placeholder={terms.length ? "Add a footage term…" : "Add the first footage term…"}
              value={newTermValue}
              onChange={(e) => setNewTermValue(e.target.value)}
              className="text-[12px]"
            />
            <Button variant="ghost" className="shrink-0 px-2" onClick={addTerm} disabled={!newTermValue.trim()}>
              +
            </Button>
          </form>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">{FOOTAGE_TERMS_HINT}</p>

          <StepContinue
            label="Script ready →"
            disabled={!script.trim()}
            onClick={() => advanceTo("advanced", "copilot")}
          />
        </StepAccordion>

        {/* Step 5 — Advanced (neutral: no completion contract) */}
        <StepAccordion
          step="advanced"
          title="Advanced options"
          open={openStep === "advanced"}
          onToggle={() => toggleStep("advanced")}
        >
          <div>
            <Label
              hint={
                scriptMode === "narrative"
                  ? "one paragraph = one story beat"
                  : scriptMode === "ranking"
                    ? "one paragraph = one ranked entry"
                    : undefined
              }
            >
              Script paragraphs
            </Label>
            <Select
              value={String(paragraphNumber)}
              onChange={(v) => setParagraphNumber(Number(v))}
              options={Array.from(
                { length: MAX_PARAGRAPH_OPTION },
                (_, i) => i + 1,
              ).map((n) => ({
                value: String(n),
                label: scriptMode === "narrative" ? `${n} beat${n > 1 ? "s" : ""}` : scriptMode === "ranking" ? `${n} entr${n > 1 ? "ies" : "y"}` : String(n),
              }))}
            />
          </div>
          <div>
            <Label hint={`${scriptPrompt.length}/${USER_PROMPT_BUDGET_CHARS} chars`}>
              Script prompt override
            </Label>
            <TextInput
              placeholder="e.g. punchy hooks, short sentences, no filler"
              value={scriptPrompt}
              onChange={(e) => setScriptPrompt(e.target.value)}
            />
          </div>
          {/* Not-to-do list + quality bars — composed with the override into
              one user prompt block (budget shown live). Lives in Advanced:
              the quality bars are default-on, so the primary flow never
              needs this unless the user is steering deliberately. */}
          <div>
            <Label hint={`${composedUserPrompt.length}/${USER_PROMPT_BUDGET_CHARS} chars`}>
              Not-to-do list
            </Label>
            <TextInput
              placeholder="e.g. no clichés, no statistics, never say “in today's world”"
              value={avoid}
              onChange={(e) => setAvoid(e.target.value)}
              maxLength={USER_PROMPT_BUDGET_CHARS}
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUALITY_CRITERIA.map((c) => {
                const on = criteria.includes(c.id);
                return (
                  <button
                    key={c.id}
                    title={c.block}
                    onClick={() =>
                      setCriteria((cur) =>
                        on ? cur.filter((x) => x !== c.id) : [...cur, c.id],
                      )
                    }
                    aria-pressed={on}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      on
                        ? "border-accent/50 bg-accent/10 text-accent"
                        : "border-border text-muted hover:border-accent/40"
                    }`}
                  >
                    {on ? "✓ " : "+ "}
                    {c.label}
                  </button>
                );
              })}
            </div>
            {promptOverBudget && (
              <Alert tone="warn" className="mt-2">
                Composed script prompt is {composedUserPrompt.length} chars — over the{" "}
                {USER_PROMPT_BUDGET_CHARS} budget (override + not-to-do + quality bars). The
                generator drops lowest-priority blocks first; trim here to keep control.
              </Alert>
            )}
          </div>
          {/* Manual version curation (power tool): 3 script versions with
              different structural angles, each with its own footage terms.
              Lives in Advanced — the primary flow is Generate (scored,
              best-of-N) + the alternatives row in the co-pilot. */}
          <div className="border-t border-border pt-3">
            <Button
              variant="default"
              onClick={runVariants}
              disabled={variantsLoading || !topic.trim()}
              title="Generate 3 script versions with different structural angles, each with its own footage terms — pick the best-aligned one before rendering"
            >
              {variantsLoading ? <Spinner /> : "🎲"} Generate versions (3 angles + terms)
            </Button>
            {variantsError && (
              <Alert
                tone="error"
                className="mt-2"
                action={variantsError.includes("LLM") ? { label: "Fix in Settings", href: "/settings" } : undefined}
              >
                {describeHelperError(variantsError).message}
              </Alert>
            )}
            {variants && (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {variantsLoading && (
                    <span className="text-[11px] text-muted">Generating versions in parallel…</span>
                  )}
                  {variants.map((v, i) => (
                    <button
                      key={v.id}
                      onClick={() => setActiveVariant(i)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        activeVariant === i
                          ? "border-accent/50 bg-accent/10 text-accent"
                          : v.error
                            ? "border-err/30 text-err"
                            : "border-border text-muted hover:border-accent/40"
                      }`}
                    >
                      {v.label}
                      {!v.error && v.script && (
                        <span className="ml-1 text-faint">≈{estimateSeconds(v.script, voiceRate)}s</span>
                      )}
                    </button>
                  ))}
                </div>
                {typeof activeVariant === "number" && variants[activeVariant] && (
                  <div className="rounded-lg border border-border bg-surface2 p-3">
                    {variants[activeVariant].error ? (
                      <Alert tone="error">
                        {describeHelperError(variants[activeVariant].error ?? "").message}
                      </Alert>
                    ) : (
                      <>
                        <div className="whitespace-pre-wrap text-[12px] leading-relaxed text-text">
                          {variants[activeVariant].script || "…"}
                        </div>
                        {variants[activeVariant].issues.length > 0 && (
                          <div className="mt-2 text-[11px] text-warn">
                            {variants[activeVariant].issues.join(" · ")}
                          </div>
                        )}
                        {variants[activeVariant].terms.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {variants[activeVariant].terms.map((t, ti) => (
                              <span
                                key={ti}
                                className="rounded-md bg-surface px-1.5 py-0.5 text-[10px] text-muted"
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="mt-2 flex items-center gap-2">
                          <Button
                            variant="primary"
                            className="px-3 py-1.5 text-[12px]"
                            onClick={() => applyVariant(activeVariant)}
                          >
                            Use this version
                          </Button>
                          {variants[activeVariant].terms.length > 0 && (
                            <span className="text-[10px] text-faint">
                              loads script + {variants[activeVariant].terms.length} beat terms
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          <div>
            <Label>Material source</Label>
            <Select
              value={source}
              onChange={(v) => {
                sourceTouchedRef.current = true;
                setSource(v);
              }}
              options={SOURCES.map((s) => ({ value: s.value, label: s.label }))}
            />
          </div>
          <div>
            <Toggle
              checked={matchScript}
              onChange={setMatchScript}
              label="Match visuals to script order"
            />
            <p className="mt-1 text-[11px] text-muted">
              Terms follow the narration chronologically and clips stay in story
              order. Concat mode is forced sequential while enabled.
            </p>
          </div>
          <div>
            <Toggle
              checked={groundContext}
              onChange={setGroundContext}
              label="Ground script in live web research (auto-enables on risky / claim-dense topics)"
            />
            {groundAutoNote && (
              <p className="mt-1 text-[11px] text-warn">{groundAutoNote}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label hint={`${effectiveClipDuration}s${clipDurationAuto ? " · auto" : ""}`}>
                Clip duration
              </Label>
              <TextInput
                type="number"
                min={1}
                max={15}
                step={0.5}
                value={effectiveClipDuration}
                onChange={(e) => {
                  // Editing the value switches to a manual pin — the auto
                  // derivation is a default, never a fight with the user.
                  setClipDurationAuto(false);
                  setClipDuration(Number(e.target.value));
                }}
              />
              <p className="mt-1 text-[11px] text-muted">
                {clipDurationAuto ? (
                  clipRecommendation ? (
                    <>
                      auto: {clipRecommendation.value}s — {Math.round(clipRecommendation.narrationSeconds)}s
                      narration ÷ cut rhythm, walked down to the{" "}
                      {clipRecommendation.supplySeconds}s of footage the check found
                      {clipRecommendation.supplyShort ? " (supply short — source may fail over)" : ""}.
                    </>
                  ) : (
                    <>auto: {DEFAULT_CLIP_DURATION_S}s until the script + footage check exist.</>
                  )
                ) : (
                  <>
                    manual.{" "}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => setClipDurationAuto(true)}
                    >
                      back to auto
                    </button>
                  </>
                )}
              </p>
            </div>
            <div>
              <Label
                hint={matchScript ? "forced sequential by script matching" : undefined}
              >
                Concat mode
              </Label>
              <Select
                value={concatMode}
                onChange={(v) => setConcatMode(v as "random" | "sequential")}
                disabled={matchScript}
                options={[
                  { value: "sequential", label: "Sequential (narrative)" },
                  { value: "random", label: "Random" },
                ]}
              />
            </div>
            <div>
              <Label hint="px">Subtitle size</Label>
              <TextInput
                type="number"
                min={20}
                max={120}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
              />
            </div>
            <div>
              <Label>Subtitle position</Label>
              <Select
                value={subtitlePosition}
                onChange={setSubtitlePosition}
                options={[
                  { value: "two_thirds_bottom", label: "2/3 bottom (thumb-safe)" },
                  { value: "bottom", label: "Bottom" },
                  { value: "center", label: "Center" },
                  { value: "top", label: "Top" },
                ]}
              />
            </div>
          </div>
          <div>
            <Label hint={bgmVolume.toFixed(2)}>Background music volume</Label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={bgmVolume}
              onChange={(e) => setBgmVolume(Number(e.target.value))}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
        </StepAccordion>

        {/* Freshness gate on the money commit: the warning lives here, above
            the button the user actually spends render minutes with. The
            button stays enabled (cost + preflights still guard) — but a stale
            script is never submitted silently. */}
        {staleness.length > 0 && (
          <Alert tone="warn" className="mt-2">
            <b>Stale script:</b> {staleness[0]}
            {staleness.length > 1 ? ` (+${staleness.length - 1} more in the co-pilot)` : ""} —
            regenerate in the co-pilot or accept it there before rendering.
          </Alert>
        )}
        <Button
          variant="primary"
          className="w-full py-3 text-[14px]"
          onClick={submit}
          disabled={submitting || !topic.trim()}
        >
          {submitting ? <Spinner /> : "🎬"} Generate video
        </Button>
        {costEst && costEst.total > 0.05 && (
          <div className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-[11px] leading-relaxed text-warn">
            Estimated cost: <b>{formatCost(costEst.total)}</b> per video
            {costEst.notes.length > 0 && <> — {costEst.notes.join(" · ")}</>}
          </div>
        )}
        {costEst && costEst.total > 0 && costEst.total <= 0.05 && (
          <div className="text-center text-[11px] text-faint">
            Est. cost {formatCost(costEst.total)} per video — stock-footage pipeline, only LLM tokens
          </div>
        )}
        {submitError && (
          <Alert tone="error" className="mt-2">
            {describeHelperError(submitError).message}
          </Alert>
        )}
        {submitNotice && (
          <Alert tone="info" className="mt-2">
            {submitNotice}
          </Alert>
        )}
        {preflightWarn.length > 0 && (
          <Alert tone="warn" className="mt-2">
            <div className="mb-1 font-medium">Submitted with preflight warnings:</div>
            <ul className="list-disc pl-4">
              {preflightWarn.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </Alert>
        )}
      </div>

      {/* ── Right: task canvas ────────────────────────────── */}
      <div className="space-y-4">
        <ActivityPanel />
        {tasks.length === 0 && (
          <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border text-muted">
            <div className="text-3xl">🎬</div>
            <div className="mt-2 text-[13px]">Type a topic and hit Generate.</div>
            <div className="text-[12px] text-faint">
              Progress appears here — script, voiceover, materials, render.
            </div>
          </div>
        )}
        {tasks.map((t, i) => (
          <TaskCard
            key={t.id}
            taskId={t.id}
            subject={t.subject}
            aspect={t.aspect}
            estCost={t.est}
            autoOpen={i === 0}
            onPhaseChange={(phase) => reportPhase(t.id, phase)}
            onDeleted={() => {
              setTasks((list) => list.filter((x) => x.id !== t.id));
              setTaskPhases((prev) => {
                if (!(t.id in prev)) return prev;
                const next = { ...prev };
                delete next[t.id];
                return next;
              });
            }}
          />
        ))}
      </div>
    </div>
  );
}