/**
 * Input validation mirroring the database constraints, so the user gets
 * clear field-level messages. The database remains the final authority.
 */

import {
  CONFIDENCE_LEVELS,
  CONTACT_STATUSES,
  ENTITY_KINDS,
  INTEREST_LEVELS,
  LIMITS,
  NOTE_KINDS,
  TAGGABLE_KINDS,
  type EntityKind,
} from "@/lib/db/constants";
import {
  boolean,
  coordinate,
  isoDate,
  oneOf,
  optionalOneOf,
  optionalText,
  optionalUrl,
  optionalUuid,
  requiredText,
  uuid,
  validateObject,
  type ValidationResult,
  type Output,
} from "./fields";

// -----------------------------------------------------------------------------
// Tasks, companies, people
// -----------------------------------------------------------------------------

export const taskSchema = {
  name: requiredText(LIMITS.name),
  description: optionalText(LIMITS.longText),
  potential_value: optionalText(LIMITS.longText),
  parent_id: optionalUuid,
};

export const companySchema = {
  name: requiredText(LIMITS.name),
  description: optionalText(LIMITS.longText),
  industry: optionalText(LIMITS.shortText),
  location: optionalText(LIMITS.shortText),
  website: optionalUrl(LIMITS.url),
  interest_level: optionalOneOf(INTEREST_LEVELS),
};

export const personSchema = {
  name: requiredText(LIMITS.name),
  job_title: optionalText(LIMITS.shortText),
  linkedin_url: optionalUrl(LIMITS.url),
  contact_status: (v: unknown) => (v === undefined ? oneOf(CONTACT_STATUSES)("identified") : oneOf(CONTACT_STATUSES)(v)),
  is_career_inspiration: (v: unknown) => boolean(v ?? false),
  is_networking_contact: (v: unknown) => boolean(v ?? false),
};

export type TaskInput = Output<typeof taskSchema>;
export type CompanyInput = Output<typeof companySchema>;
export type PersonInput = Output<typeof personSchema>;

export const validateTaskCreate = (input: Record<string, unknown>) =>
  validateObject(taskSchema, input, "create");
export const validateTaskUpdate = (input: Record<string, unknown>) =>
  validateObject(taskSchema, input, "update");
export const validateCompanyCreate = (input: Record<string, unknown>) =>
  validateObject(companySchema, input, "create");
export const validateCompanyUpdate = (input: Record<string, unknown>) =>
  validateObject(companySchema, input, "update");
export const validatePersonCreate = (input: Record<string, unknown>) =>
  validateObject(personSchema, input, "create");
export const validatePersonUpdate = (input: Record<string, unknown>) =>
  validateObject(personSchema, input, "update");

// -----------------------------------------------------------------------------
// Notes
// -----------------------------------------------------------------------------

const noteContentSchema = {
  note_date: isoDate,
  body: optionalText(LIMITS.noteText),
};

const meetingContentSchema = {
  ...noteContentSchema,
  topics: optionalText(LIMITS.noteText),
  recommendations: optionalText(LIMITS.noteText),
  takeaways: optionalText(LIMITS.noteText),
  next_steps: optionalText(LIMITS.noteText),
};

export type NoteContent = Output<typeof meetingContentSchema>;

export type NoteCreateInput = {
  entity_id: string;
  entity_kind: EntityKind;
  kind: "note" | "meeting";
} & Partial<NoteContent>;

export function validateNoteCreate(
  input: Record<string, unknown>,
): ValidationResult<NoteCreateInput> {
  const { entity_id, entity_kind, kind = "note", ...content } = input;
  const errors: Record<string, string> = {};

  const id = uuid(entity_id);
  if (!id.ok) errors.entity_id = id.error;
  const ek = oneOf(ENTITY_KINDS)(entity_kind);
  if (!ek.ok) errors.entity_kind = ek.error;
  const nk = oneOf(NOTE_KINDS)(kind);
  if (!nk.ok) errors.kind = nk.error;
  if (nk.ok && ek.ok && nk.value === "meeting" && ek.value !== "person") {
    errors.kind = "Meeting notes are only available for people";
  }

  const schema = nk.ok && nk.value === "meeting" ? meetingContentSchema : noteContentSchema;
  const contentResult = validateObject(
    schema,
    { note_date: todayIsoDate(), ...content },
    "update", // all content fields are optional
  );
  if (!contentResult.ok) Object.assign(errors, contentResult.errors);

  if (Object.keys(errors).length > 0 || !id.ok || !ek.ok || !nk.ok || !contentResult.ok) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: { entity_id: id.value, entity_kind: ek.value, kind: nk.value, ...contentResult.value },
  };
}

/** Validates edits to a note's contents. The note's kind decides which fields are allowed. */
export function validateNoteUpdate(kind: "note" | "meeting", input: Record<string, unknown>) {
  return validateObject(kind === "meeting" ? meetingContentSchema : noteContentSchema, input, "update");
}

/** Today's date in the local time zone as YYYY-MM-DD. */
export function todayIsoDate(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// -----------------------------------------------------------------------------
// Relationships
// -----------------------------------------------------------------------------

/** Whether two entity kinds may be related (in either direction). */
export function isAllowedPair(a: EntityKind, b: EntityKind): boolean {
  return !(a === b && a !== "person");
}

const relationshipDetailsSchema = {
  type_id: optionalUuid,
  custom_label: optionalText(LIMITS.relationshipLabel),
  is_directed: (v: unknown) => boolean(v ?? true),
  description: optionalText(LIMITS.longText),
  confidence: (v: unknown) => oneOf(CONFIDENCE_LEVELS)(v ?? "hypothesis"),
  source_note_id: optionalUuid,
};

const relationshipEndpointsSchema = {
  source_id: uuid,
  source_kind: oneOf(ENTITY_KINDS),
  target_id: uuid,
  target_kind: oneOf(ENTITY_KINDS),
};

export type RelationshipCreateInput = Output<typeof relationshipEndpointsSchema> &
  Output<typeof relationshipDetailsSchema>;
export type RelationshipDetailsInput = Output<typeof relationshipDetailsSchema>;

export function validateRelationshipCreate(
  input: Record<string, unknown>,
): ValidationResult<RelationshipCreateInput> {
  const result = validateObject(
    { ...relationshipEndpointsSchema, ...relationshipDetailsSchema },
    input,
    "create",
  );
  if (!result.ok) return result;
  const v = result.value;
  const errors: Record<string, string> = {};
  if (v.source_id === v.target_id) errors.target_id = "An entry cannot be related to itself";
  if (!isAllowedPair(v.source_kind, v.target_kind)) {
    errors.target_kind = `${v.source_kind}–${v.target_kind} relationships are not supported`;
  }
  if (v.type_id === null && v.custom_label === null) {
    errors.custom_label = "Choose a relationship type or enter a label";
  }
  // Meeting notes exist only for people, and must belong to the source entry
  // (checked by the database, which knows each note's owner entry).
  if (v.source_note_id !== null && v.source_kind !== "person") {
    errors.source_note_id = "Only relationships that start from a person can reference a meeting";
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : result;
}

/**
 * Validates edits to an existing relationship's details. `current` supplies
 * the stored values so the type-or-label rule can be checked.
 */
export function validateRelationshipUpdate(
  current: { type_id: string | null; custom_label: string | null },
  input: Record<string, unknown>,
): ValidationResult<Partial<RelationshipDetailsInput>> {
  const result = validateObject(relationshipDetailsSchema, input, "update");
  if (!result.ok) return result;
  const typeId = "type_id" in result.value ? result.value.type_id : current.type_id;
  const label = "custom_label" in result.value ? result.value.custom_label : current.custom_label;
  if (typeId === null && label === null) {
    return { ok: false, errors: { custom_label: "Choose a relationship type or enter a label" } };
  }
  return result;
}

export const relationshipTypeSchema = {
  name: requiredText(LIMITS.relationshipLabel),
  is_directed: (v: unknown) => boolean(v ?? true),
  source_kind: optionalOneOf(ENTITY_KINDS),
  target_kind: optionalOneOf(ENTITY_KINDS),
};

export function validateRelationshipTypeCreate(input: Record<string, unknown>) {
  const result = validateObject(relationshipTypeSchema, input, "create");
  if (!result.ok) return result;
  const { source_kind, target_kind } = result.value;
  if ((source_kind === null) !== (target_kind === null)) {
    return { ok: false as const, errors: { target_kind: "Set both entry kinds or neither" } };
  }
  if (source_kind && target_kind && !isAllowedPair(source_kind, target_kind)) {
    return { ok: false as const, errors: { target_kind: "This pair of entry kinds is not supported" } };
  }
  return result;
}

// -----------------------------------------------------------------------------
// Tags and node positions
// -----------------------------------------------------------------------------

export const validateTagName = (name: unknown) => requiredText(LIMITS.tagName)(name);

export const isTaggableKind = (kind: EntityKind): kind is (typeof TAGGABLE_KINDS)[number] =>
  (TAGGABLE_KINDS as readonly string[]).includes(kind);

export const nodePositionSchema = {
  entity_id: uuid,
  entity_kind: oneOf(ENTITY_KINDS),
  x: coordinate(LIMITS.coordinate),
  y: coordinate(LIMITS.coordinate),
};

export type NodePositionInput = Output<typeof nodePositionSchema>;

export const validateNodePosition = (input: Record<string, unknown>) =>
  validateObject(nodePositionSchema, input, "create");
