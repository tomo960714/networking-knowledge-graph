/**
 * Config for the HOSTED follow-up verification only
 * (`npm run verify:hosted:follow-ups`). Runs tests/hosted/follow-ups.test.ts
 * against the dedicated TEST project from .env.e2e.local, confirmed with
 * CONFIRM_TEST_PROJECT. Loads no env file into the process (in particular
 * not .env.local). Never part of `npm test`.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/hosted/follow-ups.test.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    // Generous: sign-in may wait out an Auth rate limit (up to ~105 s).
    testTimeout: 150_000,
    hookTimeout: 300_000,
    reporters: ["verbose"],
  },
});
