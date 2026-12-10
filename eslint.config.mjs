import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Browser-test build and reports.
    ".next-e2e/**",
    ".next-e2e-smoke/**",
    // Manual QA development server cache (npm run dev:qa).
    ".next-qa/**",
    "playwright-report*/**",
    "test-results*/**",
  ]),
  // Playwright fixtures call `use(...)`, which is not a React hook.
  { files: ["e2e/**/*.ts"], rules: { "react-hooks/rules-of-hooks": "off" } },
]);

export default eslintConfig;
