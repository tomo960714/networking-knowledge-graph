import {
  validateRelationshipCreate,
  validateRelationshipTypeCreate,
  validateRelationshipUpdate,
  relationshipTypeSchema,
} from "@/lib/validation/entities";
import { uuid, validateObject } from "@/lib/validation/fields";
import { deleted, fetchAll, type DbClient, unwrap, validated } from "./client";
import { validationError } from "./errors";
import type { RelationshipRow, RelationshipTypeRow } from "./database.types";

// -----------------------------------------------------------------------------
// Relationships
// -----------------------------------------------------------------------------

export async function listRelationships(db: DbClient): Promise<RelationshipRow[]> {
  return fetchAll((from, to) =>
    db.from("relationships").select("*", { count: "exact" }).order("created_at").order("id").range(from, to),
  );
}

/** Relationships where the entry is either source or target. */
export async function listRelationshipsForEntity(
  db: DbClient,
  entityId: string,
): Promise<RelationshipRow[]> {
  // The id is embedded in a PostgREST filter string, so it must be a strict UUID.
  const id = uuid(entityId);
  if (!id.ok) throw validationError({ entity_id: id.error });
  return fetchAll((from, to) =>
    db
      .from("relationships")
      .select("*", { count: "exact" })
      .or(`source_id.eq.${id.value},target_id.eq.${id.value}`)
      .order("created_at")
      .order("id")
      .range(from, to),
  );
}

export async function createRelationship(
  db: DbClient,
  input: Record<string, unknown>,
): Promise<RelationshipRow> {
  const values = validated(validateRelationshipCreate(input));
  return unwrap(await db.from("relationships").insert(values).select().single());
}

/** Edits a relationship's details. To change its endpoints, delete and recreate it. */
export async function updateRelationship(
  db: DbClient,
  current: Pick<RelationshipRow, "id" | "type_id" | "custom_label">,
  input: Record<string, unknown>,
): Promise<RelationshipRow> {
  const values = validated(validateRelationshipUpdate(current, input));
  return unwrap(
    await db.from("relationships").update(values).eq("id", current.id).select().single(),
  );
}

export async function deleteRelationship(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("relationships").delete().eq("id", id).select("id"));
}

// -----------------------------------------------------------------------------
// Relationship types (built-in are read-only)
// -----------------------------------------------------------------------------

export async function listRelationshipTypes(db: DbClient): Promise<RelationshipTypeRow[]> {
  return fetchAll((from, to) =>
    db.from("relationship_types").select("*", { count: "exact" }).order("name").order("id").range(from, to),
  );
}

export async function createRelationshipType(
  db: DbClient,
  input: Record<string, unknown>,
): Promise<RelationshipTypeRow> {
  const values = validated(validateRelationshipTypeCreate(input));
  return unwrap(await db.from("relationship_types").insert(values).select().single());
}

export async function renameRelationshipType(
  db: DbClient,
  id: string,
  name: string,
): Promise<RelationshipTypeRow> {
  const values = validated(validateObject({ name: relationshipTypeSchema.name }, { name }, "create"));
  return unwrap(await db.from("relationship_types").update(values).eq("id", id).select().single());
}

/** Fails with DataError kind "in_use" while relationships use the type. */
export async function deleteRelationshipType(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("relationship_types").delete().eq("id", id).select("id"));
}
