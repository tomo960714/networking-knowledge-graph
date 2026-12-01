/**
 * Browser tests against a local production build connected to the separate
 * Supabase TEST project (see docs/E2E_TESTING.md). The configuration is
 * validated before anything starts; values are never printed.
 *
 * Resource safety (conservative settings for machines with limited memory or
 * unstable graphics drivers):
 * - one worker, one Chromium, serial, no retries, stop at the first failure;
 * - headless, hardware GPU disabled (software rendering only);
 * - the production build is a separate command (`npm run build:e2e`); this
 *   run only starts an existing, verified build and never builds;
 * - the performance project exists only with E2E_PERF=1;
 * - with E2E_SMOKE=1 only the offline smoke project exists (no Supabase).
 */
import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";
import { e2eDistDir, isOfflineSmoke, loadE2EEnv } from "./e2e/support/env";

const smoke = isOfflineSmoke();
const perf = process.env.E2E_PERF === "1";
if (smoke && perf) throw new Error("E2E configuration error: E2E_SMOKE=1 and E2E_PERF=1 cannot be combined.");
// E2E_NO_SERVER=1 (offline smoke only): no Next.js server; only the GPU check, which never visits the app, can run.
const noServer = process.env.E2E_NO_SERVER === "1";
if (noServer && !smoke) throw new Error("E2E configuration error: E2E_NO_SERVER=1 is only allowed with E2E_SMOKE=1.");
const GPU_CHECK = /Chromium runs without hardware GPU acceleration/;
// E2E_SMOKE_REDIRECT_ONLY=1 (offline smoke, with the server): only the signed-out redirect test can run.
const redirectOnly = process.env.E2E_SMOKE_REDIRECT_ONLY === "1";
if (redirectOnly && (!smoke || noServer)) {
  throw new Error("E2E configuration error: E2E_SMOKE_REDIRECT_ONLY=1 needs E2E_SMOKE=1 and the server (not E2E_NO_SERVER=1).");
}
const REDIRECT_CHECK = /a protected page redirects to the login page \(signed out, offline\)/;

const env = loadE2EEnv();

// Reports: each mode has its own folders (Playwright empties them at the start of a run),
// and `--list` writes no HTML report at all, so diagnostics never replace a real report.
const mode = smoke ? "-smoke" : perf ? "-perf" : "";
const listing = process.argv.includes("--list");
const signedIn = { ...devices["Desktop Chrome"], storageState: "e2e/.auth/state.json" };

const projects: PlaywrightTestConfig["projects"] = smoke
  ? [{ name: "smoke", testMatch: /smoke\.spec\.ts/ }]
  : [
      { name: "setup", testMatch: /auth\.setup\.ts/ },
      {
        name: "chromium",
        use: signedIn,
        dependencies: ["setup"],
        testIgnore: [/auth\.setup\.ts/, /performance\.spec\.ts/, /smoke\.spec\.ts/],
      },
      ...(perf
        ? [
            {
              // Opt-in only: `npm run test:e2e:perf` (seeds up to 500 synthetic entries in the test project).
              name: "performance",
              use: signedIn,
              dependencies: ["setup"],
              testMatch: /performance\.spec\.ts/,
              timeout: 15 * 60_000,
            },
          ]
        : []),
    ];

export default defineConfig({
  testDir: "./e2e",
  // Without a server, every other test is filtered out here, whatever the command line selects.
  ...(noServer ? { grep: GPU_CHECK } : redirectOnly ? { grep: REDIRECT_CHECK } : {}),
  // One worker = one Chromium at a time; all tests share one test account, so serial runs keep data predictable.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  maxFailures: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: listing ? [["list"]] : [["list"], ["html", { open: "never", outputFolder: `playwright-report${mode}` }]],
  outputDir: `test-results${mode}`,
  // The offline smoke run touches no account and no stored session: no setup, no teardown.
  ...(smoke ? {} : { globalSetup: "./e2e/support/global-setup.ts", globalTeardown: "./e2e/support/global-teardown.ts" }),
  use: {
    baseURL: env.baseURL,
    ...devices["Desktop Chrome"],
    headless: true,
    launchOptions: {
      // Hardware GPU off: Chromium composites and rasterizes in software (the app
      // uses no WebGL/canvas). Vulkan is off by default on Linux and unused
      // without a GPU; e2e/smoke.spec.ts checks both via DevTools SystemInfo.getInfo.
      // No `--disable-features=…` here: Playwright passes its own list and
      // Chromium honours only the last one, so it would silently replace it.
      args: ["--disable-gpu"],
    },
    // Traces would store the test session tokens on disk: opt-in only (E2E_TRACE=1).
    trace: process.env.E2E_TRACE === "1" ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects,
  webServer: noServer ? undefined : {
    // Never builds: verifies that the matching, up-to-date build exists, then only starts it.
    command: `node scripts/e2e-build.mjs verify && node node_modules/next/dist/bin/next start -p ${env.port} -H 127.0.0.1`,
    url: `${env.baseURL}/login`,
    timeout: 60_000,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      NEXT_DIST_DIR: e2eDistDir(),
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_SUPABASE_URL: env.supabaseUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.supabaseKey,
    },
  },
});
