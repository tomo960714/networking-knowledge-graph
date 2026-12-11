/** The browser-test configuration guard: only a separate test project and a test account. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPublishableKey } from "@/lib/env";
import { e2eDistDir, OFFLINE_SMOKE, offlineSmokeEnv, unquotedHashKeys, validateE2EEnv } from "../../e2e/support/env";

const ok = {
  NEXT_PUBLIC_SUPABASE_URL: "https://test-ref.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  E2E_EMAIL: "e2e-runner@example.invalid",
  E2E_PASSWORD: "secret-test-password",
};

describe("browser-test configuration guard", () => {
  it("accepts a separate test project and a test account", () => {
    expect(validateE2EEnv(ok, "https://real-ref.supabase.co")).toMatchObject({
      supabaseUrl: ok.NEXT_PUBLIC_SUPABASE_URL, email: ok.E2E_EMAIL, port: 3200, baseURL: "http://127.0.0.1:3200",
    });
  });

  it("refuses a missing file or any missing value (no fallback to .env.local)", () => {
    expect(() => validateE2EEnv(null, undefined)).toThrow(".env.e2e.local is missing");
    for (const key of Object.keys(ok)) {
      expect(() => validateE2EEnv({ ...ok, [key]: " " }, undefined)).toThrow(`${key} is missing`);
    }
  });

  it("refuses the real project, even with different case or a trailing slash", () => {
    expect(() => validateE2EEnv(ok, "https://TEST-ref.supabase.co/")).toThrow("must not be the real project");
  });

  it("refuses an account that is not a dedicated test address, and bad URLs or ports", () => {
    expect(() => validateE2EEnv({ ...ok, E2E_EMAIL: "me@example.com" }, undefined)).toThrow("@example.invalid");
    expect(() => validateE2EEnv({ ...ok, NEXT_PUBLIC_SUPABASE_URL: "http://test-ref.supabase.co" }, undefined)).toThrow("https");
    expect(() => validateE2EEnv({ ...ok, NEXT_PUBLIC_SUPABASE_URL: "not a url" }, undefined)).toThrow("not a valid URL");
    expect(() => validateE2EEnv(ok, undefined, "80")).toThrow("E2E_PORT");
  });

  it("refuses a key that is not a modern publishable key, without echoing it (SEC-01)", () => {
    const legacyJwt = [{ alg: "HS256", typ: "JWT" }, { role: "service_role" }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).concat("synthetic-signature").join(".");
    const messages = new Set<string>();
    for (const key of ["sb_secret_synthetic_placeholder", legacyJwt, "sb_publishable_", "not-a-key"]) {
      let message = "";
      try {
        validateE2EEnv({ ...ok, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key }, undefined);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, key).toMatch(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key/);
      messages.add(message);
    }
    expect(messages.size).toBe(1); // the same message for every value: none is echoed
    expect([...messages][0].includes(legacyJwt)).toBe(false);
  });

  it("the offline smoke key is synthetic and accepted by the application's validation (SEC-01)", () => {
    expect(OFFLINE_SMOKE.supabaseKey).toMatch(/synthetic/);
    expect(isPublishableKey(OFFLINE_SMOKE.supabaseKey)).toBe(true);
    expect(OFFLINE_SMOKE.supabaseUrl).toMatch(/\.invalid$/);
  });

  it("refuses a placeholder .invalid project for the real test runs", () => {
    expect(() => validateE2EEnv({ ...ok, NEXT_PUBLIC_SUPABASE_URL: "https://offline-smoke.invalid" }, undefined)).toThrow("placeholder");
  });

  it("never puts a value into an error message", () => {
    try {
      validateE2EEnv({ ...ok, E2E_EMAIL: "someone@example.com" }, ok.NEXT_PUBLIC_SUPABASE_URL);
    } catch (error) {
      const message = String(error);
      for (const value of [...Object.values(ok), "someone@example.com"]) expect(message).not.toContain(value);
    }
  });
});

describe("unquoted # in .env.e2e.local", () => {
  it("flags only unquoted values containing #, and never returns values", () => {
    const text = [
      "# comment line",
      "E2E_PASSWORD=abc#def",
      "E2E_EMAIL='x#y@example.invalid'",
      'NEXT_PUBLIC_SUPABASE_URL="https://a#b"',
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=plain",
      "OTHER=`q#q`",
    ].join("\n");
    expect(unquotedHashKeys(text)).toEqual(["E2E_PASSWORD"]);
  });

  it("handles CRLF and export prefixes", () => {
    expect(unquotedHashKeys("export E2E_PASSWORD=a#b\r\nE2E_EMAIL=ok\r\n")).toEqual(["E2E_PASSWORD"]);
  });
});

describe("offline smoke configuration (E2E_SMOKE=1)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is built in, points at a host that can never resolve, and has no account", () => {
    const env = offlineSmokeEnv();
    expect(new URL(env.supabaseUrl).hostname.endsWith(".invalid")).toBe(true);
    expect(env).toMatchObject({ ...OFFLINE_SMOKE, email: "", password: "", port: 3200, baseURL: "http://127.0.0.1:3200" });
    expect(() => offlineSmokeEnv("80")).toThrow("E2E_PORT");
  });

  it("builds into its own folder, never the test-project build", () => {
    vi.stubEnv("E2E_SMOKE", "1");
    expect(e2eDistDir()).toBe(".next-e2e-smoke");
    vi.stubEnv("E2E_SMOKE", "0");
    expect(e2eDistDir()).toBe(".next-e2e");
  });
});
