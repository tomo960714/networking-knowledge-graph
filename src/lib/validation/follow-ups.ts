/**
 * Validation of follow-up input, mirroring the follow_ups constraints and the
 * rules of create_follow_ups() (supabase/migrations/20261130120000_follow_ups.sql).
 * The database stays authoritative for everything that needs stored data:
 * that the linked entry and the meeting exist, belong to the user, have the
 * stated kinds, and that the meeting note is a meeting of that person.
 *
 * Normalization is deterministic (trimmed text, empty optional text → null,
 * lower-case ids), so the same input always produces the same payload. That
 * matters for retries: create_follow_ups() accepts a repeated id only when
 * the stored values equal the request.
 */

import { ENTITY_KINDS, FOLLOW_UP_DUE_DATE_RANGE, LIMITS, type EntityKind } from "@/lib/db/constants";
import type { FollowUpCreateItem } from "@/lib/db/database.types";
import {
  isoDate,
  oneOf,
  optionalText,
  optionalUuid,
  requiredText,
  uuid,
  validateObject,
  type FieldCheck,
  type FieldErrors,
  type ValidationResult,
} from "./fields";

const fail = (error: string): FieldCheck<never> => ({ ok: false, error });

/**
 * Optional due date: a calendar date (YYYY-MM-DD, leap years included) from
 * 2000-01-01 to 2099-12-31. Kept as the date string — never converted to a
 * Date or a timestamp, so no time zone can shift it.
 */
export function optionalDueDate(input: unknown): FieldCheck<string | null> {
  if (input === null || input === undefined || input === "") return { ok: true, value: null };
  const date = isoDate(input);
  if (!date.ok) return date;
  const { min, max } = FOLLOW_UP_DUE_DATE_RANGE;
  // Same-length YYYY-MM-DD strings compare like dates.
  if (date.value < min || date.value > max) return fail(`Choose a date between ${min} and ${max}`);
  return date;
}

const contentSchema = {
  title: requiredText(LIMITS.followUpTitle),
  description: optionalText(LIMITS.longText),
  due_date: optionalDueDate,
};

const createSchema = {
  id: uuid,
  entity_id: uuid,
  entity_kind: oneOf(ENTITY_KINDS),
  ...contentSchema,
  meeting_note_id: optionalUuid,
  meeting_person_id: optionalUuid,
};

/** A validated creation item, exactly as sent to create_follow_ups(). */
export type FollowUpCreateInput = Required<FollowUpCreateItem>;
export type FollowUpUpdateInput = Partial<Pick<FollowUpCreateInput, "title" | "description" | "due_date">>;
export type FollowUpLinkInput = { entity_id: string; entity_kind: EntityKind };

const notAnObject = <T>(): ValidationResult<T> => ({ ok: false, errors: { _: "Invalid input" } });
const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" && input !== null && !Array.isArray(input);

/**
 * One new follow-up. Requires the client-generated `id` (reused unchanged on
 * every retry). Rejects every other field, including owner_id, is_completed,
 * completed_at, created_at and updated_at: a new follow-up is always open.
 */
export function validateFollowUpCreate(input: unknown): ValidationResult<FollowUpCreateInput> {
  if (!isRecord(input)) return notAnObject();
  const result = validateObject(createSchema, input, "create");
  if (!result.ok) return result;
  const v = result.value;
  // follow_ups_meeting_pair_check: a half reference would skip the meeting key check.
  if ((v.meeting_note_id === null) !== (v.meeting_person_id === null)) {
    const missing = v.meeting_note_id === null ? "meeting_note_id" : "meeting_person_id";
    return { ok: false, errors: { [missing]: "Choose a meeting and its person together" } };
  }
  return result;
}

/**
 * 1–50 new follow-ups for one create_follow_ups() call. Errors are keyed
 * `<index>.<field>` (e.g. `2.title`); duplicate ids within the batch are
 * rejected, like the database does.
 */
export function validateFollowUpBatch(input: unknown): ValidationResult<FollowUpCreateInput[]> {
  if (!Array.isArray(input)) return { ok: false, errors: { items: "Expected a list of follow-ups" } };
  if (input.length < 1 || input.length > LIMITS.followUpBatch) {
    return { ok: false, errors: { items: `Create between 1 and ${LIMITS.followUpBatch} follow-ups at a time` } };
  }
  const errors: FieldErrors = {};
  const items: FollowUpCreateInput[] = [];
  const seen = new Map<string, number>();
  input.forEach((raw, index) => {
    const result = validateFollowUpCreate(raw);
    if (!result.ok) {
      for (const [field, message] of Object.entries(result.errors)) errors[`${index}.${field}`] = message;
      return;
    }
    const first = seen.get(result.value.id);
    if (first !== undefined) {
      errors[`${index}.id`] = `The same id is used by item ${first + 1}`;
      return;
    }
    seen.set(result.value.id, index);
    items.push(result.value);
  });
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value: items };
}

/**
 * Edits to a follow-up's title, description and due date. The linked entry
 * (validateFollowUpLink), completion (separate operations) and the
 * originating meeting (fixed after creation) cannot be changed here.
 */
export function validateFollowUpUpdate(input: unknown): ValidationResult<FollowUpUpdateInput> {
  if (!isRecord(input)) return notAnObject();
  if (Object.keys(input).length === 0) return { ok: false, errors: { _: "Nothing to update" } };
  return validateObject(contentSchema, input, "update");
}

/** The new linked entry of a follow-up (re-linking). Both fields are required. */
export function validateFollowUpLink(input: unknown): ValidationResult<FollowUpLinkInput> {
  if (!isRecord(input)) return notAnObject();
  return validateObject({ entity_id: uuid, entity_kind: oneOf(ENTITY_KINDS) }, input, "create");
}

/** The id of an existing follow-up (update, re-link, complete, reopen, delete, lookups). */
export function validateFollowUpId(input: unknown): ValidationResult<string> {
  const id = uuid(input);
  return id.ok ? { ok: true, value: id.value } : { ok: false, errors: { id: id.error } };
}

/**
 * 1–50 follow-up ids for one authoritative batch read (reconciling a batch
 * creation). Ids are compared case-insensitively and returned lower-case;
 * a repeated id is rejected, because the caller must know exactly which
 * records it asked for.
 */
export function validateFollowUpIds(input: unknown): ValidationResult<string[]> {
  if (!Array.isArray(input)) return { ok: false, errors: { ids: "Expected a list of follow-up ids" } };
  if (input.length < 1 || input.length > LIMITS.followUpBatch) {
    return { ok: false, errors: { ids: `Look up between 1 and ${LIMITS.followUpBatch} follow-ups at a time` } };
  }
  const errors: FieldErrors = {};
  const ids: string[] = [];
  const seen = new Map<string, number>();
  input.forEach((raw, index) => {
    const id = uuid(raw);
    if (!id.ok) {
      errors[`${index}`] = id.error;
      return;
    }
    const first = seen.get(id.value);
    if (first !== undefined) {
      errors[`${index}`] = `The same id is used by item ${first + 1}`;
      return;
    }
    seen.set(id.value, index);
    ids.push(id.value);
  });
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value: ids };
}
