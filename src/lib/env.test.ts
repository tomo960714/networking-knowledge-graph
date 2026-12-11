import { afterEach, describe, expect, it, vi } from "vitest";
import { isPublishableKey as qaLauncherAccepts } from "../../scripts/dev-qa-env";
import { validateE2EEnv } from "../../e2e/support/env";
import { isPublishableKey, parseSupabaseEnv, requireSupabaseEnv } from "./env";

const validUrl = "https://example-project.supabase.co";
const validKey = "sb_publishable_test";

describe("parseSupabaseEnv", () => {
  it("accepts a valid URL and publishable key", () => {
    const result = parseSupabaseEnv({
      NEXT_PUBLIC_SUPABASE_URL: validUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: validKey,
    });
    expect(result).toEqual({
      ok: true,
      env: { url: validUrl, publishableKey: validKey },
    });
  });

  it("trims surrounding whitespace", () => {
    const result = parseSupabaseEnv({
      NEXT_PUBLIC_SUPABASE_URL: `  ${validUrl}\n`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ` ${validKey} `,
    });
    expect(result.ok).toBe(true);
  });

  it("reports missing variables by name", () => {
    const result = parseSupabaseEnv({ NEXT_PUBLIC_SUPABASE_URL: "" });
    expect(result).toEqual({
      ok: false,
      missing: [
        "NEXT_PUBLIC_SUPABASE_URL",
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      ],
      invalid: [],
    });
  });

  it("rejects a malformed URL", () => {
    const result = parseSupabaseEnv({
      NEXT_PUBLIC_SUPABASE_URL: "not a url",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: validKey,
    });
    expect(result).toMatchObject({
      ok: false,
      invalid: ["NEXT_PUBLIC_SUPABASE_URL"],
    });
  });

  it("refuses a secret key in the public variable", () => {
    const result = parseSupabaseEnv({
      NEXT_PUBLIC_SUPABASE_URL: validUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_secret_should_not_be_here",
    });
    expect(result).toMatchObject({
      ok: false,
      invalid: ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"],
    });
  });
});

/**
 * Synthetic, deliberately low-entropy fixtures (no real credential). The
 * legacy JWT-shaped keys are built at runtime, so no token literal is stored.
 */
const syntheticLegacyJwt = (role: string) =>
  [{ alg: "HS256", typ: "JWT" }, { role }].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).concat("synthetic-signature").join(".");
const REFUSED_KEYS: [label: string, key: string][] = [
  ["modern secret key", "sb_secret_synthetic_placeholder"],
  ["legacy anon JWT", syntheticLegacyJwt("anon")],
  ["legacy service_role JWT", syntheticLegacyJwt("service_role")],
  ["prefix only", "sb_publishable_"],
  ["embedded space", "sb_publishable_bad key"],
  ["embedded newline", "sb_publishable_bad\nkey"],
  ["other characters", "sb_publishable_bad.key"],
  ["wrong prefix case", "SB_PUBLISHABLE_synthetic"],
  ["arbitrary text", "publishable"],
  ["old offline-smoke value", "offline-smoke-no-key"],
];
const ACCEPTED_KEYS = ["sb_publishable_test", "sb_publishable_Synthetic-Fixture_123"];

describe("publishable-key-only validation (SEC-01)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("the synthetic legacy fixtures are JWT-shaped", () => {
    for (const role of ["anon", "service_role"]) expect(syntheticLegacyJwt(role)).toMatch(/^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/);
  });

  it("accepts modern publishable keys", () => {
    for (const key of ACCEPTED_KEYS) {
      expect(parseSupabaseEnv({ NEXT_PUBLIC_SUPABASE_URL: validUrl, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key }), key).toMatchObject({ ok: true });
    }
  });

  it.each(REFUSED_KEYS)("refuses a %s", (_, key) => {
    const result = parseSupabaseEnv({ NEXT_PUBLIC_SUPABASE_URL: validUrl, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key });
    expect(result).toEqual({ ok: false, missing: [], invalid: ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] });
  });

  it("the configuration error names the variable and the expected format, never the value", () => {
    const messages = new Set<string>();
    for (const [label, key] of REFUSED_KEYS) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", validUrl);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
      let message = "";
      try {
        requireSupabaseEnv();
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, label).toMatch(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is invalid \(expected a publishable key/);
      for (const part of key.split(".").filter((p) => p.length > 16)) expect(message.includes(part), label).toBe(false);
      messages.add(message);
    }
    // Identical for every refused value: nothing of the value can be in it.
    expect(messages.size).toBe(1);
  });

  it("a missing key is reported as missing, not invalid", () => {
    expect(parseSupabaseEnv({ NEXT_PUBLIC_SUPABASE_URL: validUrl, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "  " })).toEqual({
      ok: false, missing: ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"], invalid: [],
    });
  });

  it("agrees with the manual QA launcher and the E2E guard on every fixture", () => {
    const e2e = (key: string) => {
      try {
        validateE2EEnv({
          NEXT_PUBLIC_SUPABASE_URL: "https://test-ref.supabase.co", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
          E2E_EMAIL: "e2e-runner@example.invalid", E2E_PASSWORD: "synthetic-e2e-password",
        }, undefined);
        return true;
      } catch {
        return false;
      }
    };
    for (const key of [...ACCEPTED_KEYS, ...REFUSED_KEYS.map(([, k]) => k)]) {
      const app = isPublishableKey(key);
      expect(qaLauncherAccepts(key), key).toBe(app);
      // The E2E guard trims first (like the app's parseSupabaseEnv); the fixtures have no surrounding whitespace.
      expect(e2e(key), key).toBe(app);
    }
  });
});
