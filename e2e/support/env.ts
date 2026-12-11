/**
 * Loads and checks the browser-test configuration from .env.e2e.local.
 *
 * Safety: the tests must only ever talk to the separate TEST project.
 * - Every value comes from .env.e2e.local (nothing falls back to .env.local).
 * - The test project URL must differ from the real project URL in .env.local.
 * - The test account email must end in @example.invalid.
 * Errors name the variable, never its value.
 *
 * Offline smoke mode (E2E_SMOKE=1) reads no env file at all: it uses the
 * built-in OFFLINE_SMOKE values below, whose host ends in `.invalid` and can
 * therefore never resolve to any server (RFC 2606 / RFC 6761).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

export type E2EEnv = {
  supabaseUrl: string;
  supabaseKey: string;
  email: string;
  password: string;
  port: number;
  baseURL: string;
};

// __dirname exists when Playwright/Vitest load this file; scripts/e2e-build.mjs
// imports it as an ES module and switches to the project root first.
const rootDir = () => (typeof __dirname === "string" ? resolve(__dirname, "../..") : process.cwd());
const REQUIRED = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "E2E_EMAIL", "E2E_PASSWORD"] as const;

/**
 * Names of variables whose unquoted value contains `#`: the parser treats
 * the rest of the line as a comment, so the value would silently be cut short
 * (e.g. a password). Pure, unit-tested; never returns values.
 */
export function unquotedHashKeys(text: string): string[] {
  const keys: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2];
    if (/^["'`]/.test(value)) continue;
    if (value.includes("#")) keys.push(m[1]);
  }
  return keys;
}

function readEnvFile(name: string): Record<string, string | undefined> | null {
  const path = resolve(rootDir(), name);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  const cut = unquotedHashKeys(text).filter((k) => (REQUIRED as readonly string[]).includes(k));
  if (cut.length > 0) {
    throw new Error(
      `E2E configuration error: ${cut.join(", ")} in ${name} contains "#" without quotes, so it would be cut short. ` +
        `Wrap the value in single quotes, e.g. KEY='value'. See docs/E2E_TESTING.md.`,
    );
  }
  return parseEnv(text);
}

const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

/**
 * Pure checks (unit-tested): `e2e` = contents of .env.e2e.local (null if
 * missing), `realUrl` = NEXT_PUBLIC_SUPABASE_URL of .env.local, if any.
 */
export function validateE2EEnv(
  e2e: Record<string, string | undefined> | null,
  realUrl: string | undefined,
  portSetting: string | undefined = undefined,
): E2EEnv {
  const fail = (problem: string): never => {
    throw new Error(`E2E configuration error: ${problem}. See docs/E2E_TESTING.md.`);
  };
  if (!e2e) return fail(".env.e2e.local is missing (copy .env.e2e.example)");
  for (const key of REQUIRED) if (!e2e[key]?.trim()) fail(`${key} is missing in .env.e2e.local`);

  const supabaseUrl = e2e.NEXT_PUBLIC_SUPABASE_URL!.trim();
  let protocol = "";
  try {
    protocol = new URL(supabaseUrl).protocol;
  } catch {
    fail("NEXT_PUBLIC_SUPABASE_URL is not a valid URL");
  }
  if (protocol !== "https:") fail("NEXT_PUBLIC_SUPABASE_URL must be an https URL");
  if (realUrl && normalizeUrl(realUrl) === normalizeUrl(supabaseUrl)) {
    fail("NEXT_PUBLIC_SUPABASE_URL in .env.e2e.local must not be the real project (it equals .env.local)");
  }
  if (new URL(supabaseUrl).hostname.endsWith(".invalid")) fail("NEXT_PUBLIC_SUPABASE_URL is a placeholder (.invalid); use the test project's URL");
  // The application accepts only a modern publishable key (src/lib/env.ts); refuse anything else here, early.
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(e2e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!.trim())) {
    fail("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key (sb_publishable_…); secret and legacy keys are refused");
  }
  const email = e2e.E2E_EMAIL!.trim();
  if (!email.toLowerCase().endsWith("@example.invalid")) fail("E2E_EMAIL must end in @example.invalid");

  const port = parsePort(portSetting, fail);
  return {
    supabaseUrl,
    supabaseKey: e2e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!.trim(),
    email,
    password: e2e.E2E_PASSWORD!,
    port,
    baseURL: `http://127.0.0.1:${port}`,
  };
}

function parsePort(portSetting: string | undefined, fail: (problem: string) => never): number {
  const port = Number(portSetting ?? 3200);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("E2E_PORT must be a port number between 1024 and 65535");
  return port;
}

/** Built-in values of the offline smoke run. Not credentials: the host can never resolve. */
export const OFFLINE_SMOKE = {
  supabaseUrl: "https://offline-smoke.invalid",
  // Synthetic, in the publishable-key format the application requires; never sent anywhere real.
  supabaseKey: "sb_publishable_offline_smoke_synthetic",
} as const;

/** Pure (unit-tested): the offline smoke configuration — no file, no account. */
export function offlineSmokeEnv(portSetting: string | undefined = undefined): E2EEnv {
  const port = parsePort(portSetting, (problem) => {
    throw new Error(`E2E configuration error: ${problem}. See docs/E2E_TESTING.md.`);
  });
  return { ...OFFLINE_SMOKE, email: "", password: "", port, baseURL: `http://127.0.0.1:${port}` };
}

/** True for the offline smoke run (E2E_SMOKE=1). */
export const isOfflineSmoke = () => process.env.E2E_SMOKE === "1";

/**
 * Build folder of the app under test. The offline smoke build (placeholder
 * project baked in) and the test-project build never share a folder.
 */
export const e2eDistDir = () => (isOfflineSmoke() ? ".next-e2e-smoke" : ".next-e2e");

let cached: E2EEnv | null = null;

export function loadE2EEnv(): E2EEnv {
  if (process.env.E2E_ENV_FILE) {
    throw new Error("E2E configuration error: E2E_ENV_FILE is no longer supported (the offline smoke run needs no file). See docs/E2E_TESTING.md.");
  }
  cached ??= isOfflineSmoke()
    ? offlineSmokeEnv(process.env.E2E_PORT)
    : validateE2EEnv(readEnvFile(".env.e2e.local"), readEnvFile(".env.local")?.NEXT_PUBLIC_SUPABASE_URL, process.env.E2E_PORT);
  return cached;
}
