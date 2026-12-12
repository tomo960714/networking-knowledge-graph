/**
 * Password-change policy and the mapping of Supabase Auth errors to fixed
 * messages. All values are synthetic (never real credentials).
 */
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError, AuthUnknownError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  classifyPasswordUpdateError, MESSAGES, PASSWORD_MAX_BYTES, utf8Length, validatePasswordChange,
} from "./password";

const OLD = "Synthetic-Old-Value-1";
const NEW = "Synthetic-New-Value-2";
const change = (next: string, extra: Partial<{ current: string; confirm: string }> = {}) =>
  validatePasswordChange({ current: extra.current ?? OLD, next, confirm: extra.confirm ?? next });

describe("password policy", () => {
  it("accepts a valid change", () => {
    expect(change(NEW)).toBeNull();
  });

  it("reports every missing field", () => {
    expect(validatePasswordChange({ current: "", next: "", confirm: "" })).toEqual({
      current_password: "Enter your current password.",
      new_password: "Enter a new password.",
      confirm_password: "Enter the new password again.",
    });
  });

  it("requires at least 12 characters", () => {
    expect(change("Short1Aa")?.new_password).toMatch(/at least 12 characters/);
    expect(change("Abcdefghij12")).toBeNull(); // exactly 12
  });

  it("requires upper-case and lower-case letters and digits", () => {
    for (const weak of ["synthetic-new-value-2", "SYNTHETIC-NEW-VALUE-2", "Synthetic-New-Value-x"]) {
      expect(change(weak)?.new_password, weak).toMatch(/upper-case and lower-case letters/);
    }
  });

  it("limits the new password to 72 UTF-8 bytes (not characters)", () => {
    const atLimit = `Aa1${"€".repeat(23)}`; // 3 + 23 × 3 = 72 bytes, 26 characters
    const overLimit = `Aa1${"€".repeat(24)}`; // 75 bytes
    expect(utf8Length(atLimit)).toBe(PASSWORD_MAX_BYTES);
    expect(change(atLimit)).toBeNull();
    expect(change(overLimit)?.new_password).toMatch(/at most 72 bytes/);
    expect(change(`Aa1${"x".repeat(70)}`)?.new_password).toMatch(/at most 72 bytes/); // 73 ASCII bytes
  });

  it("counts characters, not UTF-16 units, for the minimum length", () => {
    // 11 characters but 19 UTF-16 units: too short.
    expect(change(`Aa1${"😀".repeat(8)}`)?.new_password).toMatch(/at least 12 characters/);
    // 12 characters (3 + 9 emoji, 39 bytes): long enough.
    expect(change(`Aa1${"😀".repeat(9)}`)).toBeNull();
  });

  it("requires the new password to differ and to match its confirmation", () => {
    expect(change(OLD)?.new_password).toMatch(/differs from your current one/);
    expect(change(NEW, { confirm: `${NEW}x` })?.confirm_password).toBe("The passwords do not match.");
  });

  it("never trims: surrounding spaces are part of the password", () => {
    expect(change(` ${OLD} `)).toBeNull(); // differs from OLD because of the spaces
    expect(change(NEW, { confirm: `${NEW} ` })?.confirm_password).toBe("The passwords do not match.");
  });
});

describe("Auth error classification", () => {
  const api = (status: number, code?: string) => new AuthApiError("raw server text Synthetic-New-Value-2", status, code);

  it("a wrong or missing current password is a definitive refusal on the current-password field", () => {
    for (const code of ["current_password_mismatch", "current_password_invalid", "current_password_required", "invalid_credentials"]) {
      expect(classifyPasswordUpdateError(api(400, code)), code).toEqual({
        kind: "rejected", message: MESSAGES.currentIncorrect, fieldErrors: { current_password: "Incorrect current password." },
      });
    }
  });

  it("rate limits, weak and same passwords, reauthentication and other 4xx are refusals", () => {
    expect(classifyPasswordUpdateError(api(429, "over_request_rate_limit"))).toMatchObject({ kind: "rejected", message: MESSAGES.rateLimited });
    expect(classifyPasswordUpdateError(api(429))).toMatchObject({ kind: "rejected", message: MESSAGES.rateLimited });
    expect(classifyPasswordUpdateError(api(422, "weak_password"))).toMatchObject({ kind: "rejected", message: MESSAGES.weak });
    expect(classifyPasswordUpdateError(api(422, "same_password"))).toMatchObject({ kind: "rejected", message: MESSAGES.same });
    expect(classifyPasswordUpdateError(api(400, "reauthentication_needed"))).toMatchObject({ kind: "rejected", message: MESSAGES.reauthentication });
    expect(classifyPasswordUpdateError(api(400, "validation_failed"))).toEqual({ kind: "rejected", message: MESSAGES.notChanged });
  });

  it("a missing or rejected session means signed out", () => {
    expect(classifyPasswordUpdateError(new AuthSessionMissingError())).toEqual({ kind: "signed_out", message: MESSAGES.signedOut });
    expect(classifyPasswordUpdateError(api(403, "session_not_found"))).toMatchObject({ kind: "signed_out" });
    expect(classifyPasswordUpdateError(api(401))).toMatchObject({ kind: "signed_out" });
  });

  it("no usable answer is uncertain: network, gateway, server errors, unreadable answers, thrown values", () => {
    for (const error of [
      new AuthRetryableFetchError("fetch failed", 0),
      new AuthRetryableFetchError("bad gateway", 502),
      api(500, "unexpected_failure"),
      new AuthUnknownError("unreadable", new Error("x")),
      new TypeError("fetch failed"),
      "a string",
      null,
    ]) {
      expect(classifyPasswordUpdateError(error)).toEqual({ kind: "uncertain", message: MESSAGES.uncertain });
    }
  });

  it("never passes the server's own message text on", () => {
    const all = [api(400, "current_password_mismatch"), api(400, "something_new"), api(500), api(429)].map((e) => JSON.stringify(classifyPasswordUpdateError(e)));
    for (const text of all) {
      expect(text).not.toContain("raw server text");
      expect(text).not.toContain(NEW);
    }
  });
});
