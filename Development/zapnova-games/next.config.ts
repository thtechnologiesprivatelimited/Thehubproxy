import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Fully static site → export to plain files, served directly by Caddy.
  // Images are pre-optimized (scripts/optimize-images.mjs), so no on-demand
  // optimizer/sharp is needed at runtime.
  output: "export",
  // Hosted at a subpath: netsphereglobal.com/zapnova
  basePath: "/zapnova",
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
