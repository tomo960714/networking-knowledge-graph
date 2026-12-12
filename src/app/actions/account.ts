"use server";

import { getSession } from "@/lib/auth/session";
import {
  CHANGED_MESSAGE, CHANGED_OTHERS_UNCONFIRMED_MESSAGE, classifyPasswordUpdateError, MESSAGES, validatePasswordChange,
  type PasswordFieldErrors,
} from "@/lib/auth/password";

/**
 * Result of a password change. Never contains a password: the form only
 * gets an outcome, a fixed message and field errors.
 *
 * - `invalid` / `rejected` / `signed_out`: the password was NOT changed.
 * - `uncertain`: no usable answer; the password MAY have been changed.
 * - `changed`: the Auth server confirmed the new password. `othersSignedOut`
 *   tells whether signing out the other sessions was confirmed.
 */
export type ChangePasswordState =
  | { status: "idle" }
  | { status: "invalid" | "rejected"; message: string; fieldErrors?: PasswordFieldErrors }
  | { status: "signed_out" | "uncertain"; message: string }
  | { status: "changed"; othersSignedOut: boolean; message: string };

/** Exactly what was typed; never trimmed. A missing or non-text field counts as empty. */
function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Changes the signed-in user's own password. The account is the verified
 * session's user: no email or user id is read from the form. Supabase Auth
 * checks the current password itself ("Require current password when
 * updating" must be enabled in the project's Auth settings).
 *
 * Passwords are never logged, stored or returned. Nothing is retried.
 */
export async function changePassword(_prev: ChangePasswordState, formData: FormData): Promise<ChangePasswordState> {
  const current = field(formData, "current_password");
  const next = field(formData, "new_password");
  const confirm = field(formData, "confirm_password");

  const session = await getSession();
  if (!session) return { status: "signed_out", message: MESSAGES.signedOut };

  const fieldErrors = validatePasswordChange({ current, next, confirm });
  if (fieldErrors) return { status: "invalid", message: "Check the highlighted fields. Your password was not changed.", fieldErrors };

  let failure: unknown = null;
  try {
    // `current_password` is sent as is; the Auth server verifies it.
    const { error } = await session.db.auth.updateUser({ password: next, current_password: current });
    failure = error;
  } catch (thrown) {
    failure = thrown ?? new Error("unknown");
  }
  if (failure) {
    const outcome = classifyPasswordUpdateError(failure);
    if (outcome.kind === "rejected") return { status: "rejected", message: outcome.message, fieldErrors: outcome.fieldErrors };
    return { status: outcome.kind, message: outcome.message };
  }

  // Confirmed: the password is changed. Revoke the other sessions (refresh
  // tokens); this one stays. A failure here must not be reported as a
  // failed password change.
  let othersSignedOut = false;
  try {
    const { error } = await session.db.auth.signOut({ scope: "others" });
    othersSignedOut = !error;
  } catch {
    othersSignedOut = false;
  }
  return othersSignedOut
    ? { status: "changed", othersSignedOut: true, message: CHANGED_MESSAGE }
    : { status: "changed", othersSignedOut: false, message: CHANGED_OTHERS_UNCONFIRMED_MESSAGE };
}
