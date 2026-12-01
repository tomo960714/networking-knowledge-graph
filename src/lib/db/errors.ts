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

export function fromPostgrestError(error: PostgrestError): DataError {
  const { code, message } = error;
  const opts = { code, cause: error };

  switch (code) {
    case "PGRST116": // .single() found no row
    case "P0002":
      return new DataError("not_found", "The entry no longer exists.", opts);
    case "23505":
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
    case "23514":
    case "23502":
    case "22P02": // invalid text representation (e.g. bad uuid or enum)
      return isBuiltInConstraintMessage(message) || code === "22P02"
        ? new DataError("invalid", "Some values are invalid.", opts)
        : new DataError("invalid", message, opts);
    case "42501":
    case "PGRST301": // JWT expired or invalid
      return new DataError("unauthorized", "You are not signed in or not allowed to do this.", opts);
    default:
      return new DataError("unknown", "Something went wrong while saving. Please try again.", opts);
  }
}
