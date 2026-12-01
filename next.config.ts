import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Browser tests build into their own folder (with the TEST project's
  // settings), so the normal .next build is never mixed with it.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
