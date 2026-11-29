import { NextRequest } from "next/server";
import { MPT_API_KEY, MPT_API_URL } from "@/lib/mpt";

export const dynamic = "force-dynamic";

/**
 * Byte-range-aware proxy for engine artifacts (task videos). Streams the body
 * straight through without buffering so <video> seeking works.
 */
async function proxy(req: NextRequest, kind: "stream" | "download") {
  const rel = req.nextUrl.pathname.replace(
    new RegExp(`^/api/mpt/${kind}/`),
    "",
  );
  const target = `${MPT_API_URL}/api/v1/${kind}/${rel}`;
  const headers: HeadersInit = {
    ...(MPT_API_KEY ? { "x-api-key": MPT_API_KEY } : {}),
    ...(req.headers.get("range") ? { Range: req.headers.get("range")! } : {}),
  };
  const upstream = await fetch(target, { headers, cache: "no-store" });
  const passthrough = new Headers();
  for (const h of [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "last-modified",
    "etag",
  ]) {
    const v = upstream.headers.get(h);
    if (v) passthrough.set(h, v);
  }
  passthrough.set("cache-control", "private, max-age=60");
  return new Response(upstream.body, {
    status: upstream.status,
    headers: passthrough,
  });
}

export async function GET(req: NextRequest) {
  return proxy(req, "stream");
}

export async function HEAD(req: NextRequest) {
  return proxy(req, "stream");
}
