import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // Hosted verification talks to the real Supabase project and only runs
    // through `npm run verify:hosted` (vitest.hosted.config.mts).
    exclude: [...configDefaults.exclude, "tests/hosted/**"],
    setupFiles: ["tests/setup-dom.ts"],
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
