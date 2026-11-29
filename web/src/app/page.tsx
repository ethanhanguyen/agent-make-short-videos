"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  DEFAULT_VOICE_RATE,
  DEFAULT_MATCH_MATERIALS_TO_SCRIPT,
  DEFAULT_STROKE_WIDTH,
  MAX_PARAGRAPH_OPTION,
  MAX_TERMS_UI,
  SUBTITLE_BOLD_FONT_SIZE,
  TARGET_DURATION_MAX_S,
  TARGET_DURATION_MIN_S,
  USER_PROMPT_BUDGET_CHARS,
  VOICE_RATE_MAX,
  VOICE_RATE_MIN,
} from "@/lib/constants";
import { MATERIAL_SOURCES, getSource } from "@/lib/sources";
import { isPickableSource, type StockCandidate, type TermSearchResult } from "@/lib/stockSearch";
import type { LocalMaterialFile, GenerateTaskRequest, VideoAspect } from "@/lib/mpt";
import type { ScriptMode } from "@/lib/scriptPrompts";
import { VARIANT_HINTS } from "@/lib/scriptPrompts";
import { checkNarrativeScript, countParagraphs } from "@/lib/scriptCheck";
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

/** Rough narration duration estimate — language/pause/pace aware. */
const estimateSeconds = (script: string, voiceRate: number) =>
  estimateNarrationSeconds(script, { voiceRate });

const SOURCE_OPTIONS = MATERIAL_SOURCES.map((s) => ({
  value: s.id,
  label: s.billable ? `${s.label} ⚠️ bills per clip` : s.label,
}));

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
  // Bold-subtitle preset: bumps the font size inside the 60–70 legibility
  // window (docs/QUALITY.md §4); stroke width is always sent ≥ 2.
  const [subtitleBold, setSubtitleBold] = useState(false);
  const [clipDuration, setClipDuration] = useState(4);
  const [concatMode, setConcatMode] = useState<"random" | "sequential">("sequential");
  const [fontSize, setFontSize] = useState(64);
  const [strokeWidth, setStrokeWidth] = useState(DEFAULT_STROKE_WIDTH);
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

  // Local materials (source === "local"): engine-stored clips, listed with
  // selection state (ordered = story order), deletable.
  const [materials, setMaterials] = useState<LocalMaterialFile[]>([]);
  const [materialsStatus, setMaterialsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [materialsError, setMaterialsError] = useState<string | null>(null);
  const [selectedMaterials, setSelectedMaterials] = useState<string[]>([]);
  const [uploadingMaterial, setUploadingMaterial] = useState(false);

  // Footage picker (stock sources): search candidates per term, pick the
  // best clip per beat, then render from the picked files (local source).
  const [footageResults, setFootageResults] = useState<TermSearchResult[] | null>(null);
  const [footageStatus, setFootageStatus] = useState<"idle" | "searching" | "ready" | "error">("idle");
  const [footageError, setFootageError] = useState<string | null>(null);
  const [picks, setPicks] = useState<Record<number, StockCandidate>>({});
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);

  const refreshMaterials = useCallback(async () => {
    setMaterialsStatus("loading");
    setMaterialsError(null);
    try {
      const r = await fetch("/api/mpt/materials", { cache: "no-store" });
      const json = await r.json();
      if (!r.ok) throw new Error(json?.error ?? "failed to list clips");
      const files = (json.files ?? []) as LocalMaterialFile[];
      setMaterials(files);
      // Default: everything selected, engine-sorted order. New uploads are
      // appended; manual selection is preserved once the user changes it.
      setSelectedMaterials((prev) => {
        if (prev.length === 0) return files.map((f) => f.file);
        const known = new Set(prev);
        return [...prev.filter((f) => files.some((x) => x.file === f)),
          ...files.filter((f) => !known.has(f.file)).map((f) => f.file)];
      });
      setMaterialsStatus("ready");
    } catch (err) {
      setMaterialsStatus("error");
      setMaterialsError(err instanceof Error ? err.message : "failed to list clips");
    }
  }, []);

  const uploadMaterial = async (file: File) => {
    setUploadingMaterial(true);
    setMaterialsError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await fetch("/api/mpt/materials", { method: "POST", body: form });
      const json = await r.json();
      if (!r.ok) throw new Error(json?.error ?? "upload failed");
      await refreshMaterials();
    } catch (err) {
      setMaterialsError(err instanceof Error ? err.message : "upload failed");
    } finally {
      setUploadingMaterial(false);
    }
  };

  const deleteMaterial = async (file: string) => {
    setMaterialsError(null);
    try {
      const r = await fetch(`/api/mpt/materials/${encodeURIComponent(file)}`, { method: "DELETE" });
      const json = await r.json();
      if (!r.ok) throw new Error(json?.error ?? "delete failed");
      setSelectedMaterials((prev) => prev.filter((f) => f !== file));
      await refreshMaterials();
    } catch (err) {
      setMaterialsError(err instanceof Error ? err.message : "delete failed");
    }
  };

  /** Search stock candidates for every footage term (current source/aspect). */
  const runFootageSearch = async () => {
    if (terms.length === 0 || footageStatus === "searching") return;
    setFootageStatus("searching");
    setFootageError(null);
    setPicks({});
    try {
      const r = await fetch("/api/mpt/footage-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          terms,
          source,
          aspect,
          min_duration: clipDuration,
        }),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json?.error ?? "footage search failed");
      setFootageResults(json.results as TermSearchResult[]);
      setFootageStatus("ready");
    } catch (err) {
      setFootageStatus("error");
      setFootageError(err instanceof Error ? err.message : "footage search failed");
    }
  };

  /** Upload every picked clip to the engine, then render from them. */
  const renderWithPicks = async () => {
    const chosen = Object.entries(picks).map(([i, c]) => ({
      term: terms[Number(i)] ?? "",
      provider: c.provider,
      url: c.url,
    }));
    if (chosen.length === 0 || picking) return;
    setPicking(true);
    setPickError(null);
    try {
      const r = await fetch("/api/mpt/footage-pick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ picks: chosen }),
      });
      const json = await r.json();
      if (!r.ok || !Array.isArray(json.files) || json.files.length === 0) {
        const fail = (json?.failures ?? [{}])[0]?.error;
        throw new Error(fail || "no picked clip could be saved");
      }
      if (json.failures?.length > 0) {
        setPickError(`${json.failures.length} clip(s) failed to download — they were skipped.`);
      }
      await submit({
        source: "local",
        materials: (json.files as string[]).map((f) => ({ url: f })),
        // Picked files already encode the story order; beat matching (which
        // needs generated terms) does not apply to a local render.
        matchScript: false,
        terms: [],
      });
      setFootageResults(null);
      setPicks({});
    } catch (err) {
      setPickError(err instanceof Error ? err.message : "pick render failed");
    } finally {
      setPicking(false);
    }
  };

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

  // Local materials are engine state — (re)load when the source becomes local
  // and after uploads/deletes via refreshMaterials().
  useEffect(() => {
    if (source === "local") refreshMaterials();
  }, [source, refreshMaterials]);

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
        }
        if (Array.isArray(e.terms) && e.terms.length > 0) {
          setTerms(e.terms);
          setTermsStatus("ready");
        }
        setEditNotice(`Editing the script and terms from task ${editId.slice(0, 8)} — tweak, then Generate video.`);
        setReediting(true);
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

  const runTerms = async (force = false) => {
    if (!script.trim()) return;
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
        setTermsEdited(false);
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
      const scriptResults = await Promise.allSettled(
        VARIANT_HINTS.map((v) =>
          fetch("/api/mpt/script", {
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
              variant_hint: v.id,
              ...(appliedIdea
                ? { context_hint: `angle: ${appliedIdea.angle} · why now: ${appliedIdea.heat}` }
                : {}),
            }),
          }).then(async (r) => {
            const j = await r.json();
            if (j.error) throw new Error(j.error);
            return j as { script: string; issues: string[] };
          }),
        ),
      );
      // Terms per successful variant, also in parallel (beat-aligned, one per
      // paragraph — the same judgment data the single path shows).
      const termResults = await Promise.allSettled(
        scriptResults.map((sr) =>
          sr.status !== "fulfilled"
            ? Promise.reject(sr.reason)
            : fetch("/api/mpt/terms", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  video_subject: topic,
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
    setConfirmReplaceTerms(false);
    setActiveVariant("custom");
    setScriptStatus("ready");
    setTermsStatus(v.terms.length ? "ready" : "none");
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

  const submit = async (
    overrides: {
      source?: string;
      materials?: { url: string }[];
      terms?: string[];
      matchScript?: boolean;
    } = {},
  ) => {
    if (!topic.trim()) return;
    setSubmitting(true);
    setSubmitError(null);
    const effectiveSource = overrides.source ?? source;
    const effectiveMatch = overrides.matchScript ?? matchScript;
    const effectiveTerms = overrides.terms ?? terms;
    const body: GenerateTaskRequest = {
      video_subject: topic.trim(),
      ...(script.trim() ? { video_script: script.trim() } : {}),
      ...(effectiveTerms.length ? { video_terms: effectiveTerms } : {}),
      ...(overrides.materials ? { video_materials: overrides.materials } : {}),
      video_language: language,
      video_aspect: aspect,
      video_count: videoCount,
      voice_name: voice,
      voice_rate: voiceRate,
      subtitle_enabled: subtitles,
      subtitle_position: subtitlePosition,
      font_size: subtitleBold ? SUBTITLE_BOLD_FONT_SIZE : fontSize,
      stroke_width: strokeWidth,
      bgm_volume: bgmVolume,
      video_source: effectiveSource,
      video_clip_duration: clipDuration,
      video_concat_mode: concatMode,
      match_materials_to_script: effectiveMatch,
      n_threads: 4,
      paragraph_number: paragraphNumber,
      reedit: reediting,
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

  /** Normal Generate click: local source sends the selected clips; anything
   *  else goes stock/AI as-is. */
  const submitDefault = async () => {
    if (source === "local") {
      if (selectedMaterials.length === 0) {
        setSubmitError("No clips selected — upload or select at least one clip.");
        return;
      }
      await submit({
        source: "local",
        materials: selectedMaterials.map((f) => ({ url: f })),
        matchScript: false,
        terms: [],
      });
    } else {
      await submit();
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
        </div>

        {/* Co-pilot */}
        <div className="rounded-xl border border-border bg-surface p-4">
          {editNotice && (
            <Alert tone="info" className="mb-3">
              {editNotice}
            </Alert>
          )}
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
              variant="default"
              onClick={runVariants}
              disabled={variantsLoading || !topic.trim()}
              title="Generate 3 script versions with different structural angles, each with its own footage terms — pick the best-aligned one before rendering"
            >
              {variantsLoading ? <Spinner /> : "🎲"} Generate versions
            </Button>
            <Button
              variant="ghost"
              onClick={() => runTerms()}
              disabled={termsStatus === "loading" || !script.trim()}
            >
              {termsStatus === "loading" ? <Spinner /> : "🏷"} Footage terms
            </Button>
          </div>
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
          {isPickableSource(source) && terms.length > 0 && (
            <FootagePicker
              results={footageResults}
              status={footageStatus}
              error={footageError}
              picks={picks}
              picking={picking}
              pickError={pickError}
              onSearch={runFootageSearch}
              onPick={(termIndex, candidate) =>
                setPicks((prev) => {
                  if (prev[termIndex] === candidate) {
                    const next = { ...prev };
                    delete next[termIndex];
                    return next;
                  }
                  return { ...prev, [termIndex]: candidate };
                })
              }
              onRender={renderWithPicks}
            />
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
              options={SOURCE_OPTIONS}
            />
            {(() => {
              const src = getSource(source);
              if (!src) return null;
              if (src.billable) {
                return (
                  <p className="mt-1 text-[11px] text-warn">
                    {src.hint} Configure its key in Settings. Estimate shows before render.
                  </p>
                );
              }
              if (src.kind !== "local") return <p className="mt-1 text-[11px] text-muted">{src.hint}</p>;
              return null;
            })()}
          </div>
          {source === "local" && (
            <LocalMaterialsPanel
              materials={materials}
              status={materialsStatus}
              error={materialsError}
              selected={selectedMaterials}
              uploading={uploadingMaterial}
              onToggle={(file) =>
                setSelectedMaterials((prev) =>
                  prev.includes(file) ? prev.filter((f) => f !== file) : [...prev, file],
                )
              }
              onMove={(file, dir) =>
                setSelectedMaterials((prev) => {
                  const i = prev.indexOf(file);
                  const j = i + dir;
                  if (i < 0 || j < 0 || j >= prev.length) return prev;
                  const next = [...prev];
                  [next[i], next[j]] = [next[j], next[i]];
                  return next;
                })
              }
              onUpload={uploadMaterial}
              onDelete={deleteMaterial}
              onRefresh={refreshMaterials}
            />
          )}
          <div>
            <Toggle
              checked={source === "local" ? false : matchScript}
              onChange={(v) => source !== "local" && setMatchScript(v)}
              label={
                source === "local"
                  ? "Match visuals to script order (n/a — your clip order is used)"
                  : "Match visuals to script order"
              }
            />
            {source !== "local" && (
              <p className="mt-1 text-[11px] text-muted">
                Terms follow the narration chronologically and clips stay in story
                order. Concat mode is forced sequential while enabled.
              </p>
            )}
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
              <Label hint={`${strokeWidth}px`}>Subtitle stroke</Label>
              <TextInput
                type="number"
                min={0}
                max={6}
                step={0.5}
                value={strokeWidth}
                onChange={(e) => setStrokeWidth(Number(e.target.value))}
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
          <Toggle
            checked={subtitleBold}
            onChange={setSubtitleBold}
            label={`Bold subtitles (${SUBTITLE_BOLD_FONT_SIZE}px — legible without sound)`}
          />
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
          onClick={submitDefault}
          disabled={
            submitting ||
            picking ||
            !topic.trim() ||
            (source === "local" && selectedMaterials.length === 0)
          }
        >
          {submitting || picking ? <Spinner /> : "🎬"} Generate video
        </Button>
        {source === "local" && selectedMaterials.length === 0 && (
          <p className="text-center text-[11px] text-warn">
            Local source: select or upload at least one clip below the source picker.
          </p>
        )}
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

/** "My clips" panel for video_source="local": upload, preview, order, delete. */
function LocalMaterialsPanel(props: {
  materials: LocalMaterialFile[];
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  selected: string[];
  uploading: boolean;
  onToggle: (file: string) => void;
  onMove: (file: string, dir: -1 | 1) => void;
  onUpload: (file: File) => void;
  onDelete: (file: string) => void;
  onRefresh: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <div className="rounded-lg border border-border bg-surface2 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[12px] font-medium">
          My clips ({props.selected.length}/{props.materials.length} selected — order = story order)
        </span>
        <div className="flex gap-1.5">
          <input
            ref={inputRef}
            type="file"
            accept="video/*,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              files.forEach(props.onUpload);
            }}
          />
          <Button variant="ghost" className="px-2 py-1 text-[11px]" onClick={() => inputRef.current?.click()} disabled={props.uploading}>
            {props.uploading ? <Spinner /> : "＋ Upload"}
          </Button>
          <Button variant="ghost" className="px-2 py-1 text-[11px]" onClick={props.onRefresh} disabled={props.status === "loading"}>
            ↻
          </Button>
        </div>
      </div>
      {props.error && <Alert tone="error" className="mb-2">{describeHelperError(props.error).message}</Alert>}
      {props.status === "loading" && <div className="py-2 text-center text-[11px] text-muted"><Spinner /></div>}
      {props.status === "ready" && props.materials.length === 0 && (
        <p className="py-2 text-center text-[11px] text-muted">
          No clips yet — upload mp4/webm/mov files (or images for slow-zoom scenes).
        </p>
      )}
      <div className="max-h-48 space-y-1 overflow-y-auto">
        {props.materials.map((m) => {
          const selected = props.selected.includes(m.file);
          return (
            <div key={m.file} className="flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1">
              <input
                type="checkbox"
                checked={selected}
                onChange={() => props.onToggle(m.file)}
                className="accent-[var(--color-accent)]"
              />
              <video
                src={`/api/mpt/material-stream/${encodeURIComponent(m.file)}`}
                className="h-8 w-14 shrink-0 rounded object-cover"
                muted
                preload="metadata"
              />
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted">{m.file}</span>
              <span className="shrink-0 text-[10px] text-faint">{(m.size / 1e6).toFixed(1)}MB</span>
              <button
                onClick={() => props.onMove(m.file, -1)}
                disabled={!selected}
                title="Move earlier"
                className="text-faint transition-colors hover:text-text disabled:opacity-30"
              >
                ↑
              </button>
              <button
                onClick={() => props.onMove(m.file, 1)}
                disabled={!selected}
                title="Move later"
                className="text-faint transition-colors hover:text-text disabled:opacity-30"
              >
                ↓
              </button>
              <button
                onClick={() => props.onDelete(m.file)}
                title="Delete clip"
                className="text-faint transition-colors hover:text-err"
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Candidate-clips picker: per beat, four previewable stock candidates; pick
 *  one (or leave it to the engine), then render all picks as a local task. */
function FootagePicker(props: {
  results: TermSearchResult[] | null;
  status: "idle" | "searching" | "ready" | "error";
  error: string | null;
  picks: Record<number, StockCandidate>;
  picking: boolean;
  pickError: string | null;
  onSearch: () => void;
  onPick: (termIndex: number, candidate: StockCandidate) => void;
  onRender: () => void;
}) {
  const pickedCount = Object.keys(props.picks).length;
  return (
    <div className="mt-3 rounded-lg border border-border bg-surface2 p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[12px] font-medium">Pick the best clips</div>
          <div className="text-[10px] text-faint">
            Preview candidates per term — the first hit is often not the best shot.
          </div>
        </div>
        <Button
          variant="ghost"
          className="shrink-0 px-2 py-1 text-[11px]"
          onClick={props.onSearch}
          disabled={props.status === "searching"}
        >
          {props.status === "searching" ? <Spinner /> : "🔍"} Search candidates
        </Button>
      </div>
      {props.error && <Alert tone="error" className="mt-2">{describeHelperError(props.error).message}</Alert>}
      {props.results && props.status === "ready" && (
        <div className="mt-3 space-y-3">
          {props.results.map((result, i) => (
            <div key={i}>
              <div className="mb-1 flex items-center gap-2">
                <span className="text-[11px] font-medium text-muted">{result.term}</span>
                {result.error ? (
                  <span className="text-[10px] text-warn">{result.error.message}</span>
                ) : result.candidates.length === 0 ? (
                  <span className="text-[10px] text-faint">no candidates — try broadening the term</span>
                ) : (
                  <span className="text-[10px] text-faint">
                    {result.candidates.length} candidate{result.candidates.length > 1 ? "s" : ""}{result.cached ? " · cached" : ""}
                  </span>
                )}
              </div>
              {result.candidates.length > 0 && (
                <div className="grid grid-cols-4 gap-1.5">
                  {result.candidates.map((c) => {
                    const picked = props.picks[i] === c;
                    return (
                      <button
                        key={c.url}
                        onClick={() => props.onPick(i, c)}
                        className={`group relative overflow-hidden rounded-md border transition-colors ${
                          picked ? "border-accent" : "border-border hover:border-accent/50"
                        }`}
                        title={`${c.width}×${c.height} · ${c.duration}s${c.creator ? ` · ${c.creator}` : ""}`}
                      >
                        <video
                          src={c.previewUrl}
                          className="aspect-video w-full bg-black object-cover"
                          muted
                          preload="metadata"
                        />
                        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/60 px-1 text-[9px] text-white">
                          {c.duration}s
                        </span>
                        {picked && (
                          <span className="absolute left-0.5 top-0.5 rounded bg-accent px-1 text-[9px] font-medium text-white">
                            ✓
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              className="px-3 py-1.5 text-[12px]"
              onClick={props.onRender}
              disabled={props.picking || pickedCount === 0}
            >
              {props.picking ? <Spinner /> : "🎬"} Render with {pickedCount} picked clip{pickedCount === 1 ? "" : "s"}
            </Button>
            <span className="text-[10px] text-faint">
              terms without a pick are skipped — picked clips play in order and repeat to cover the narration
            </span>
          </div>
          {props.pickError && <Alert tone="warn" className="mt-2">{props.pickError}</Alert>}
        </div>
      )}
    </div>
  );
}