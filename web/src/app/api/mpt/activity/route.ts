import { NextResponse } from "next/server";
import { readActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

/** Recent helper-flow activity (discover/enhance/script/terms/generate). */
export async function GET() {
  const entries = await readActivity(50);
  return NextResponse.json({ entries });
}
