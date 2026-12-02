/**
 * Enum values and field limits mirrored from the database schema
 * (supabase/migrations). Tests in tests/db/schema-sync.test.ts compare these
 * against the real schema, so a mismatch fails `npm test`.
 */

export const ENTITY_KINDS = ["task", "company", "person"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export const CONTACT_STATUSES = [
  "identified",
  "recommended",
  "contacted",
  "connected",
  "met",
] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const INTEREST_LEVELS = ["low", "medium", "high"] as const;
export type InterestLevel = (typeof INTEREST_LEVELS)[number];

export const CONFIDENCE_LEVELS = ["hypothesis", "indicated", "confirmed"] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

export const NOTE_KINDS = ["note", "meeting"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const LIMITS = {
  name: 200,
  shortText: 200, // industry, location, job title
  longText: 10_000, // descriptions, potential value
  noteText: 20_000, // note body and meeting sections
  url: 2048,
  relationshipLabel: 100, // relationship type names and custom labels
  tagName: 50,
  coordinate: 1e9, // node positions must be strictly within ±1e9
  followUpTitle: 200, // after trimming
  followUpBatch: 50, // items per create_follow_ups() call
} as const;

/** Allowed due dates of follow-ups (follow_ups_due_date_check), inclusive. */
export const FOLLOW_UP_DUE_DATE_RANGE = { min: "2000-01-01", max: "2099-12-31" } as const;

/** Entity kinds that can carry tags. */
export const TAGGABLE_KINDS = ["company", "person"] as const satisfies readonly EntityKind[];

/** Built-in relationship type keys seeded by the migration. */
export const BUILTIN_RELATIONSHIP_TYPE_KEYS = [
  "potential_application",
  "has_expertise_in",
  "works_at",
  "recommended",
  "introduced_me_to",
  "knows",
  "worked_with",
] as const;
export type BuiltinRelationshipTypeKey =
  (typeof BUILTIN_RELATIONSHIP_TYPE_KEYS)[number];
