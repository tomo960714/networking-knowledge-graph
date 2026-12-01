/**
 * Result type returned by every Server Action. Serializable, never throws to
 * the client, and carries an error kind the UI can react to.
 */

import type { DataErrorKind } from "@/lib/db/errors";

export type ActionErrorKind = DataErrorKind;

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; kind: ActionErrorKind; message: string; fieldErrors?: Record<string, string> };

/**
 * Shown when a request needs a session that has expired (or was signed out in
 * another tab). Unsaved edits stay in the current tab, so the safe recovery is
 * signing in in a new tab and then retrying here.
 */
export const SESSION_EXPIRED_MESSAGE =
  "Your session has expired. Nothing was saved. Keep this tab open, sign in again in a new tab, then come back and retry.";
