/**
 * Configuration, safeguards and process helpers of the manual QA development
 * server (`CONFIRM_TEST_PROJECT=<ref> npm run dev:qa`, scripts/dev-qa.mjs).
 *
 * Safety: the QA server must only ever talk to the dedicated TEST project.
 * - Only NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY are
 *   taken from .env.e2e.local; nothing else in that file reaches the server.
 * - .env.local must name the personal project, and the target must differ.
 * - Only a modern publishable key (sb_publishable_…) is accepted.
 * - The run must be confirmed with CONFIRM_TEST_PROJECT=<ref>.
 * - The QA build cache (.next-qa) carries a marker (SHA-256 of the URL) and is
 *   never reused for a different or unknown target.
 * - Values passed by the launcher take precedence over Next.js's own dotenv
 *   files, but Next.js still loads every OTHER name from them. The launcher
 *   therefore refuses to start if those files define extra public variables
 *   or credential-like variables (e.g. hosted-verification passwords).
 * Errors and the startup message never contain values (URL, ref, key).
 *
 * Erasable TypeScript only (no enums, no relative imports): Node runs this
 * file directly from scripts/dev-qa.mjs. Everything is unit-tested in
 * tests/server/dev-qa-env.test.ts without starting a server.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { constants as osConstants } from "node:os";
import { join } from "node:path";

export const QA_HOST = "127.0.0.1";
export const QA_PORT = 3100;
export const QA_DIST_DIR = ".next-qa";
export const QA_MARKER = "qa-target.json";
export const QA_URL = `http://${QA_HOST}:${QA_PORT}`;
const MARKER_TARGET = "manual-qa";

const URL_KEY = "NEXT_PUBLIC_SUPABASE_URL";
const KEY_KEY = "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY";
const REQUIRED = [URL_KEY, KEY_KEY] as const;

/** The dotenv files `next dev` loads itself (NODE_ENV=development), in its order. */
export const NEXT_DEV_DOTENV_FILES = [".env.development.local", ".env.local", ".env.development", ".env"] as const;

/**
 * Variables never passed on to the QA server: test-account passwords and
 * privileged Supabase credentials, plus anything whose name looks like a
 * credential (SENSITIVE_NAME_PATTERN). Removing an inherited variable does not
 * stop Next.js from loading the same name from its own dotenv files; that
 * case is refused separately (unexpectedDotenvVariables).
 */
export const SENSITIVE_ENV_NAMES = [
  "E2E_PASSWORD",
  "FOLLOW_UP_VERIFY_OWNER_PASSWORD",
  "FOLLOW_UP_VERIFY_OTHER_PASSWORD",
  "VERIFY_OWNER_PASSWORD",
  "VERIFY_OTHER_PASSWORD",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_ACCESS_TOKEN",
  "SUPABASE_DB_PASSWORD",
] as const;
export const SENSITIVE_NAME_PATTERN = /PASSWORD|SECRET|SERVICE_ROLE|ACCESS_TOKEN|PRIVATE_KEY/i;
export const isSensitiveName = (name: string) =>
  (SENSITIVE_ENV_NAMES as readonly string[]).includes(name) || SENSITIVE_NAME_PATTERN.test(name);

export type QaEnv = { url: string; publishableKey: string; projectRef: string };
type EnvValues = Record<string, string | undefined>;

const fail = (problem: string): never => {
  throw new Error(`Manual QA configuration error: ${problem}. Nothing was started. See docs/internal/MANUAL_QA_ENVIRONMENT.md.`);
};

/**
 * Project reference of a hosted Supabase URL, or null. Stricter than
 * `projectRefOf` (tests/hosted/follow-ups-env.ts), whose ref pattern it
 * shares: additionally no port, credentials, query or fragment.
 */
export function qaProjectRefOf(url: string | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    const u = new URL(url.trim());
    const match = /^([a-z0-9]{16,40})\.supabase\.co$/.exec(u.hostname.toLowerCase());
    const plain = u.port === "" && u.username === "" && u.password === "" && u.search === "" && u.hash === "";
    const noPath = u.pathname === "/" || u.pathname === "";
    return u.protocol === "https:" && match && plain && noPath ? match[1] : null;
  } catch {
    return null;
  }
}

/** Modern publishable key only: rejects secret keys, legacy JWT keys and malformed values. */
export const isPublishableKey = (key: string) => /^sb_publishable_[A-Za-z0-9_-]+$/.test(key);

/**
 * Pure checks. `testEnv` = parsed .env.e2e.local (null if missing),
 * `testHashKeys` = its keys whose unquoted value contains "#",
 * `personalEnv` = parsed .env.local (null if missing),
 * `confirm` = CONFIRM_TEST_PROJECT from the command line.
 * Returns only the two public values (and the ref, never printed).
 */
export function validateQaEnv(
  testEnv: EnvValues | null,
  testHashKeys: string[],
  personalEnv: EnvValues | null,
  confirm: string | undefined,
): QaEnv {
  if (!testEnv) return fail(".env.e2e.local (the TEST project) is missing");
  const cut = testHashKeys.filter((k) => (REQUIRED as readonly string[]).includes(k));
  if (cut.length > 0) fail(`${cut.join(", ")} in .env.e2e.local contains "#" without quotes and would be cut short; quote the value`);
  for (const key of REQUIRED) if (!testEnv[key]?.trim()) fail(`${key} is missing in .env.e2e.local`);

  const projectRef =
    qaProjectRefOf(testEnv[URL_KEY]) ??
    fail(`${URL_KEY} in .env.e2e.local must be exactly https://<project-ref>.supabase.co (no path, port, query or credentials)`);

  if (!personalEnv) return fail(".env.local is missing, so the personal project cannot be excluded");
  const personalRef =
    qaProjectRefOf(personalEnv[URL_KEY]) ??
    fail(`${URL_KEY} in .env.local is missing or not a hosted project URL, so the personal project cannot be excluded`);
  if (personalRef === projectRef) fail("the project in .env.e2e.local is the personal project from .env.local; use the dedicated test project");

  const key = testEnv[KEY_KEY]!.trim();
  if (!isPublishableKey(key)) fail(`${KEY_KEY} in .env.e2e.local must be a publishable key (sb_publishable_…); secret and legacy keys are refused`);

  if (!confirm?.trim()) fail("CONFIRM_TEST_PROJECT is not set; set it to the test project's reference to confirm the target");
  if (confirm!.trim().toLowerCase() !== projectRef) fail("CONFIRM_TEST_PROJECT does not match the project in .env.e2e.local");

  return { url: `https://${projectRef}.supabase.co`, publishableKey: key, projectRef };
}

/**
 * Variables (as "NAME (file)", never values) that `next dev` would load from
 * its own dotenv files although the QA server must not receive them:
 * NEXT_PUBLIC_* names other than the two Supabase ones (Next.js would inline
 * them into the browser bundle) and credential-like names such as the hosted
 * RLS verification passwords that docs/HOSTED_RLS_TESTING.md places in
 * .env.local. The launcher refuses to start if there are any.
 */
export function unexpectedDotenvVariables(files: Record<string, EnvValues | null>): string[] {
  const found: string[] = [];
  for (const [file, values] of Object.entries(files)) {
    for (const name of Object.keys(values ?? {})) {
      const extraPublic = name.startsWith("NEXT_PUBLIC_") && !(REQUIRED as readonly string[]).includes(name);
      if (extraPublic || isSensitiveName(name)) found.push(`${name} (${file})`);
    }
  }
  return found;
}

/**
 * Environment of the QA server: the inherited environment without sensitive
 * variables, without any inherited NEXT_PUBLIC_* value and without NODE_ENV
 * (`next dev` sets it; NODE_ENV=test would switch Next to .env.test files),
 * plus the test project's public values, which always override.
 */
export function buildQaChildEnv(parent: EnvValues, qa: QaEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (isSensitiveName(name)) continue;
    if (name.startsWith("NEXT_PUBLIC_") || name === "NODE_ENV" || name === "NEXT_DIST_DIR" || name === "CONFIRM_TEST_PROJECT") continue;
    env[name] = value;
  }
  return {
    ...env,
    NEXT_DIST_DIR: QA_DIST_DIR,
    NEXT_TELEMETRY_DISABLED: "1",
    [URL_KEY]: qa.url,
    [KEY_KEY]: qa.publishableKey,
  };
}

/** Arguments after the Next.js CLI path: loopback host, fixed port (no silent port change). */
export const nextDevArgs = () => ["dev", "--port", String(QA_PORT), "--hostname", QA_HOST];

export const urlSha256 = (url: string) =>
  createHash("sha256").update(url.trim().replace(/\/+$/, "").toLowerCase()).digest("hex");

export type CacheDecision = { ok: true; writeMarker: boolean } | { ok: false; problem: string };

const RECOVERY = `Stop any running QA server, then remove the folder manually (rm -rf ${QA_DIST_DIR}) and start again`;

/**
 * Decides whether the QA cache folder may be used for `hash` (urlSha256 of
 * the target). Never deletes or overwrites anything.
 * Missing or empty folder → allowed (marker to be written); matching marker →
 * allowed; anything else (other target, no marker, unreadable or malformed
 * marker, not a folder) → refused.
 */
export function inspectQaCache(dir: string, hash: string): CacheDecision {
  const refuse = (why: string): CacheDecision => ({ ok: false, problem: `${dir} ${why}. ${RECOVERY}.` });
  if (!existsSync(dir)) return { ok: true, writeMarker: true };
  let entries: string[];
  try {
    if (!statSync(dir).isDirectory()) return refuse("exists but is not a folder");
    entries = readdirSync(dir);
  } catch {
    return refuse("cannot be read");
  }
  if (entries.length === 0) return { ok: true, writeMarker: true };
  if (!entries.includes(QA_MARKER)) return refuse("contains files but no QA target marker, so its target cannot be established");
  let marker: unknown;
  try {
    marker = JSON.parse(readFileSync(join(dir, QA_MARKER), "utf8"));
  } catch {
    return refuse("has an unreadable or malformed QA target marker");
  }
  const m = marker as { target?: unknown; urlSha256?: unknown } | null;
  if (!m || typeof m !== "object" || m.target !== MARKER_TARGET || typeof m.urlSha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.urlSha256)) {
    return refuse("has a malformed QA target marker");
  }
  if (m.urlSha256 !== hash) return refuse("was created for a different project");
  return { ok: true, writeMarker: false };
}

/**
 * Creates the folder and the marker (never overwrites an existing marker).
 * The marker sits in the cache root: `next dev` works in `<distDir>/dev` and
 * clears only that subfolder on startup, so the marker survives restarts.
 */
export function writeQaMarker(dir: string, hash: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, QA_MARKER), `${JSON.stringify({ target: MARKER_TARGET, urlSha256: hash, createdAt: new Date().toISOString() }, null, 2)}\n`, { flag: "wx" });
}

/** True if `host:port` can be bound now (false if in use; other errors reject). */
export function isPortAvailable(host: string, port: number): Promise<boolean> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", (err: NodeJS.ErrnoException) => (err.code === "EADDRINUSE" ? resolvePort(false) : reject(err)));
    server.once("listening", () => server.close(() => resolvePort(true)));
    server.listen({ host, port, exclusive: true });
  });
}

/** Startup banner. Contains no URL, project reference or key by construction. */
export function startupMessage(): string {
  return [
    "",
    "━━ MANUAL QA MODE ━━ dedicated Supabase TEST project",
    "  ✓ Test project confirmed (CONFIRM_TEST_PROJECT matches .env.e2e.local)",
    "  ✓ Personal project (.env.local) excluded",
    `  QA address: ${QA_URL}   (personal development stays on http://localhost:3000)`,
    `  QA cache:   ${QA_DIST_DIR}  (separate from .next)`,
    "  Use a separate browser profile and the manual QA account. Stop with Ctrl+C.",
    "",
  ].join("\n");
}

/** Exit status of the launcher for the child's exit: its code, or 128 + signal number. */
export function exitCodeFor(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  if (signal) return 128 + (osConstants.signals[signal] ?? 0);
  return 1;
}

type ChildLike = {
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  kill(signal: NodeJS.Signals): unknown;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
};
type HostLike = {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  exit(code: number): void;
  error(message: string): void;
};

export const FORWARDED_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Ties the launcher to the Next.js child: forwards Ctrl+C / termination
 * signals while the child runs, reports a failed start, and exits with the
 * child's status once it has ended (so no server is left behind).
 */
export function superviseChild(child: ChildLike, host: HostLike): void {
  const running = () => child.exitCode === null && child.signalCode === null;
  for (const signal of FORWARDED_SIGNALS) host.on(signal, () => {
    if (running()) child.kill(signal);
  });
  child.on("error", (err) => {
    host.error(`Manual QA: the Next.js development server could not be started (${(err as NodeJS.ErrnoException).code ?? "error"}).`);
    if (running()) child.kill("SIGTERM");
    host.exit(1);
  });
  child.on("exit", (code, signal) => host.exit(exitCodeFor(code, signal)));
}
