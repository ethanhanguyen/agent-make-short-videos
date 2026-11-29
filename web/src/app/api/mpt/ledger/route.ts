import { NextRequest, NextResponse } from "next/server";
import { aggregate, readPricing, writePricing } from "@/lib/costServer";
import type { Pricing } from "@/lib/cost";

export const dynamic = "force-dynamic";

/** Cost ledger aggregate + pricing table. */
export async function GET() {
  try {
    const [agg, pricing] = await Promise.all([aggregate(), readPricing()]);
    return NextResponse.json({ aggregate: agg, pricing });
  } catch (err) {
    const message = err instanceof Error ? err.message : "ledger read failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

/** Update editable prices (model token prices, AI sources, Serper). */
export async function PUT(req: NextRequest) {
  try {
    const patch = (await req.json()) as Partial<Pricing>;
    const pricing = await writePricing(patch);
    return NextResponse.json({ ok: true, pricing });
  } catch (err) {
    const message = err instanceof Error ? err.message : "pricing write failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
