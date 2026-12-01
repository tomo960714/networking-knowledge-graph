/**
 * Display filters for the network graph. Filters only decide what is shown;
 * they never change data and never create connections.
 *
 * - Values within one criterion are alternatives (OR); criteria combine (AND).
 * - An attribute criterion applies only to entries that have the attribute:
 *   interest → companies; contact status and classification → people;
 *   tags → companies and people. Use the type filter to hide other kinds.
 * - Relationship criteria (type, confidence) apply to relationships only,
 *   never to parent–subtask links.
 */

import type { ConfidenceLevel, ContactStatus, EntityKind, InterestLevel } from "@/lib/db/constants";
import type { RelationshipRow } from "@/lib/db/database.types";
import type { GraphEntry } from "./model";

export type FilterMode = "strict" | "contextual";
export type Classification = "career_inspiration" | "networking_contact";

/** Stands for relationships that have only a custom label (no type). */
export const LABEL_ONLY = "label-only";

export type GraphFilters = {
  mode: FilterMode;
  kinds: readonly EntityKind[];
  tagIds: readonly string[];
  interest: readonly InterestLevel[];
  contactStatus: readonly ContactStatus[];
  classifications: readonly Classification[];
  /** Relationship type ids and/or LABEL_ONLY. */
  typeIds: readonly string[];
  confidence: readonly ConfidenceLevel[];
};

export const NO_FILTERS: GraphFilters = {
  mode: "strict",
  kinds: [],
  tagIds: [],
  interest: [],
  contactStatus: [],
  classifications: [],
  typeIds: [],
  confidence: [],
};

export const hasEntryFilters = (f: GraphFilters) =>
  f.kinds.length + f.tagIds.length + f.interest.length + f.contactStatus.length + f.classifications.length > 0;

export const hasRelationshipFilters = (f: GraphFilters) => f.typeIds.length + f.confidence.length > 0;

/** Number of criteria in use (for the filter button badge). */
export function activeFilterCount(f: GraphFilters): number {
  return [f.kinds, f.tagIds, f.interest, f.contactStatus, f.classifications, f.typeIds, f.confidence].filter(
    (values) => values.length > 0,
  ).length;
}

export function entryMatches(entry: GraphEntry, f: GraphFilters): boolean {
  if (f.kinds.length > 0 && !f.kinds.includes(entry.kind)) return false;
  if (f.tagIds.length > 0 && entry.kind !== "task" && !entry.tagIds.some((id) => f.tagIds.includes(id))) return false;
  if (f.interest.length > 0 && entry.kind === "company" && !(entry.interest && f.interest.includes(entry.interest))) {
    return false;
  }
  if (entry.kind === "person") {
    if (f.contactStatus.length > 0 && !(entry.contactStatus && f.contactStatus.includes(entry.contactStatus))) return false;
    if (f.classifications.length > 0) {
      const has =
        (f.classifications.includes("career_inspiration") && entry.isCareerInspiration) ||
        (f.classifications.includes("networking_contact") && entry.isNetworkingContact);
      if (!has) return false;
    }
  }
  return true;
}

export function relationshipMatches(r: RelationshipRow, f: GraphFilters): boolean {
  if (f.typeIds.length > 0 && !f.typeIds.includes(r.type_id ?? LABEL_ONLY)) return false;
  if (f.confidence.length > 0 && !f.confidence.includes(r.confidence)) return false;
  return true;
}
