import { NextRequest } from "next/server";
import { MPT_API_KEY, MPT_API_URL } from "@/lib/mpt";

export const dynamic = "force-dynamic";

/** Force-download proxy for task artifacts (Content-Disposition: attachment). */
export async function GET(req: NextRequest) {
  const rel = req.nextUrl.pathname.replace(/^\/api\/mpt\/download\//, "");
  const upstream = await fetch(`${MPT_API_URL}/api/v1/download/${rel}`, {
    headers: MPT_API_KEY ? { "x-api-key": MPT_API_KEY } : {},
    cache: "no-store",
  });
  const filename = rel.split("/").pop() ?? "video.mp4";
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "video/mp4",
      "content-disposition": `attachment; filename="${filename}"`,
    },
  });
}
