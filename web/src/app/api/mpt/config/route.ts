import { NextRequest, NextResponse } from "next/server";
import {
  readEngineConfig,
  writeEngineConfig,
  readWebUiSettings,
  writeWebUiSettings,
  type EngineConfigPatch,
} from "@/lib/config";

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
    const webuiPatch: Record<string, unknown> = {};
    if (serper_api_key !== undefined) webuiPatch.serper_api_key = serper_api_key;
    if (persona !== undefined) webuiPatch.persona = persona;
    if (safety !== undefined) webuiPatch.safety = safety;
    if (Object.keys(webuiPatch).length > 0) {
      await writeWebUiSettings(webuiPatch);
    }
    return NextResponse.json({ ok: true, note: "restart the engine to apply config.toml changes" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "config write failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
