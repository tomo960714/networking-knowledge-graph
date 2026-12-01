#!/usr/bin/env node
/**
 * Browser-test production build, kept separate from the browser run so the
 * memory peaks of `next build` and Chromium never overlap.
 *
 *   node scripts/e2e-build.mjs build    `npm run build:e2e` / `npm run build:e2e:smoke`
 *   node scripts/e2e-build.mjs verify   run by Playwright before `next start`; never builds
 *
 * Target: the TEST project (.env.e2e.local, `.next-e2e`) or, with E2E_SMOKE=1,
 * the built-in offline placeholder (`.next-e2e-smoke`). Both use the same
 * checks as the tests (e2e/support/env.ts). The marker file records which
 * target a build was made for (as a SHA-256 of the URL, never the URL or key),
 * so `verify` refuses a build of the other target, a failed build, or a build
 * older than the source. No values are printed.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
process.chdir(ROOT);
const { e2eDistDir, isOfflineSmoke, loadE2EEnv } = await import("../e2e/support/env.ts");

const MARKER = "e2e-target.json";
/** Everything that changes the built app. */
const SOURCES = ["src", "public", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json", "components.json"];

const fail = (message) => {
  console.error(`E2E build: ${message}`);
  process.exit(1);
};

function newestSourceMtime() {
  let newest = 0;
  const visit = (path) => {
    if (!existsSync(path)) return;
    const stat = statSync(path);
    if (stat.isDirectory()) for (const name of readdirSync(path)) visit(join(path, name));
    else newest = Math.max(newest, stat.mtimeMs);
  };
  SOURCES.forEach(visit);
  return newest;
}

const env = loadE2EEnv();
const target = isOfflineSmoke() ? "offline-smoke" : "test-project";
const urlSha256 = createHash("sha256").update(env.supabaseUrl.trim().replace(/\/+$/, "").toLowerCase()).digest("hex");
const distDir = e2eDistDir();
const markerPath = join(distDir, MARKER);
const mode = process.argv[2];

if (mode === "build") {
  // A failed or interrupted build must never leave a marker that `verify` accepts.
  rmSync(markerPath, { force: true });
  console.log(`E2E build: building the ${target} app into ${distDir} (no browser, no server) …`);
  const result = spawnSync(process.execPath, [resolve("node_modules/next/dist/bin/next"), "build"], {
    stdio: "inherit",
    env: {
      ...process.env,
      NEXT_DIST_DIR: distDir,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_SUPABASE_URL: env.supabaseUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.supabaseKey,
    },
  });
  if (result.status !== 0) fail(`next build failed (exit ${result.status ?? result.signal}); no marker written.`);
  // Finish time: `next build` may itself rewrite tsconfig.json / next-env.d.ts.
  writeFileSync(markerPath, JSON.stringify({ target, urlSha256, builtAt: Date.now() }, null, 2));
  console.log(`E2E build: done (${target}). Browser tests can now start this build.`);
} else if (mode === "verify") {
  const script = target === "offline-smoke" ? "npm run build:e2e:smoke" : "npm run build:e2e";
  if (!existsSync(join(distDir, "BUILD_ID")) || !existsSync(markerPath)) fail(`no complete ${target} build in ${distDir}. Run \`${script}\` first.`);
  let marker;
  try {
    marker = JSON.parse(readFileSync(markerPath, "utf8"));
  } catch {
    fail(`${markerPath} is unreadable. Run \`${script}\` again.`);
  }
  if (marker.target !== target || marker.urlSha256 !== urlSha256) fail(`${distDir} was built for a different target. Run \`${script}\`.`);
  if (newestSourceMtime() > marker.builtAt) fail(`the source changed after the last ${target} build. Run \`${script}\` again.`);
  console.log(`E2E build: verified ${target} build from ${new Date(marker.builtAt).toISOString()}.`);
} else {
  fail("usage: node scripts/e2e-build.mjs build|verify");
}
