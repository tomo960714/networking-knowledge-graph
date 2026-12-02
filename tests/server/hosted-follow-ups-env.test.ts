/**
 * Safety guards of the hosted follow-up verification (pure; no network, no
 * env files read). The verification itself only runs through
 * `npm run verify:hosted:follow-ups`, never in `npm test`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { projectRefOf, validateFollowUpVerifyEnv } from "../hosted/follow-ups-env";

const TEST_REF = "abcdefghijklmnopqrst";
const REAL_REF = "zyxwvutsrqponmlkjihg";
const testEnv = {
  NEXT_PUBLIC_SUPABASE_URL: `https://${TEST_REF}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_placeholder",
  FOLLOW_UP_VERIFY_OWNER_PASSWORD: "placeholder-owner",
  FOLLOW_UP_VERIFY_OTHER_PASSWORD: "placeholder-other",
};
const REAL_URL = `https://${REAL_REF}.supabase.co`;
const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

describe("hosted follow-up verification configuration", () => {
  it("accepts the dedicated test project when confirmed explicitly", () => {
    expect(validateFollowUpVerifyEnv(testEnv, REAL_URL, TEST_REF)).toEqual({
      url: `https://${TEST_REF}.supabase.co`, publishableKey: "sb_publishable_placeholder", projectRef: TEST_REF,
      ownerPassword: "placeholder-owner", otherPassword: "placeholder-other",
    });
    expect(validateFollowUpVerifyEnv({ ...testEnv, NEXT_PUBLIC_SUPABASE_URL: `https://${TEST_REF}.supabase.co/` }, REAL_URL, TEST_REF.toUpperCase()).url)
      .toBe(`https://${TEST_REF}.supabase.co`);
  });

  it("refuses the regular project from .env.local", () => {
    for (const url of [REAL_URL, `${REAL_URL}/`, REAL_URL.toUpperCase()]) {
      expect(errorOf(() => validateFollowUpVerifyEnv({ ...testEnv, NEXT_PUBLIC_SUPABASE_URL: url }, REAL_URL, REAL_REF))).toMatch(/regular project/);
    }
  });

  it("requires the per-run confirmation to match the project", () => {
    expect(errorOf(() => validateFollowUpVerifyEnv(testEnv, REAL_URL, undefined))).toMatch(/CONFIRM_TEST_PROJECT is not set/);
    expect(errorOf(() => validateFollowUpVerifyEnv(testEnv, REAL_URL, " "))).toMatch(/CONFIRM_TEST_PROJECT is not set/);
    expect(errorOf(() => validateFollowUpVerifyEnv(testEnv, REAL_URL, REAL_REF))).toMatch(/does not match/);
  });

  it("requires every value, a hosted https project URL and a publishable key", () => {
    expect(errorOf(() => validateFollowUpVerifyEnv(null, REAL_URL, TEST_REF))).toMatch(/\.env\.e2e\.local .* missing/);
    for (const key of Object.keys(testEnv)) {
      expect(errorOf(() => validateFollowUpVerifyEnv({ ...testEnv, [key]: "" }, REAL_URL, TEST_REF))).toMatch(new RegExp(`${key} is missing`));
    }
    for (const url of ["http://abcdefghijklmnopqrst.supabase.co", "https://example.invalid", "https://localhost:54321", "https://abcdefghijklmnopqrst.supabase.co/rest/v1", "nope"]) {
      expect(errorOf(() => validateFollowUpVerifyEnv({ ...testEnv, NEXT_PUBLIC_SUPABASE_URL: url }, REAL_URL, TEST_REF))).toMatch(/must be https/);
    }
    // A secret key and a legacy JWT-style anon key (fictional placeholders) are both refused.
    for (const key of ["sb_secret_placeholder", "legacy-jwt-anon-key-placeholder"]) {
      expect(errorOf(() => validateFollowUpVerifyEnv({ ...testEnv, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key }, REAL_URL, TEST_REF))).toMatch(/publishable key/);
    }
  });

  it("refuses values cut short by an unquoted #", () => {
    expect(errorOf(() => validateFollowUpVerifyEnv(testEnv, REAL_URL, TEST_REF, ["FOLLOW_UP_VERIFY_OWNER_PASSWORD"]))).toMatch(/without quotes/);
    expect(validateFollowUpVerifyEnv(testEnv, REAL_URL, TEST_REF, ["UNRELATED"]).projectRef).toBe(TEST_REF);
  });

  it("never puts configured values into error messages", () => {
    const messages = [
      errorOf(() => validateFollowUpVerifyEnv({ ...testEnv, NEXT_PUBLIC_SUPABASE_URL: REAL_URL }, REAL_URL, REAL_REF)),
      errorOf(() => validateFollowUpVerifyEnv(testEnv, REAL_URL, "wrong-ref")),
      errorOf(() => validateFollowUpVerifyEnv({ ...testEnv, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_secret_placeholder" }, REAL_URL, TEST_REF)),
    ].join("\n");
    for (const value of [TEST_REF, REAL_REF, "sb_secret_placeholder", "placeholder-owner", "wrong-ref"]) {
      expect(messages).not.toContain(value);
    }
  });

  it("projectRefOf recognises only hosted project URLs", () => {
    expect(projectRefOf(`https://${TEST_REF}.supabase.co`)).toBe(TEST_REF);
    expect(projectRefOf(undefined)).toBeNull();
    expect(projectRefOf("https://evil.example/abcdefghijklmnopqrst.supabase.co")).toBeNull();
  });
});

describe("hosted verification wiring", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };

  it("the follow-up run loads no env file into the process and uses its own config", () => {
    const script = pkg.scripts["verify:hosted:follow-ups"];
    expect(script).toBe("RUN_HOSTED_FOLLOW_UPS_VERIFY=1 vitest run --config vitest.hosted-follow-ups.config.mts");
    expect(script).not.toMatch(/env-file|\.env\.local/);
    const config = readFileSync("vitest.hosted-follow-ups.config.mts", "utf8");
    expect(config).toMatch(/include: \["tests\/hosted\/follow-ups\.test\.ts"\]/);
  });

  it("the existing verify:hosted (.env.local) can only run the initial-schema check", () => {
    expect(pkg.scripts["verify:hosted"]).toContain("--config vitest.hosted.config.mts");
    expect(readFileSync("vitest.hosted.config.mts", "utf8")).toMatch(/include: \["tests\/hosted\/rls\.test\.ts"\]/);
  });

  it("npm test never includes the hosted files", () => {
    expect(readFileSync("vitest.config.mts", "utf8")).toMatch(/exclude: \[\.\.\.configDefaults\.exclude, "tests\/hosted\/\*\*"\]/);
  });
});
