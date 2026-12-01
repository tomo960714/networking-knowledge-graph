/**
 * Config for the HOSTED Supabase verification only (`npm run verify:hosted`).
 * Runs tests/hosted against the real project using the publishable key and
 * real user sessions. Never part of `npm test`.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/hosted/**/*.test.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    // Generous: sign-in may wait out an Auth rate limit (up to ~105 s).
    testTimeout: 150_000,
    hookTimeout: 300_000,
    reporters: ["verbose"],
  },
});
