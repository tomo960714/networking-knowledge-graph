import type { NextConfig } from "next";
import { securityHeaderRules } from "./src/lib/security/headers";

const nextConfig: NextConfig = {
  // Browser tests build into their own folder (with the TEST project's
  // settings), so the normal .next build is never mixed with it.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Limited security headers (see src/lib/security/headers.ts for what they do not cover).
  async headers() {
    return securityHeaderRules();
  },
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
