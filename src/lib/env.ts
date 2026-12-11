/**
 * Validated access to the public Supabase configuration.
 *
 * Only NEXT_PUBLIC_* values belong here: they are inlined into the browser
 * bundle by Next.js and are safe to expose (the publishable key is designed
 * for client use and is protected by Row Level Security).
 *
 * Server-only secrets must never be read through this module.
 */

export type SupabaseEnv = {
  url: string;
  publishableKey: string;
};

export type EnvResult =
  | { ok: true; env: SupabaseEnv }
  | { ok: false; missing: string[]; invalid: string[] };

type RawEnv = {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string;
};

/** Pure validation, so it can be unit tested without touching process.env. */
export function parseSupabaseEnv(raw: RawEnv): EnvResult {
  const missing: string[] = [];
  const invalid: string[] = [];

  const url = raw.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey = raw.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!url) {
    missing.push("NEXT_PUBLIC_SUPABASE_URL");
  } else if (!isHttpUrl(url)) {
    invalid.push("NEXT_PUBLIC_SUPABASE_URL");
  }

  if (!publishableKey) {
    missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  } else if (!isPublishableKey(publishableKey)) {
    // Only a modern publishable key may reach the browser: secret keys
    // (sb_secret_…), legacy JWT keys (anon or service_role) and malformed
    // values are refused. Same format as the manual QA launcher.
    invalid.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }

  if (missing.length > 0 || invalid.length > 0) {
    return { ok: false, missing, invalid };
  }

  return { ok: true, env: { url: url!, publishableKey: publishableKey! } };
}

/** Modern publishable key format (sb_publishable_…). */
export const PUBLISHABLE_KEY_PATTERN = /^sb_publishable_[A-Za-z0-9_-]+$/;

export function isPublishableKey(key: string): boolean {
  return PUBLISHABLE_KEY_PATTERN.test(key);
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Reads the configuration from process.env.
 * The variables are referenced literally so Next.js can inline them
 * into client bundles.
 */
export function readSupabaseEnv(): EnvResult {
  return parseSupabaseEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
}

/** Throws a descriptive error (names only, never values) when misconfigured. */
export function requireSupabaseEnv(): SupabaseEnv {
  const result = readSupabaseEnv();
  if (!result.ok) {
    const problems = [
      ...result.missing.map((name) => `${name} is missing`),
      ...result.invalid.map((name) =>
        name === "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"
          ? `${name} is invalid (expected a publishable key, sb_publishable_…; secret and legacy keys are refused)`
          : `${name} is invalid`,
      ),
    ];
    throw new Error(
      `Supabase configuration error: ${problems.join("; ")}. ` +
        "Copy .env.example to .env.local and fill in the values.",
    );
  }
  return result.env;
}
