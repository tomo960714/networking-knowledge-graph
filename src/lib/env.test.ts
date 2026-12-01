import { describe, expect, it } from "vitest";
import { parseSupabaseEnv } from "./env";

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
