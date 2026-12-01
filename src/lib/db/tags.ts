import { isTaggableKind, validateTagName } from "@/lib/validation/entities";
import { check, deleted, fetchAll, type DbClient, unwrap } from "./client";
import type { EntityKind } from "./constants";
import type { EntityTagRow, TagRow } from "./database.types";
import { validationError } from "./errors";

export async function listTags(db: DbClient): Promise<TagRow[]> {
  return fetchAll((from, to) => db.from("tags").select("*", { count: "exact" }).order("name").order("id").range(from, to));
}

/** Throws DataError kind "conflict" if a tag with the same name (ignoring case) exists. */
export async function createTag(db: DbClient, name: string): Promise<TagRow> {
  const value = validateTagName(name);
  if (!value.ok) throw validationError({ name: value.error });
  return unwrap(await db.from("tags").insert({ name: value.value }).select().single());
}

export async function renameTag(db: DbClient, id: string, name: string): Promise<TagRow> {
  const value = validateTagName(name);
  if (!value.ok) throw validationError({ name: value.error });
  return unwrap(await db.from("tags").update({ name: value.value }).eq("id", id).select().single());
}

/** Removes the tag from all entries; the entries are kept. */
export async function deleteTag(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("tags").delete().eq("id", id).select("id"));
}

/** All tag assignments (used to build filters and entry views). */
export async function listEntityTags(db: DbClient): Promise<EntityTagRow[]> {
  return fetchAll((from, to) =>
    db.from("entity_tags").select("*", { count: "exact" }).order("entity_id").order("tag_id").range(from, to),
  );
}

export async function addTagToEntity(
  db: DbClient,
  entity: { id: string; kind: EntityKind },
  tagId: string,
): Promise<void> {
  if (!isTaggableKind(entity.kind)) {
    throw validationError({ entity_kind: "Only companies and people can be tagged" });
  }
  check(
    await db
      .from("entity_tags")
      .upsert(
        { entity_id: entity.id, entity_kind: entity.kind, tag_id: tagId },
        { onConflict: "entity_id,tag_id", ignoreDuplicates: true },
      ),
  );
}

export async function removeTagFromEntity(db: DbClient, entityId: string, tagId: string): Promise<void> {
  check(await db.from("entity_tags").delete().eq("entity_id", entityId).eq("tag_id", tagId));
}
