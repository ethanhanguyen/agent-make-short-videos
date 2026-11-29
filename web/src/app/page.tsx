"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Collapsible,
  Label,
  Select,
  Spinner,
  TextArea,
  TextInput,
  Toggle,
} from "@/components/ui";
import { TaskCard } from "@/components/TaskCard";
import { ActivityPanel } from "@/components/ActivityPanel";
import { LANGUAGES, voicesFor } from "@/lib/voices";
import { estimateTaskCost, formatCost, type Pricing } from "@/lib/cost";
import {
  estimateNarrationSeconds,
  resolveVoiceProvider,
} from "@/lib/narration";
import {
  DEFAULT_MATCH_MATERIALS_TO_SCRIPT,
  MAX_PARAGRAPH_OPTION,
  TARGET_DURATION_MAX_S,
  TARGET_DURATION_MIN_S,
  USER_PROMPT_BUDGET_CHARS,
} from "@/lib/constants";
import type { ScriptMode } from "@/lib/scriptPrompts";
import { checkNarrativeScript } from "@/lib/scriptCheck";
import type { GenerateTaskRequest, VideoAspect } from "@/lib/mpt";
import { Alert, describeHelperError } from "@/components/ui";

interface Health {
  engine: { ok: boolean; url: string; model?: string };
  config: { name: string; ok: boolean; hint: string }[];
}

interface Idea {
  subject: string;
  angle: string;
  heat: string;
}

const ASPECTS: { value: VideoAspect; label: string }[] = [
  { value: "9:16", label: "9:16 · Portrait (TikTok/Reels)" },
  { value: "16:9", label: "16:9 · Landscape (YouTube)" },
  { value: "1:1", label: "1:1 · Square" },
];

const SOURCES = [
  { value: "pexels", label: "Pexels (stock, free)" },
  { value: "pixabay", label: "Pixabay (stock, free)" },
  { value: "coverr", label: "Coverr (stock, free)" },
];

/** Rough narration duration estimate — language/pause/pace aware. */
const estimateSeconds = (script: string, voiceRate: number) =>
  estimateNarrationSeconds(script, { voiceRate });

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
  const [voiceRate, setVoiceRate] = useState(0.95);

  // co-pilot state
  const [script, setScript] = useState("");
  const [scriptStatus, setScriptStatus] = useState<"none" | "loading" | "ready">("none");
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [terms, setTerms] = useState<string[]>([]);
  const [termsStatus, setTermsStatus] = useState<"none" | "loading" | "ready">("none");
  const [termsError, setTermsError] = useState<string | null>(null);
  // Beat-aligned terms: exactly one visual term per script paragraph, in order.
  const [beatTerms, setBeatTerms] = useState(true);

  // enhancer / discovery
  const [enhance, setEnhance] = useState<{
    subjects: string[];
    terms: string[];
    hook: string;
  } | null>(null);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const [niche, setNiche] = useState("");
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [ideasAsOf, setIdeasAsOf] = useState<string>("");
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [serperOk, setSerperOk] = useState<boolean | null>(null);

  // advanced
  const [paragraphNumber, setParagraphNumber] = useState(3);
  const [scriptPrompt, setScriptPrompt] = useState("");
  // Script mode: narrative enforces the story-beat structure via the engine's
  // system-prompt replacement; explainer keeps the legacy generic prompt.
  const [scriptMode, setScriptMode] = useState<ScriptMode>("narrative");
  const [source, setSource] = useState("pexels");
  const [clipDuration, setClipDuration] = useState(4);
  const [concatMode, setConcatMode] = useState<"random" | "sequential">("sequential");
  const [fontSize, setFontSize] = useState(64);
  const [subtitlePosition, setSubtitlePosition] = useState("two_thirds_bottom");
  const [bgmVolume, setBgmVolume] = useState(0.2);
  // Story ordering: visuals follow the script narration (engine forces
  // sequential concat in this mode). Default on — see docs/QUALITY.md.
  const [matchScript, setMatchScript] = useState(DEFAULT_MATCH_MATERIALS_TO_SCRIPT);
  // Optional live-web grounding for the script (one Serper query per run).
  const [groundContext, setGroundContext] = useState(false);
  // Why-now context from the applied discovery idea, carried into the script.
  const [appliedIdea, setAppliedIdea] = useState<Idea | null>(null);

  // tasks
  const [tasks, setTasks] = useState<
    { id: string; subject: string; aspect: string; est?: string }[]
  >([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/mpt/health")
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth({ engine: { ok: false, url: "unreachable" }, config: [] }));
    fetch("/api/mpt/ledger")
      .then((r) => r.json())
      .then((j) => j.pricing && setPricing(j.pricing))
      .catch(() => undefined);
    fetch("/api/mpt/config")
      .then((r) => r.json())
      .then((j) => setSerperOk(Boolean(j?.webui?.serper_api_key)))
      .catch(() => setSerperOk(null));
  }, []);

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
      const r = await fetch("/api/mpt/enhance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic, language }),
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

  const runDiscover = async () => {
    if (!niche.trim()) return;
    setDiscovering(true);
    setIdeas(null);
    setDiscoverError(null);
    try {
      const r = await fetch("/api/mpt/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ niche }),
      });
      const json = await r.json();
      if (json.error) {
        setDiscoverError(json.error);
        if (json.code === "serper_not_configured") setSerperOk(false);
      } else {
        setIdeas(json.ideas);
        setIdeasAsOf(json.asOf);
        setSerperOk(true);
      }
    } catch (err) {
      setDiscoverError(err instanceof Error ? err.message : "network error");
    } finally {
      setDiscovering(false);
    }
  };

  const runScript = async () => {
    if (!topic.trim()) return;
    setScriptStatus("loading");
    setScriptError(null);
    try {
      const r = await fetch("/api/mpt/script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_subject: topic,
          video_language: language,
          paragraph_number: paragraphNumber,
          video_script_prompt: scriptPrompt,
          ground_context: groundContext,
          mode: scriptMode,
          voice_rate: voiceRate,
          ...(appliedIdea
            ? {
                context_hint: `angle: ${appliedIdea.angle} · why now: ${appliedIdea.heat}`,
              }
            : {}),
        }),
      });
      const json = await r.json();
      if (json.error) {
        setScriptError(json.error);
        setScriptStatus("none");
      } else {
        setScript(json.script);
        setScriptStatus("ready");
      }
    } catch (err) {
      setScriptError(err instanceof Error ? err.message : "network error");
      setScriptStatus("none");
    }
  };

  const runTerms = async () => {
    if (!script.trim()) return;
    setTermsStatus("loading");
    setTermsError(null);
    try {
      const r = await fetch("/api/mpt/terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_subject: topic,
          video_script: script,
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
      }
    } catch (err) {
      setTermsError(err instanceof Error ? err.message : "network error");
      setTermsStatus("none");
    }
  };

  const submit = async () => {
    if (!topic.trim()) return;
    setSubmitting(true);
    setSubmitError(null);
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
      video_source: source,
      video_clip_duration: clipDuration,
      video_concat_mode: concatMode,
      match_materials_to_script: matchScript,
      n_threads: 4,
      paragraph_number: paragraphNumber,
      ...(scriptPrompt ? { video_script_prompt: scriptPrompt } : {}),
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
        return;
      }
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

  // Live structural gate for narrative scripts — recomputed on every edit
  // (pure, local), so warnings never go stale after the user changes the text.
  const scriptIssues = useMemo(
    () =>
      scriptMode === "narrative" && script.trim()
        ? checkNarrativeScript({ script, requestedParagraphs: paragraphNumber, voiceRate })
        : [],
    [script, scriptMode, paragraphNumber, voiceRate],
  );

  // Live pre-flight cost estimate (only meaningful when pricing is loaded)
  const costEst = useMemo(() => {
    if (!pricing) return null;
    const seconds = script ? estimateNarrationSeconds(script, { voiceRate }) : undefined;
    return estimateTaskCost(
      {
        video_source: source,
        video_clip_duration: clipDuration,
        paragraph_number: paragraphNumber,
        video_count: videoCount,
        narration_seconds: seconds,
        script_chars: script.length,
        voice_provider: resolveVoiceProvider(voice),
      },
      pricing,
      health?.engine.model ?? "default",
    );
  }, [pricing, source, clipDuration, paragraphNumber, videoCount, script, voiceRate, voice, health?.engine.model]);

  return (
    <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-6 py-6 lg:grid-cols-[420px_1fr]">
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
                <a href="/settings" className="underline">
                  Fix in Settings →
                </a>
              </div>
            ))}
          </div>
        )}

        {/* Discover */}
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-medium">Discover trending topics</span>
            <Badge tone={serperOk === false ? "warn" : "neutral"}>
              {serperOk === false ? "Serper key missing" : "Serper"}
            </Badge>
          </div>
          {serperOk === false && (
            <Alert tone="warn" action={{ label: "Fix in Settings", href: "/settings" }} className="mb-2">
              Topic discovery needs a free Serper API key (2,500 free queries at serper.dev).
            </Alert>
          )}
          <div className="flex gap-2">
            <TextInput
              placeholder="Your niche, e.g. AI tools"
              value={niche}
              onChange={(e) => setNiche(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && runDiscover()}
            />
            <Button onClick={runDiscover} disabled={discovering || !niche.trim()}>
              {discovering ? <Spinner /> : "Find"}
            </Button>
          </div>
          {discoverError && (
            <Alert
              tone="error"
              className="mt-2"
              action={discoverError.includes("Serper") ? { label: "Fix in Settings", href: "/settings" } : undefined}
            >
              {describeHelperError(discoverError).message}
            </Alert>
          )}
          {ideas && ideas.length > 0 && (
            <div className="mt-3 space-y-1.5">
              {ideas.map((idea, i) => (
                <button
                  key={i}
                  onClick={() => {
                    setTopic(idea.subject);
                    setAppliedIdea(idea); // angle/heat carried into the script
                  }}
                  className="fade-up block w-full rounded-lg border border-border bg-surface2 px-3 py-2 text-left transition-colors hover:border-accent/50"
                >
                  <div className="text-[13px] font-medium">{idea.subject}</div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] text-muted">
                    {idea.angle}
                    {idea.heat ? ` — 🔥 ${idea.heat}` : ""}
                  </div>
                </button>
              ))}
              {ideasAsOf && (
                <div className="text-right text-[10px] text-faint">
                  search signals as of {new Date(ideasAsOf).toLocaleTimeString()}
                </div>
              )}
            </div>
          )}
          {ideas && ideas.length === 0 && (
            <div className="mt-2 text-[11px] text-muted">
              No ideas surfaced — try a broader niche.
            </div>
          )}
        </div>

        {/* Topic */}
        <div className="rounded-xl border border-border bg-surface p-4">
          <Label hint={`${topic.length}/500`}>Topic or keyword *</Label>
          <TextArea
            rows={2}
            maxLength={500}
            placeholder="e.g. How AI is changing everyday life"
            value={topic}
            onChange={(e) => {
              setTopic(e.target.value);
              setAppliedIdea(null); // manual edit invalidates the idea context
            }}
          />
          <div className="mt-2 flex items-center gap-2">
            <Button variant="ghost" onClick={runEnhance} disabled={enhancing || !topic.trim()}>
              {enhancing ? <Spinner /> : "✨"} Improve topic
            </Button>
          </div>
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
            <div className="mt-3 space-y-1.5">
              {enhance.hook && (
                <div className="rounded-lg bg-accent/10 px-3 py-2 text-[12px] text-accent">
                  Hook: “{enhance.hook}”
                  <button
                    onClick={() =>
                      setScript((prev) =>
                        prev.trim() ? `${enhance.hook}\n\n${prev}` : (enhance.hook ?? ""),
                      )
                    }
                    className="ml-2 underline transition-opacity hover:opacity-80"
                  >
                    insert into script
                  </button>
                </div>
              )}
              {enhance.subjects.map((s, i) => (
                <button
                  key={i}
                  onClick={() => setTopic(s)}
                  className="block w-full rounded-lg border border-border bg-surface2 px-3 py-1.5 text-left text-[12px] transition-colors hover:border-accent/50"
                >
                  {s}
                </button>
              ))}
              {enhance.terms.length > 0 && (
                <button
                  onClick={() => setTerms(enhance.terms)}
                  className="text-[11px] text-accent underline"
                >
                  {terms.length === 0
                    ? `+ use suggested footage terms (${enhance.terms.length})`
                    : `↻ replace footage terms with the suggested ${enhance.terms.length}`}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Basics */}
        <div className="rounded-xl border border-border bg-surface p-4">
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
              <Select value={voice} onChange={setVoice} options={voices} />
            </div>
          </div>
          <div className="mt-2">
            <Toggle checked={subtitles} onChange={setSubtitles} label="Burn subtitles" />
          </div>
          <div className="mt-2">
            <Label hint={`${voiceRate.toFixed(2)}× — 0.95 reads more human`}>Voice pace</Label>
            <input
              type="range"
              min={0.8}
              max={1.2}
              step={0.05}
              value={voiceRate}
              onChange={(e) => setVoiceRate(Number(e.target.value))}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
        </div>

        {/* Co-pilot */}
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium">Script co-pilot</span>
            <div className="flex items-center gap-2">
              {script && (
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
              )}
              <Select
                className="w-[9.5rem]"
                value={scriptMode}
                onChange={(v) => setScriptMode(v as ScriptMode)}
                options={[
                  { value: "narrative", label: "Narrative story" },
                  { value: "explainer", label: "Explainer" },
                ]}
              />
            </div>
          </div>
          <TextArea
            rows={script ? 6 : 3}
            placeholder="Empty = engine writes the script. Click Generate to draft one, then edit before rendering."
            value={script}
            onChange={(e) => setScript(e.target.value)}
          />
          {scriptIssues.length > 0 && (
            <Alert tone="warn" className="mt-2">
              <div className="mb-1 font-medium">Script check:</div>
              <ul className="list-disc pl-4">
                {scriptIssues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            </Alert>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="default"
              onClick={runScript}
              disabled={scriptStatus === "loading" || !topic.trim()}
            >
              {scriptStatus === "loading" ? <Spinner /> : "📝"} Generate script
            </Button>
            <Button
              variant="ghost"
              onClick={runTerms}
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
          {terms.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {terms.map((t, i) => (
                <span
                  key={i}
                  className="group flex items-center gap-1 rounded-md bg-surface2 px-2 py-1 text-[11px] text-muted"
                >
                  {t}
                  <button
                    onClick={() => setTerms(terms.filter((_, j) => j !== i))}
                    className="text-faint transition-colors hover:text-err"
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Advanced */}
        <Collapsible title="Advanced options">
          <div>
            <Label
              hint={
                scriptMode === "narrative"
                  ? "one paragraph = one story beat"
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
                label: scriptMode === "narrative" ? `${n} beat${n > 1 ? "s" : ""}` : String(n),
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
          <div>
            <Label>Material source</Label>
            <Select
              value={source}
              onChange={setSource}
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
              label="Ground script in live web context (1 Serper query)"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label hint={`${clipDuration}s`}>Clip duration</Label>
              <TextInput
                type="number"
                min={1}
                max={15}
                value={clipDuration}
                onChange={(e) => setClipDuration(Number(e.target.value))}
              />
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
        </Collapsible>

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
            onDeleted={() => setTasks((list) => list.filter((x) => x.id !== t.id))}
          />
        ))}
      </div>
    </div>
  );
}