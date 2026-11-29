"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Label, Select, Spinner, TextInput } from "@/components/ui";
import type { EngineConfigView } from "@/lib/config";
import { MATERIAL_SOURCES } from "@/lib/sources";

interface ConfigResponse {
  config: EngineConfigView;
  webui: { serper_api_key: string };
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

  useEffect(() => {
    Promise.all([
      fetch("/api/mpt/config")
        .then((r) => r.json())
        .then((cfg) => {
          if (cfg.error) setError(cfg.error);
          else setData(cfg);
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
    try {
      const r = await fetch("/api/mpt/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          llm_provider: c.llm_provider,
          providerValues: { ...providerValues },
          video_source: c.video_source,
          sourceKeys: { ...c.sourceKeys },
          subtitle_provider: c.subtitle_provider,
          video_codec: c.video_codec,
          serper_api_key: data.webui.serper_api_key,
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
            Default footage source when a task doesn’t override it. “My clips”
            needs no key — upload clips on the Create page. AI sources generate
            unique footage per term and bill per second of clip.
          </p>
        </div>
        <div>
          <Label>Default source</Label>
          <Select
            value={c.video_source}
            onChange={(v) => update((d) => { d.config.video_source = v; })}
            options={MATERIAL_SOURCES.map((s) => ({
              value: s.id,
              label: s.billable ? `${s.label} ⚠️ bills per clip` : s.label,
            }))}
          />
        </div>
        {/* Key fields come from the registry — no per-source markup here. */}
        {[...new Set(MATERIAL_SOURCES.flatMap((s) => s.requiredKeys))].map((key) => (
          <div key={key}>
            <Label hint="comma-separated = key rotation">{key.replace(/_/g, " ")}</Label>
            <TextInput
              type="password"
              value={c.sourceKeys[key] ?? ""}
              onChange={(e) =>
                update((d) => {
                  d.config.sourceKeys[key] = e.target.value;
                })
              }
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