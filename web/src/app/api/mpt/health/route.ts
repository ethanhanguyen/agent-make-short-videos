import { NextResponse } from "next/server";
import { configBadges, resolveLlmEndpoint } from "@/lib/config";
import { MPT_API_URL, mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

/** Engine reachability + per-service config validation badges. */
export async function GET() {
  const [badges, engine] = await Promise.all([
    configBadges().catch(() => []),
    (async () => {
      try {
        const tasks = await mpt.listTasks(1, 1);
        return true;
      } catch {
        return false;
      }
    })(),
  ]);
  const llm = await resolveLlmEndpoint().catch(() => null);
  return NextResponse.json({
    engine: { ok: engine, url: MPT_API_URL, model: llm?.model },
    config: badges,
  });
}
