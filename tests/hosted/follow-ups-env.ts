/**
 * Configuration of the HOSTED follow-up verification
 * (`npm run verify:hosted:follow-ups`, tests/hosted/follow-ups.test.ts).
 *
 * Safety: it must only ever talk to the dedicated TEST project.
 * - The project comes from .env.e2e.local (the browser-test project); nothing
 *   is read from .env.local except its URL, to refuse that project.
 * - The URL must be https://<ref>.supabase.co, differ from .env.local's
 *   project, and the run must be confirmed explicitly with
 *   CONFIRM_TEST_PROJECT=<ref> on the command line.
 * - Only a publishable key (sb_publishable_…) is accepted.
 * - The two temporary accounts have fixed @example.invalid addresses.
 * Errors name the variable, never its value.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { unquotedHashKeys } from "../../e2e/support/env";

export const FOLLOW_UP_VERIFY_ACCOUNTS = {
  owner: "fu-verify-owner@example.invalid",
  other: "fu-verify-other@example.invalid",
} as const;

export type FollowUpVerifyEnv = {
  url: string;
  publishableKey: string;
  projectRef: string;
  ownerPassword: string;
  otherPassword: string;
};

const REQUIRED = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "FOLLOW_UP_VERIFY_OWNER_PASSWORD",
  "FOLLOW_UP_VERIFY_OTHER_PASSWORD",
] as const;

/** The project reference of a hosted Supabase URL (https://<ref>.supabase.co), or null. */
export function projectRefOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname, pathname } = new URL(url.trim());
    const match = /^([a-z0-9]{16,40})\.supabase\.co$/.exec(hostname.toLowerCase());
    return protocol === "https:" && match && (pathname === "/" || pathname === "") ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Pure checks (unit-tested). `testEnv` = contents of .env.e2e.local (null if
 * missing), `realUrl` = NEXT_PUBLIC_SUPABASE_URL of .env.local (if any),
 * `confirm` = CONFIRM_TEST_PROJECT from the command line, `hashKeys` = keys
 * whose unquoted value contains "#".
 */
export function validateFollowUpVerifyEnv(
  testEnv: Record<string, string | undefined> | null,
  realUrl: string | undefined,
  confirm: string | undefined,
  hashKeys: string[] = [],
): FollowUpVerifyEnv {
  const fail = (problem: string): never => {
    throw new Error(`Follow-up verification configuration error: ${problem}. Nothing was contacted. See docs/HOSTED_RLS_TESTING.md.`);
  };
  if (!testEnv) return fail(".env.e2e.local (the TEST project) is missing");
  const cut = hashKeys.filter((k) => (REQUIRED as readonly string[]).includes(k));
  if (cut.length > 0) fail(`${cut.join(", ")} contains "#" without quotes and would be cut short; quote the value`);
  for (const key of REQUIRED) if (!testEnv[key]?.trim()) fail(`${key} is missing in .env.e2e.local`);

  const url = testEnv.NEXT_PUBLIC_SUPABASE_URL!.trim().replace(/\/+$/, "");
  const projectRef = projectRefOf(url) ?? fail("NEXT_PUBLIC_SUPABASE_URL must be https://<project-ref>.supabase.co");
  const realRef = projectRefOf(realUrl);
  if (realRef === projectRef || (realUrl && realUrl.trim().replace(/\/+$/, "").toLowerCase() === url.toLowerCase())) {
    fail("the project in .env.e2e.local is the one in .env.local (your regular project); use the dedicated test project");
  }
  const key = testEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!.trim();
  if (!key.startsWith("sb_publishable_")) fail("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key (sb_publishable_…)");
  if (!confirm?.trim()) fail("CONFIRM_TEST_PROJECT is not set; set it to the test project's reference to confirm the target");
  if (confirm!.trim().toLowerCase() !== projectRef) fail("CONFIRM_TEST_PROJECT does not match the project in .env.e2e.local");

  return {
    url,
    publishableKey: key,
    projectRef,
    ownerPassword: testEnv.FOLLOW_UP_VERIFY_OWNER_PASSWORD!,
    otherPassword: testEnv.FOLLOW_UP_VERIFY_OTHER_PASSWORD!,
  };
}

function readEnvFile(name: string): { values: Record<string, string | undefined>; hashKeys: string[] } | null {
  const path = resolve(process.cwd(), name);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  return { values: parseEnv(text), hashKeys: unquotedHashKeys(text) };
}

/** Reads and checks the configuration (no network access). */
export function loadFollowUpVerifyEnv(): FollowUpVerifyEnv {
  const testFile = readEnvFile(".env.e2e.local");
  const realUrl = readEnvFile(".env.local")?.values.NEXT_PUBLIC_SUPABASE_URL;
  return validateFollowUpVerifyEnv(testFile?.values ?? null, realUrl, process.env.CONFIRM_TEST_PROJECT, testFile?.hashKeys ?? []);
}
