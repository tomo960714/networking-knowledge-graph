/**
 * Converts Supabase/PostgREST errors into one app-level error type with a
 * user-facing message. Never includes credentials or row data.
 */

import type { PostgrestError } from "@supabase/supabase-js";
import type { FieldErrors } from "@/lib/validation/fields";

export type DataErrorKind =
  | "validation" // input rejected before reaching the database
  | "not_found"
  | "conflict" // duplicate name
  | "in_use" // referenced by other records
  | "has_children" // task with subtasks needs an explicit delete option
  | "invalid" // database constraint rejected the data
  | "unauthorized"
  // The client-generated id of a new record already belongs to a different
  // record (create_follow_ups: follow_ups_id_conflict). Nothing was created.
  | "id_conflict"
  // A transient transaction failure (serialization failure 40001, deadlock
  // 40P01). The transaction was rolled back: nothing changed, and sending
  // the same request again is safe.
  | "retryable"
  // No answer from the database (connection failure, timeout, unreadable
  // response). The change MAY have been applied; only idempotent requests
  // (e.g. follow-up creation with the same ids and values) may be re-sent.
  | "unavailable"
  | "unknown";

export class DataError extends Error {
  readonly kind: DataErrorKind;
  readonly fieldErrors?: FieldErrors;
  readonly code?: string;

  constructor(
    kind: DataErrorKind,
    message: string,
    options: { fieldErrors?: FieldErrors; code?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "DataError";
    this.kind = kind;
    this.fieldErrors = options.fieldErrors;
    this.code = options.code;
  }
}

export function validationError(fieldErrors: FieldErrors): DataError {
  return new DataError("validation", "Please correct the highlighted fields.", { fieldErrors });
}

/**
 * Messages raised by our own triggers and functions are already written for
 * users; Postgres' built-in constraint messages are not.
 */
function isBuiltInConstraintMessage(message: string): boolean {
  return /violates|new row for relation|null value in column/i.test(message);
}

/** Field errors for follow_ups CHECK constraints (matched by constraint name). */
const FOLLOW_UP_CHECKS: [constraint: string, field: string, message: string][] = [
  ["follow_ups_title_check", "title", "Enter a title of 1–200 characters"],
  ["follow_ups_description_check", "description", "Must be at most 10000 characters"],
  ["follow_ups_due_date_check", "due_date", "Choose a date between 2000-01-01 and 2099-12-31"],
  ["follow_ups_meeting_pair_check", "meeting_note_id", "Choose a meeting and its person together"],
];

export const FOLLOW_UP_ID_CONFLICT_MESSAGE =
  "This request created nothing: a follow-up with the same id but different content already exists. " +
  "An earlier attempt may have saved it — reload the page to check before trying again.";

/**
 * PostgREST rejected the access token (PGRST301 invalid or undecodable,
 * PGRST302 missing, PGRST303 claims invalid, e.g. expired). The session was
 * valid moments earlier (runAction checks it first), so this is usually a
 * token that just expired, but it can also be a wrong device clock or a
 * configuration problem — the message does not claim the session expired.
 */
export const TOKEN_REJECTED_CODES: ReadonlySet<string> = new Set(["PGRST301", "PGRST302", "PGRST303"]);
export const TOKEN_REJECTED_MESSAGE =
  "The server did not accept your sign-in, so nothing was saved. Keep this tab open, sign in again in a new tab, " +
  "then come back and retry. If this keeps happening, check this device's date and time.";

export const UNAVAILABLE_MESSAGE =
  "No response from the database, so it is not certain whether the change was saved. " +
  "Reload the page to check before repeating it.";

/**
 * `status` is the HTTP status of the response, when known (0 when the
 * request failed before any response).
 */
export function fromPostgrestError(error: PostgrestError, status?: number): DataError {
  const { code, message } = error;
  const opts = { code, cause: error };

  // An empty code means no database answer (see the "" case below).
  switch (code || "") {
    case "PGRST116": // .single() found no row
    case "P0002":
      return new DataError("not_found", "The entry no longer exists.", opts);
    case "23505":
      // Raised by create_follow_ups(); PostgREST does not pass the constraint
      // name on, so the function's own message is matched as well.
      if (/follow_ups_id_conflict|already uses follow-up id/i.test(message)) {
        return new DataError("id_conflict", FOLLOW_UP_ID_CONFLICT_MESSAGE, opts);
      }
      return new DataError("conflict", "An entry with this name already exists.", opts);
    case "23001":
      return new DataError("in_use", "This item is still in use and cannot be deleted.", opts);
    case "23503":
      // "update or delete on table … violates foreign key constraint": the row
      // being deleted is still referenced. (PostgreSQL ≤ 17 also uses 23503 for
      // ON DELETE RESTRICT; 18+ uses 23001, handled above.)
      if (/update or delete on table/i.test(message)) {
        return message.includes("tasks_parent_fkey")
          ? new DataError("has_children", "This task has subtasks. Choose whether to keep or delete them.", opts)
          : new DataError("in_use", "This item is still in use and cannot be deleted.", opts);
      }
      if (message.includes("follow_ups_entity_fkey")) {
        return new DataError(
          "invalid",
          "The linked entry no longer exists or is not accessible. Reload the page.",
          { ...opts, fieldErrors: { entity_id: "Choose an existing entry" } },
        );
      }
      if (message.includes("follow_ups_meeting_fkey")) {
        return new DataError(
          "invalid",
          "The originating meeting must be an existing meeting note of the selected person.",
          { ...opts, fieldErrors: { meeting_note_id: "Choose a meeting of this person" } },
        );
      }
      if (message.includes("relationships_source_note_fkey")) {
        return new DataError(
          "invalid",
          "The originating meeting must be a meeting note of the relationship's source person.",
          { ...opts, fieldErrors: { source_note_id: "Choose a meeting with the source person" } },
        );
      }
      return isBuiltInConstraintMessage(message)
        ? new DataError("invalid", "A referenced entry does not exist.", opts)
        : new DataError("invalid", message, opts);
    case "23514": {
      const check = FOLLOW_UP_CHECKS.find(([constraint]) => message.includes(constraint));
      if (check) {
        return new DataError("invalid", "Some values are invalid.", { ...opts, fieldErrors: { [check[1]]: check[2] } });
      }
      return isBuiltInConstraintMessage(message)
        ? new DataError("invalid", "Some values are invalid.", opts)
        : new DataError("invalid", message, opts);
    }
    case "23502":
    case "22P02": // invalid text representation (e.g. bad uuid or enum)
      return isBuiltInConstraintMessage(message) || code === "22P02"
        ? new DataError("invalid", "Some values are invalid.", opts)
        : new DataError("invalid", message, opts);
    case "22007": // invalid datetime format
    case "22008": // datetime field overflow (e.g. 2026-02-30)
    case "22023": // invalid parameter value (e.g. create_follow_ups() payload rules)
      return new DataError("invalid", "Some values are invalid.", opts);
    case "42501": // e.g. no session: the request ran as anon, which has no privileges
      return new DataError("unauthorized", "You are not signed in or not allowed to do this.", opts);
    case "PGRST301":
    case "PGRST302":
    case "PGRST303":
      return new DataError("unauthorized", TOKEN_REJECTED_MESSAGE, opts);
    case "40001": // serialization_failure
    case "40P01": // deadlock_detected
      // The transaction was rolled back, so repeating the request is safe.
      return new DataError("retryable", "The database was busy and the change was not applied. Please try again.", opts);
    case "":
      // No database error code. supabase-js reports a failed request (status
      // 0: no connection, timeout), a gateway failure (5xx) or a successful
      // response it could not read this way — in all of these the change may
      // have been applied. A code-less 4xx is a definitive rejection by the
      // API gateway (e.g. an invalid API key): nothing was applied, and it is
      // not a lost response.
      if (status !== undefined && status >= 400 && status < 500) {
        return new DataError("unknown", "The server rejected the request. Nothing was saved.", opts);
      }
      return new DataError("unavailable", UNAVAILABLE_MESSAGE, opts);
    default:
      return new DataError("unknown", "Something went wrong while saving. Please try again.", opts);
  }
}
