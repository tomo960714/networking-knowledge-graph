#!/usr/bin/env node
/**
 * Manual QA development server against the dedicated TEST project:
 *
 *   CONFIRM_TEST_PROJECT=<test-project-ref> npm run dev:qa
 *
 * Runs the normal `next dev` (no production build) on http://127.0.0.1:3100
 * with its own cache folder (.next-qa). The test project's two public values
 * are read from .env.e2e.local and passed explicitly; values passed this way
 * take precedence over every dotenv file Next.js loads (.env.local included),
 * so the personal project can never be used as a fallback. Every check runs
 * before anything is started or contacted; nothing is printed but variable
 * names. All checks live in scripts/dev-qa-env.ts (unit-tested).
 * Guide: docs/internal/MANUAL_QA_ENVIRONMENT.md.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
process.chdir(ROOT);
const { unquotedHashKeys } = await import("../e2e/support/env.ts");
const qa = await import("./dev-qa-env.ts");

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

/** Parsed file and its keys with an unquoted "#", or null if missing. */
function readEnvFile(name) {
  const path = resolve(ROOT, name);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  return { values: parseEnv(text), hashKeys: unquotedHashKeys(text) };
}

let env;
try {
  const testFile = readEnvFile(".env.e2e.local");
  env = qa.validateQaEnv(testFile?.values ?? null, testFile?.hashKeys ?? [], readEnvFile(".env.local")?.values ?? null, process.env.CONFIRM_TEST_PROJECT);
} catch (error) {
  stop(error instanceof Error ? error.message : "Manual QA configuration error. Nothing was started.");
}

// `next dev` still loads every name not passed explicitly from these files.
const unexpected = qa.unexpectedDotenvVariables(Object.fromEntries(qa.NEXT_DEV_DOTENV_FILES.map((f) => [f, readEnvFile(f)?.values ?? null])));
if (unexpected.length > 0) {
  stop(
    `Manual QA configuration error: Next.js would load variables the QA server must not receive: ${unexpected.join(", ")}. ` +
      "Remove them from that file (hosted verification passwords are needed only while running a verification). Nothing was started.",
  );
}

const hash = qa.urlSha256(env.url);
const cacheDir = resolve(ROOT, qa.QA_DIST_DIR);
const cache = qa.inspectQaCache(cacheDir, hash);
if (!cache.ok) stop(`Manual QA cache error: ${cache.problem}`);

let portFree;
try {
  portFree = await qa.isPortAvailable(qa.QA_HOST, qa.QA_PORT);
} catch (error) {
  stop(`Manual QA: cannot check port ${qa.QA_PORT} on ${qa.QA_HOST} (${error?.code ?? "error"}). Nothing was started.`);
}
if (!portFree) stop(`Manual QA: port ${qa.QA_PORT} on ${qa.QA_HOST} is already in use (is another QA server running?). Stop it first. Nothing was started.`);

// The marker exists before Next.js can compile or serve anything into the folder.
if (cache.writeMarker) {
  try {
    qa.writeQaMarker(cacheDir, hash);
  } catch (error) {
    stop(`Manual QA cache error: cannot create the QA target marker in ${qa.QA_DIST_DIR} (${error?.code ?? "error"}). Nothing was started.`);
  }
}

console.log(qa.startupMessage());

const child = spawn(process.execPath, [resolve(ROOT, "node_modules/next/dist/bin/next"), ...qa.nextDevArgs()], {
  cwd: ROOT,
  stdio: "inherit",
  env: qa.buildQaChildEnv(process.env, env),
});
qa.superviseChild(child, {
  on: (signal, listener) => process.on(signal, listener),
  exit: (code) => process.exit(code),
  error: (message) => console.error(message),
});
