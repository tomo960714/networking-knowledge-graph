/**
 * Pure helpers for presenting and creating relationships.
 */

import type { EntityKind } from "@/lib/db/constants";
import type { RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import { isAllowedPair } from "@/lib/validation/entities";

export type Arrow = "out" | "in" | "none";

export type RelationshipView = {
  relationship: RelationshipRow;
  counterpartId: string;
  counterpartKind: EntityKind;
  arrow: Arrow;
  label: string;
};

/** Describes a relationship from the perspective of one of its entries. */
export function describeRelationship(
  relationship: RelationshipRow,
  perspectiveId: string,
  typesById: ReadonlyMap<string, RelationshipTypeRow>,
): RelationshipView {
  const isSource = relationship.source_id === perspectiveId;
  const typeName = relationship.type_id ? typesById.get(relationship.type_id)?.name : undefined;
  const label =
    typeName && relationship.custom_label
      ? `${typeName} · ${relationship.custom_label}`
      : (typeName ?? relationship.custom_label ?? "Related");
  return {
    relationship,
    counterpartId: isSource ? relationship.target_id : relationship.source_id,
    counterpartKind: isSource ? relationship.target_kind : relationship.source_kind,
    arrow: !relationship.is_directed ? "none" : isSource ? "out" : "in",
    label,
  };
}

/** Groups an entry's relationships by counterpart (multiple per pair allowed). */
export function groupByCounterpart(views: readonly RelationshipView[]): Map<string, RelationshipView[]> {
  const groups = new Map<string, RelationshipView[]>();
  for (const view of views) {
    const list = groups.get(view.counterpartId) ?? [];
    list.push(view);
    groups.set(view.counterpartId, list);
  }
  return groups;
}

/** Which entry kinds may be connected to an entry of `kind`. */
export function connectableKinds(kind: EntityKind): EntityKind[] {
  return (["task", "company", "person"] as const).filter((other) => isAllowedPair(kind, other));
}

export type TypeOption = {
  type: RelationshipTypeRow;
  /** Allowed orientations relative to the current entry. */
  directions: ("outgoing" | "incoming")[];
};

/**
 * Relationship types usable between the current entry (kind `self`) and an
 * entry of kind `other`, with the orientations each type allows.
 * Undirected types are always stored with the current entry as source.
 */
export function typeOptions(
  types: readonly RelationshipTypeRow[],
  self: EntityKind,
  other: EntityKind,
): TypeOption[] {
  if (!isAllowedPair(self, other)) return [];
  const options: TypeOption[] = [];
  for (const type of types) {
    if (type.source_kind === null || type.target_kind === null) {
      options.push({ type, directions: type.is_directed ? ["outgoing", "incoming"] : ["outgoing"] });
      continue;
    }
    const directions: TypeOption["directions"] = [];
    const forward = type.source_kind === self && type.target_kind === other;
    const reverse = type.source_kind === other && type.target_kind === self;
    if (!type.is_directed) {
      if (forward || reverse) directions.push("outgoing");
    } else {
      if (forward) directions.push("outgoing");
      if (reverse) directions.push("incoming");
    }
    if (directions.length > 0) options.push({ type, directions });
  }
  return options.sort((a, b) => a.type.name.localeCompare(b.type.name));
}

/** Source/target for a new relationship from the current entry's perspective. */
export function orient(
  self: { id: string; kind: EntityKind },
  other: { id: string; kind: EntityKind },
  direction: "outgoing" | "incoming",
) {
  const [source, target] = direction === "outgoing" ? [self, other] : [other, self];
  return {
    source_id: source.id,
    source_kind: source.kind,
    target_id: target.id,
    target_kind: target.kind,
  };
}
