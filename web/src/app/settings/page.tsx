"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Label, Select, Spinner, TextArea, TextInput, Toggle } from "@/components/ui";
import type { EngineConfigView } from "@/lib/config";
import {
  parsePersona,
  personaValidationError,
  PERSONA_SIGNATURE_MAX_CHARS,
  PERSONA_TAKE_MAX_CHARS,
  PERSONA_VOICE_MAX_CHARS,
  type PersonaProfile,
} from "@/lib/persona";
import {
  DEFAULT_MAX_OVERLAP_PCT,
  DEFAULT_WINDOW_SIZE,
} from "@/lib/constants";
import {
  findOfoxPreset,
  ofoxPresetIdFromConfig,
  ofoxPresetPatch,
  OFOX_MODEL_PRESETS,
} from "@/lib/ofox";

interface ConfigResponse {
  config: EngineConfigView;
  webui: { serper_api_key: string; persona?: unknown; safety?: unknown };
}

interface Health {
  engine: { ok: boolean; url: string; model?: string };
  config: { name: string; ok: boolean; hint: string }[];
}

interface LedgerData {
  aggregate: {
    month: { llm: number; serper: number; tasks: number; total: number };
    allTime: { llm: number; serper: number; tasks: number; total: number };
    recordsThisMonth: number;
  };
  pricing: {
    llm_per_1m_tokens: Record<string, { input: number; output: number }>;
    video_sources_per_second: Record<string, number>;
    tts_per_1k_chars: Record<string, number>;
    serper_per_1k_queries: number;
  };
}

const fmt = (usd: number) =>
  usd === 0 ? "$0.00" : usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;

const PROVIDERS = [
  { value: "openai", label: "OpenAI / Vercel AI Gateway (OpenAI-compatible)" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "moonshot", label: "Moonshot Kimi" },
  { value: "gemini", label: "Google Gemini" },
];

const KEY_FIELDS: Record<
  string,
  { key: string; label: string; placeholder?: string; secret?: boolean }[]
> = {
  openai: [
    {
      key: "openai_api_key",
      label: "API key",
      secret: true,
      placeholder: "AI Gateway key or OpenAI sk-...",
    },
    {
      key: "openai_base_url",
      label: "Base URL",
      placeholder: "https://ai-gateway.vercel.sh/v1  (empty = api.openai.com/v1)",
    },
    {
      key: "openai_model_name",
      label: "Model id",
      placeholder: "e.g. zai/glm-5.3-flash (gateway) or gpt-4o-mini",
    },
  ],
  openrouter: [
    { key: "openrouter_api_key", label: "API key", secret: true, placeholder: "sk-or-..." },
    { key: "openrouter_model_name", label: "Model id", placeholder: "e.g. z-ai/glm-4.6" },
  ],
  deepseek: [
    { key: "deepseek_api_key", label: "API key", secret: true },
    { key: "deepseek_model_name", label: "Model id", placeholder: "deepseek-chat" },
  ],
  moonshot: [
    { key: "moonshot_api_key", label: "API key", secret: true },
    { key: "moonshot_model_name", label: "Model id", placeholder: "kimi-k2" },
  ],
  gemini: [
    { key: "gemini_api_key", label: "API key", secret: true },
    { key: "gemini_model_name", label: "Model id", placeholder: "gemini-2.0-flash" },
  ],
};

export default function SettingsPage() {
  const [data, setData] = useState<ConfigResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [ledger, setLedger] = useState<LedgerData | null>(null);
  const [pricesSaved, setPricesSaved] = useState(false);
  // OFox model preset (client-side state): hydrated from the live config,
  // saved as one atomic {model, bounds, resolution} patch.
  const [ofoxPreset, setOfoxPreset] = useState<string>(OFOX_MODEL_PRESETS[0].id);
  // Channel persona (monetization safety): structured {voice, takes,
  // signature} draft — hydrated from the live config, saved as one object.
  const [persona, setPersona] = useState<PersonaProfile>({ voice: "", takes: [], signature: "" });
  const [personaError, setPersonaError] = useState<string | null>(null);
  // Safety knobs (similarity preflight + auto-grounding), local draft until Save.
  const [similarity, setSimilarity] = useState({
    enabled: true,
    mode: "warn" as "warn" | "block",
    maxOverlapPct: DEFAULT_MAX_OVERLAP_PCT,
    windowSize: DEFAULT_WINDOW_SIZE,
  });
  const [groundingAutoRisky, setGroundingAutoRisky] = useState(true);

  useEffect(() => {
    Promise.all([
      fetch("/api/mpt/config")
        .then((r) => r.json())
        .then((cfg) => {
          if (cfg.error) setError(cfg.error);
          else {
            setData(cfg);
            setOfoxPreset(ofoxPresetIdFromConfig(cfg.config?.ofox_text_to_video_model));
            const p = parsePersona(cfg.webui?.persona);
            setPersona(p);
            const sim = (cfg.webui?.safety as { similarity?: Record<string, unknown> } | undefined)?.similarity ?? {};
            setSimilarity({
              enabled: sim.enabled !== false,
              mode: sim.mode === "block" ? "block" : "warn",
              maxOverlapPct: Number(sim.maxOverlapPct) || DEFAULT_MAX_OVERLAP_PCT,
              windowSize: Number(sim.windowSize) || DEFAULT_WINDOW_SIZE,
            });
            setGroundingAutoRisky(
              (cfg.webui?.safety as { grounding_auto_risky?: boolean } | undefined)?.grounding_auto_risky !== false,
            );
          }
        }),
      fetch("/api/mpt/health")
        .then((r) => r.json())
        .then(setHealth)
        .catch(() => undefined),
      fetch("/api/mpt/ledger")
        .then((r) => r.json())
        .then((j) => !j.error && setLedger(j))
        .catch(() => undefined),
    ]);
  }, []);

  if (!data) {
    return (
      <div className="flex items-center justify-center py-24 text-muted">
        {error ? <span className="text-err">{error}</span> : <Spinner />}
      </div>
    );
  }

  const c = data.config;
  const providerValues = c.providerValues[c.llm_provider] ?? {};

  const update = (mutator: (draft: ConfigResponse) => void) => {
    setData((d) => {
      if (!d) return d;
      const draft = JSON.parse(JSON.stringify(d)) as ConfigResponse;
      mutator(draft);
      return draft;
    });
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setPersonaError(personaValidationError(persona));
    if (personaValidationError(persona)) {
      setSaving(false);
      return;
    }
    try {
      const r = await fetch("/api/mpt/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          llm_provider: c.llm_provider,
          providerValues: { ...providerValues },
          video_source: c.video_source,
          pexels_api_keys: c.pexels_api_keys,
          pixabay_api_keys: c.pixabay_api_keys,
          coverr_api_keys: c.coverr_api_keys,
          subtitle_provider: c.subtitle_provider,
          video_codec: c.video_codec,
          ofox_api_key: c.ofox_api_key,
          ...ofoxPresetPatch(findOfoxPreset(ofoxPreset)),
          serper_api_key: data.webui.serper_api_key,
          persona,
          safety: {
            similarity,
            grounding_auto_risky: groundingAutoRisky,
          },
        }),
      });
      const json = await r.json();
      if (!r.ok) setError(json?.error ?? "save failed");
      else setSaved(true);
    } catch {
      setError("save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-6 py-8">
      {/* engine + validation status */}
      <div className="rounded-xl border border-border bg-surface p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[13px] font-medium">Engine status</span>
          {health?.engine.ok ? (
            <Badge tone="ok">● Running · {health.engine.url}</Badge>
          ) : (
            <Badge tone="err">● Offline · {health?.engine.url ?? "…"}</Badge>
          )}
        </div>
        <div className="space-y-1.5">
          {(health?.config ?? []).map((b) => (
            <div key={b.name} className="flex items-start gap-2 text-[12px]">
              {b.ok ? (
                <span className="text-ok">✓</span>
              ) : (
                <span className="text-warn">!</span>
              )}
              <span>
                <b>{b.name}</b>{" "}
                <span className={b.ok ? "text-muted" : "text-warn"}>{b.hint}</span>
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* LLM provider */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">LLM provider</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Used for scripts, footage terms and topic enhancement. One provider serves the
            engine and this app’s helper layer.
          </p>
        </div>
        <div>
          <Label>Provider</Label>
          <Select
            value={c.llm_provider}
            onChange={(v) => update((d) => { d.config.llm_provider = v; })}
            options={PROVIDERS}
          />
        </div>
        {KEY_FIELDS[c.llm_provider]?.map((f) => (
          <div key={f.key}>
            <Label>{f.label}</Label>
            <TextInput
              type={f.secret ? "password" : "text"}
              placeholder={f.placeholder}
              value={providerValues[f.key] ?? ""}
              onChange={(e) =>
                update((d) => {
                  d.config.providerValues[c.llm_provider] = {
                    ...d.config.providerValues[c.llm_provider],
                    [f.key]: e.target.value,
                  };
                })
              }
            />
          </div>
        ))}
        {c.llm_provider === "openai" && (
          <div className="rounded-lg bg-accent/10 px-3 py-2 text-[11px] leading-relaxed text-accent">
            Vercel AI Gateway preset: Base URL{" "}
            <code>https://ai-gateway.vercel.sh/v1</code>, model id like{" "}
            <code>zai/glm-5.3-flash</code>. Verify the exact gateway model id against the
            gateway’s <code>/v1/models</code>.
          </div>
        )}
      </section>

      {/* Materials */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">Video materials</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Stock footage source used when a task doesn’t override it.
          </p>
        </div>
        <div>
          <Label>Default source</Label>
          <Select
            value={c.video_source}
            onChange={(v) => update((d) => { d.config.video_source = v; })}
            options={[
              { value: "pixabay", label: "Pixabay" },
              { value: "coverr", label: "Coverr" },
              { value: "pexels", label: "Pexels (legacy — keys no longer issued)" },
              { value: "ofox", label: "OFox AI (generated, paid)" },
            ]}
          />
        </div>
        {(
          [
            ["pexels_api_keys", "Pexels API keys (legacy)", "legacy — Pexels no longer issues keys; prefer Pixabay/Coverr"],
            ["pixabay_api_keys", "Pixabay API keys", "key1, key2"],
            ["coverr_api_keys", "Coverr API keys", "key1, key2"],
          ] as const
        ).map(([key, label, placeholder]) => (
          <div key={key}>
            <Label hint="comma-separated = key rotation">{label}</Label>
            <TextInput
              type="password"
              placeholder={placeholder}
              value={c[key]}
              onChange={(e) => update((d) => { d.config[key] = e.target.value; })}
            />
          </div>
        ))}
        <p className="text-[11px] text-faint">
          Free keys:{" "}
          <a href="https://www.pexels.com/api/" target="_blank" className="underline">
            pexels.com/api
          </a>
          {" · "}
          <a href="https://pixabay.com/api/docs/" target="_blank" className="underline">
            pixabay.com/api/docs
          </a>
          {" · "}
          <a href="https://coverr.co/developers" target="_blank" className="underline">
            coverr.co/developers
          </a>
        </p>
      </section>

      {/* OFox AI generation */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">OFox AI footage (text-to-video)</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Generates a clip per script beat instead of searching stock libraries —
            unique visuals for any topic, billed per generated second (pay-as-you-go).
            A ~90s video costs ≈ ${(90 * findOfoxPreset(ofoxPreset).usdPerSecond).toFixed(2)} at
            the selected preset. The model, duration bounds and resolution always
            change together — mismatched pairs create guaranteed-failed paid tasks.
          </p>
        </div>
        <div>
          <Label hint="writes model + duration bounds + resolution together">Model preset</Label>
          <Select
            value={ofoxPreset}
            onChange={setOfoxPreset}
            options={OFOX_MODEL_PRESETS.map((p) => ({
              value: p.id,
              label: `${p.label} · ≈$${p.usdPerSecond.toFixed(3)}/s`,
            }))}
          />
        </div>
        <div>
          <Label hint="sk-of-…">OFox API key</Label>
          <TextInput
            type="password"
            placeholder="OFox API key"
            value={c.ofox_api_key}
            onChange={(e) => update((d) => { d.config.ofox_api_key = e.target.value; })}
          />
        </div>
        <p className="text-[11px] text-faint">
          Get a pay-as-you-go key at{" "}
          <a href="https://ofox.ai" target="_blank" className="underline">
            ofox.ai
          </a>{" "}
          — balance never expires. The engine reads its config at startup: run{" "}
          <code>./dev.sh</code> after saving.
        </p>
      </section>

      {/* Render */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">Subtitles &amp; render</h2>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Subtitle provider</Label>
            <Select
              value={c.subtitle_provider}
              onChange={(v) => update((d) => { d.config.subtitle_provider = v; })}
              options={[
                { value: "edge", label: "Edge TTS timestamps (free)" },
                { value: "whisper", label: "Local Whisper (~3GB download)" },
              ]}
            />
          </div>
          <div>
            <Label>Video codec</Label>
            <Select
              value={c.video_codec}
              onChange={(v) => update((d) => { d.config.video_codec = v; })}
              options={[
                { value: "h264_videotoolbox", label: "h264_videotoolbox (fast, macOS)" },
                { value: "libx264", label: "libx264 (default)" },
                { value: "h264_nvenc", label: "h264_nvenc (NVIDIA)" },
              ]}
            />
          </div>
        </div>
      </section>

      {/* Cost tracking */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">Cost tracking</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Measured spend (helper LLM calls, Serper) plus per-task estimates.
            The default stock-footage flow costs only LLM tokens — real money
            appears only with AI-generated materials or paid TTS.
          </p>
        </div>
        {ledger && (
          <div className="grid grid-cols-2 gap-3 text-[12px] sm:grid-cols-4">
            {(
              [
                ["LLM (month)", ledger.aggregate.month.llm],
                ["Serper (month)", ledger.aggregate.month.serper],
                ["Task estimates (month)", ledger.aggregate.month.tasks],
                ["All time", ledger.aggregate.allTime.total],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="rounded-lg border border-border bg-surface2 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-faint">{label}</div>
                <div className="mt-0.5 text-[15px] font-semibold tabular-nums">{fmt(v)}</div>
              </div>
            ))}
          </div>
        )}
        {ledger && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label hint="$/1M input tokens">LLM input price</Label>
              <TextInput
                type="number"
                step="0.01"
                value={ledger.pricing.llm_per_1m_tokens.default.input}
                onChange={(e) =>
                  setLedger((l) => {
                    if (!l) return l;
                    const next = JSON.parse(JSON.stringify(l)) as LedgerData;
                    next.pricing.llm_per_1m_tokens.default.input = Number(e.target.value) || 0;
                    return next;
                  })
                }
              />
            </div>
            <div>
              <Label hint="$/1M output tokens">LLM output price</Label>
              <TextInput
                type="number"
                step="0.01"
                value={ledger.pricing.llm_per_1m_tokens.default.output}
                onChange={(e) =>
                  setLedger((l) => {
                    if (!l) return l;
                    const next = JSON.parse(JSON.stringify(l)) as LedgerData;
                    next.pricing.llm_per_1m_tokens.default.output = Number(e.target.value) || 0;
                    return next;
                  })
                }
              />
            </div>
          </div>
        )}
        {ledger && (
          <div className="flex items-center gap-3">
            <Button
              variant="default"
              onClick={async () => {
                await fetch("/api/mpt/ledger", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ llm_per_1m_tokens: ledger.pricing.llm_per_1m_tokens }),
                });
                setPricesSaved(true);
                setTimeout(() => setPricesSaved(false), 3000);
              }}
            >
              Save prices
            </Button>
            {pricesSaved && <span className="text-[12px] text-ok">✓ Saved</span>}
          </div>
        )}
      </section>

      {/* Serper */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">Topic discovery (Serper)</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Optional. Enables trending-topic search. 2,500 free queries at{" "}
            <a href="https://serper.dev" target="_blank" className="underline">
              serper.dev
            </a>
            .
          </p>
        </div>
        <div>
          <Label>Serper API key</Label>
          <TextInput
            type="password"
            placeholder="serper.dev key"
            value={data.webui.serper_api_key}
            onChange={(e) =>
              update((d) => { d.webui.serper_api_key = e.target.value; })
            }
          />
        </div>
      </section>

      {/* Channel persona (monetization safety) */}
      <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">Channel persona</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            How you talk and what you believe — every script is written in this
            voice, with at least one of your takes stated. This is what makes a
            channel read as human rather than mass-produced, which is exactly
            what YouTube&apos;s &ldquo;inauthentic content&rdquo; review looks for.
          </p>
        </div>
        <div>
          <Label>Voice — mechanical style rules, not adjectives</Label>
          <TextArea
            rows={3}
            maxLength={PERSONA_VOICE_MAX_CHARS}
            placeholder="e.g. Present tense, second person, sentences under 12 words, one rhetorical question per beat."
            value={persona.voice}
            onChange={(e) => setPersona((p) => ({ ...p, voice: e.target.value }))}
          />
          <div className="mt-1 text-[11px] text-muted">
            {persona.voice.length}/{PERSONA_VOICE_MAX_CHARS} characters
          </div>
        </div>
        <div>
          <Label>Standing takes — one per line (minimum 3)</Label>
          <TextArea
            rows={4}
            placeholder={"Hype culture is a scam sold to desperate beginners\nCheap tools beat expensive gear every single time\nNobody reads manuals and everybody should"}
            value={persona.takes.join("\n")}
            onChange={(e) =>
              setPersona((p) => ({ ...p, takes: e.target.value.split("\n") }))
            }
          />
          <div className="mt-1 flex items-center justify-between text-[11px] text-muted">
            <span>{persona.takes.filter((t) => t.trim()).length} takes · each ≤{PERSONA_TAKE_MAX_CHARS} chars</span>
            <span>every script must surface at least one — the scanner checks</span>
          </div>
        </div>
        <div>
          <Label>Signature sign-off (optional but recommended)</Label>
          <TextInput
            maxLength={PERSONA_SIGNATURE_MAX_CHARS}
            placeholder="e.g. Anyway — that's the uncomfortable question."
            value={persona.signature}
            onChange={(e) => setPersona((p) => ({ ...p, signature: e.target.value }))}
          />
          <div className="mt-1 text-[11px] text-muted">
            The ritual line that closes every script — brand memory + comment trigger. The scanner checks it landed.
          </div>
        </div>
        {personaError && <div className="text-[12px] text-err">{personaError}</div>}
        <div className="text-[11px] text-muted">
          Empty everything = persona off. Takes are paraphrase-matched, not verbatim — the model weaves them in naturally.
        </div>
      </section>

      {/* Monetization-safety knobs */}
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-[14px] font-semibold">Monetization safety</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Pre-run gates against YouTube demonetization. Policy hits (medical
            cures, dangerous how-tos) always block the render; everything here
            is the adjustable layer on top.
          </p>
        </div>
        <Toggle
          checked={similarity.enabled}
          onChange={(v) => setSimilarity((s) => ({ ...s, enabled: v }))}
          label="Channel-similarity preflight — warn/block when a script recycles recent phrasing or reuses a hook opening"
        />
        {similarity.enabled && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <Label>On overlap</Label>
              <Select
                value={similarity.mode}
                onChange={(v) => setSimilarity((s) => ({ ...s, mode: v as "warn" | "block" }))}
                options={[
                  { value: "warn", label: "Warn only (submit allowed)" },
                  { value: "block", label: "Block the render" },
                ]}
              />
            </div>
            <div>
              <Label>Max overlap %</Label>
              <TextInput
                type="number"
                min={5}
                max={100}
                value={similarity.maxOverlapPct}
                onChange={(e) =>
                  setSimilarity((s) => ({ ...s, maxOverlapPct: Number(e.target.value) }))
                }
              />
            </div>
            <div>
              <Label>Recent scripts compared</Label>
              <TextInput
                type="number"
                min={3}
                max={100}
                value={similarity.windowSize}
                onChange={(e) =>
                  setSimilarity((s) => ({ ...s, windowSize: Number(e.target.value) }))
                }
              />
            </div>
          </div>
        )}
        <Toggle
          checked={groundingAutoRisky}
          onChange={setGroundingAutoRisky}
          label="Auto-enable research grounding on risky topics (health, crime, money, danger, conflict) and claim-dense topics (rankings, comparisons, reviews)"
        />
      </section>

      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={save} disabled={saving}>
          {saving ? <Spinner /> : "Save settings"}
        </Button>
        {saved && <span className="text-[12px] text-ok">✓ Saved — restart the engine to apply</span>}
        {error && <span className="text-[12px] text-err">{error}</span>}
      </div>

      <p className="text-[11px] leading-relaxed text-faint">
        Writes go to <code>engine/config.toml</code> (all other keys preserved, comments
        removed) and <code>engine/webui.json</code>. The engine reads config.toml at
        startup, so restart <code>dev.sh</code> after saving.
      </p>
    </div>
  );
}