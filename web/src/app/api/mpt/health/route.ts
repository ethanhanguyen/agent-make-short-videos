import { NextResponse } from "next/server";
import { configBadges } from "@/lib/config";
import { MPT_API_URL, mpt } from "@/lib/mpt";

export const dynamic = "force-dynamic";

/** Engine reachability + per-service config validation badges. */
export async function GET() {
  const [badges, engine] = await Promise.all([
    configBadges().catch(() => []),
    mpt
      .listTasks(1, 1)
      .then(() => true)
      .catch(() => false),
  ]);
  return NextResponse.json({
    engine: { ok: engine, url: MPT_API_URL },
    config: badges,
  });
}
