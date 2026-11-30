import { NextRequest, NextResponse } from "next/server";
import {
  readEngineConfig,
  writeEngineConfig,
  readWebUiSettings,
  writeWebUiSettings,
  type EngineConfigPatch,
} from "@/lib/config";
import { mpt } from "@/lib/mpt";
import { logActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [config, webui] = await Promise.all([
      readEngineConfig(),
      readWebUiSettings(),
    ]);
    return NextResponse.json({ config, webui });
  } catch (err) {
    const message = err instanceof Error ? err.message : "config read failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const patch = (await req.json()) as EngineConfigPatch & {
      serper_api_key?: string;
      persona?: unknown;
      safety?: unknown;
    };
    const { serper_api_key, persona, safety, ...enginePatch } = patch;
    await writeEngineConfig(enginePatch);
    // Hot-reload the running engine: it reads config.toml once at startup, so
    // without this every freshly written key stayed invisible until a manual
    // restart — the "engine says pixabay_api_keys is not set while the file
    // has it" live failure. Best-effort: when the engine is down (dev flow
    // starts it later) the restart note remains the truthful fallback.
    let reloaded = false;
    const reloadStarted = Date.now();
    try {
      await mpt.reloadConfig();
      reloaded = true;
    } catch (err) {
      await logActivity({
        kind: "config_reload",
        input: "settings save",
        ok: false,
        ms: Date.now() - reloadStarted,
        error: err instanceof Error ? err.message : "engine unreachable",
      });
    }
    if (reloaded) {
      await logActivity({
        kind: "config_reload",
        input: "settings save",
        ok: true,
        ms: Date.now() - reloadStarted,
      });
    }
    const webuiPatch: Record<string, unknown> = {};
    if (serper_api_key !== undefined) webuiPatch.serper_api_key = serper_api_key;
    if (persona !== undefined) webuiPatch.persona = persona;
    if (safety !== undefined) webuiPatch.safety = safety;
    if (Object.keys(webuiPatch).length > 0) {
      await writeWebUiSettings(webuiPatch);
    }
    return NextResponse.json({
      ok: true,
      // Truthful either way: applied now, or the manual step that remains.
      note: reloaded
        ? "config applied to the running engine"
        : "engine not reachable — restart it (./dev.sh) to apply config.toml changes",
      reloaded,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "config write failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
