/**
 * Password change: the password policy and the mapping of Supabase Auth
 * answers to safe, fixed messages. Pure (no Next.js or Supabase imports), so
 * it can be unit tested.
 *
 * The policy mirrors the hosted Auth settings (minimum length 12; lower-case
 * and upper-case letters and digits). Supabase checks the same rules on the
 * server; checking them here gives specific messages and avoids a request.
 * Passwords are never trimmed or normalized: what was typed is what is sent.
 */

export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt, used by Supabase Auth, only considers the first 72 bytes. */
export const PASSWORD_MAX_BYTES = 72;

export const PASSWORD_REQUIREMENTS =
  `At least ${PASSWORD_MIN_LENGTH} characters, with upper-case and lower-case letters (A–Z, a–z) and digits; at most ${PASSWORD_MAX_BYTES} bytes.`;

export type PasswordField = "current_password" | "new_password" | "confirm_password";
export type PasswordFieldErrors = Partial<Record<PasswordField, string>>;

export type PasswordChangeInput = { current: string; next: string; confirm: string };

export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Characters as the user sees them (code points, not UTF-16 units). */
function characterCount(value: string): number {
  return [...value].length;
}

/** Field errors for a password change, or null when it may be sent. */
export function validatePasswordChange({ current, next, confirm }: PasswordChangeInput): PasswordFieldErrors | null {
  const errors: PasswordFieldErrors = {};
  if (current.length === 0) errors.current_password = "Enter your current password.";
  if (next.length === 0) {
    errors.new_password = "Enter a new password.";
  } else if (characterCount(next) < PASSWORD_MIN_LENGTH) {
    errors.new_password = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  } else if (utf8Length(next) > PASSWORD_MAX_BYTES) {
    errors.new_password = `Use at most ${PASSWORD_MAX_BYTES} bytes (fewer characters if you use accented letters or symbols).`;
  } else if (!/[a-z]/.test(next) || !/[A-Z]/.test(next) || !/[0-9]/.test(next)) {
    errors.new_password = "Include upper-case and lower-case letters (A–Z, a–z) and digits.";
  } else if (current.length > 0 && next === current) {
    errors.new_password = "Choose a password that differs from your current one.";
  }
  if (confirm.length === 0) {
    errors.confirm_password = "Enter the new password again.";
  } else if (next.length > 0 && confirm !== next) {
    errors.confirm_password = "The passwords do not match.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/**
 * How a failed `updateUser` call is reported.
 * - `rejected`: Auth answered definitively; the password was NOT changed.
 * - `signed_out`: no valid session; the password was NOT changed.
 * - `uncertain`: no usable answer (network, timeout, server error); the
 *   password MAY have been changed.
 */
export type PasswordUpdateFailure =
  | { kind: "rejected"; message: string; fieldErrors?: PasswordFieldErrors }
  | { kind: "signed_out"; message: string }
  | { kind: "uncertain"; message: string };

export const MESSAGES = {
  notChanged: "Your password was not changed.",
  currentIncorrect: "Your current password is incorrect. Your password was not changed.",
  weak: "The new password is too weak. Your password was not changed.",
  same: "The new password must differ from your current one. Your password was not changed.",
  rateLimited: "Too many attempts. Wait a few minutes, then try again. Your password was not changed.",
  signedOut: "Your session has expired, so your password was not changed. Sign in again, then retry.",
  reauthentication:
    "The sign-in service asks for an extra confirmation that this app does not support. Your password was not changed. Contact the administrator.",
  uncertain:
    "It is not certain whether your password was changed: the sign-in service did not answer properly. Do not submit the form again. " +
    "Instead, open a private browser window and sign in with your NEW password. If that fails, sign in with your current password. " +
    "If neither works, contact the administrator.",
} as const;

export const CHANGED_MESSAGE =
  "Your password was changed. Your other signed-in sessions were signed out; one that is already open may keep working for up to an hour.";
export const CHANGED_OTHERS_UNCONFIRMED_MESSAGE =
  "Your password was changed. Signing out your other sessions could not be confirmed: sign out on your other devices yourself. " +
  "They can no longer sign in with the old password.";

/** Error codes the Auth server uses for a missing or wrong current password (they differ between versions). */
const CURRENT_PASSWORD_CODES = new Set([
  "current_password_mismatch",
  "current_password_invalid",
  "current_password_required",
  "invalid_credentials",
]);
const SIGNED_OUT_CODES = new Set(["bad_jwt", "no_authorization", "session_not_found", "session_expired", "user_not_found"]);

type AuthErrorLike = { name?: unknown; status?: unknown; code?: unknown };

/**
 * Classifies the error of `updateUser` (or a thrown value). Never uses the
 * error's own message text, which is not meant for users.
 */
export function classifyPasswordUpdateError(error: unknown): PasswordUpdateFailure {
  const e = (typeof error === "object" && error !== null ? error : {}) as AuthErrorLike;
  const name = typeof e.name === "string" ? e.name : "";
  const status = typeof e.status === "number" ? e.status : undefined;
  const code = typeof e.code === "string" ? e.code : undefined;

  if (name === "AuthSessionMissingError") return { kind: "signed_out", message: MESSAGES.signedOut };
  // No (readable) answer: the request may have been applied.
  if (name === "AuthRetryableFetchError" || name === "AuthUnknownError") return { kind: "uncertain", message: MESSAGES.uncertain };
  if (name !== "AuthApiError" || status === undefined || status === 0 || status >= 500) {
    return { kind: "uncertain", message: MESSAGES.uncertain };
  }

  if (status === 429 || code === "over_request_rate_limit") return { kind: "rejected", message: MESSAGES.rateLimited };
  if (code && CURRENT_PASSWORD_CODES.has(code)) {
    return { kind: "rejected", message: MESSAGES.currentIncorrect, fieldErrors: { current_password: "Incorrect current password." } };
  }
  if (code === "weak_password") {
    return { kind: "rejected", message: MESSAGES.weak, fieldErrors: { new_password: PASSWORD_REQUIREMENTS } };
  }
  if (code === "same_password") {
    return { kind: "rejected", message: MESSAGES.same, fieldErrors: { new_password: "Choose a password that differs from your current one." } };
  }
  if (code === "reauthentication_needed" || code === "reauth_nonce_missing" || code === "reauthentication_not_valid") {
    return { kind: "rejected", message: MESSAGES.reauthentication };
  }
  if ((code && SIGNED_OUT_CODES.has(code)) || status === 401) return { kind: "signed_out", message: MESSAGES.signedOut };
  // Any other 4xx: a definitive refusal.
  return { kind: "rejected", message: MESSAGES.notChanged };
}
