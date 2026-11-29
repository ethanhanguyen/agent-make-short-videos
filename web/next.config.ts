import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // MPT artifacts (final videos) are proxied through our own routes;
  // no external image domains needed.
  images: { unoptimized: true },
};

export default nextConfig;
