"use server";

/** Server Actions for notes, relationships and tags. All verify the user first. */

import { runAction } from "@/lib/actions/run";
import type { ActionResult } from "@/lib/actions/result";
import type { EntityKind, NoteKind } from "@/lib/db/constants";
import type { NoteRow, RelationshipRow, TagRow } from "@/lib/db/database.types";
import * as notes from "@/lib/db/notes";
import * as relationships from "@/lib/db/relationships";
import * as tags from "@/lib/db/tags";

// --- Notes -------------------------------------------------------------------

export async function createNote(input: Record<string, unknown>): Promise<ActionResult<NoteRow>> {
  return runAction((db) => notes.createNote(db, input));
}

export async function updateNote(
  note: { id: string; kind: NoteKind },
  patch: Record<string, unknown>,
): Promise<ActionResult<NoteRow>> {
  return runAction((db) => notes.updateNote(db, note, patch));
}

export async function deleteNote(id: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await notes.deleteNote(db, id);
    return null;
  });
}

// --- Relationships -----------------------------------------------------------

export async function createRelationship(input: Record<string, unknown>): Promise<ActionResult<RelationshipRow>> {
  return runAction((db) => relationships.createRelationship(db, input));
}

export async function updateRelationship(
  current: { id: string; type_id: string | null; custom_label: string | null },
  patch: Record<string, unknown>,
): Promise<ActionResult<RelationshipRow>> {
  return runAction((db) => relationships.updateRelationship(db, current, patch));
}

export async function deleteRelationship(id: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await relationships.deleteRelationship(db, id);
    return null;
  });
}

// --- Tags ----------------------------------------------------------------------

export async function createTag(name: string): Promise<ActionResult<TagRow>> {
  return runAction((db) => tags.createTag(db, name));
}

export async function renameTag(id: string, name: string): Promise<ActionResult<TagRow>> {
  return runAction((db) => tags.renameTag(db, id, name));
}

export async function deleteTag(id: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await tags.deleteTag(db, id);
    return null;
  });
}

export async function addTagToEntity(entity: { id: string; kind: EntityKind }, tagId: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await tags.addTagToEntity(db, entity, tagId);
    return null;
  });
}

export async function removeTagFromEntity(entityId: string, tagId: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await tags.removeTagFromEntity(db, entityId, tagId);
    return null;
  });
}
