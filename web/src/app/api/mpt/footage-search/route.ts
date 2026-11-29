import { NextRequest, NextResponse } from "next/server";
import { searchStock, isPickableSource, type PickableProvider } from "@/lib/stockSearch";
import { readEngineConfig } from "@/lib/config";
import { MAX_TERMS_UI } from "@/lib/constants";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/**
 * POST /api/mpt/footage-search — search a free stock provider for each
 * footage term so the user can preview candidates and pick the best clip
 * before any render minutes are spent (docs/QUALITY.md §2, virality tip:
 * "batch generate and select the best visual match").
 *
 * The provider keys come from config.toml server-side — never the browser.
 * Search logic mirrors the engine (lib/stockSearch.ts) so candidates are
 * pipeline-usable. AI-generation sources are intentionally excluded: the
 * engine generates their clips on demand inside the task (billed), there is
 * nothing to preview for free.
 */

interface SearchBody {
  terms?: unknown;
  source?: unknown;
  aspect?: unknown;
  min_duration?: unknown;
}

function parseTerms(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const terms = value
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, MAX_TERMS_UI);
  return terms.length > 0 ? terms : null;
}

export async function POST(req: NextRequest) {
  const started = Date.now();
  let provider = "";
  try {
    const body = (await req.json()) as SearchBody;
    provider = String(body.source ?? "");
    if (!isPickableSource(provider)) {
      return NextResponse.json(
        { error: "source must be one of: pexels, pixabay, coverr" },
        { status: 400 },
      );
    }
    const terms = parseTerms(body.terms);
    if (!terms) {
      return NextResponse.json({ error: "terms must be a non-empty array of strings" }, { status: 400 });
    }
    const aspect = body.aspect === "16:9" || body.aspect === "1:1" ? body.aspect : "9:16";
    // Minimum duration = the configured clip length (engine parity: the task
    // searches with minimum_duration=max_clip_duration, material.py:2579-2588).
    const minDuration = Math.min(Math.max(Number(body.min_duration) || 4, 1), 15);

    const config = await readEngineConfig();
    const keyName = `${provider}_api_keys`;
    const apiKey = config.sourceKeys[keyName]?.split(",")[0]?.trim() ?? "";
    if (!apiKey) {
      await logActivity({
        kind: "footage-search",
        input: `${terms.length} terms`,
        ok: false,
        ms: Date.now() - started,
        error: `${keyName} not configured`,
        meta: { provider, terms: terms.length },
      });
      return NextResponse.json(
        { error: `no ${provider} API key configured — add one in Settings` },
        { status: 400 },
      );
    }

    const results = await searchStock({ provider: provider as PickableProvider, terms, aspect, minDuration, apiKey });
    const candidates = results.reduce((n, r) => n + r.candidates.length, 0);
    const cachedCount = results.filter((r) => r.cached).length;
    const errors = results.filter((r) => r.error);
    await logActivity({
      kind: "footage-search",
      input: terms.slice(0, 5).join(" | ").slice(0, 120),
      ok: errors.length < results.length,
      ms: Date.now() - started,
      ...(errors.length >= results.length && errors[0]?.error ? { error: errors[0].error.message } : {}),
      meta: { provider, terms: terms.length, candidates, cached: cachedCount, errors: errors.length },
    });
    return NextResponse.json({
      source: provider,
      aspect,
      min_duration: minDuration,
      results,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "stock search failed";
    await logActivity({
      kind: "footage-search",
      input: provider,
      ok: false,
      ms: Date.now() - started,
      error: message,
    });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
