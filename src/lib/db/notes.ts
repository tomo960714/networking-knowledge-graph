import { validateNoteCreate, validateNoteUpdate } from "@/lib/validation/entities";
import { deleted, fetchAll, type DbClient, unwrap, validated } from "./client";
import type { NoteRow } from "./database.types";

/** Notes for one entry, newest first. */
export async function listNotes(db: DbClient, entityId: string): Promise<NoteRow[]> {
  return fetchAll((from, to) =>
    db
      .from("notes")
      .select("*", { count: "exact" })
      .eq("entity_id", entityId)
      .order("note_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to),
  );
}

/** Meeting notes for one person (candidates for a relationship's origin). */
export async function listMeetingNotes(db: DbClient, personId: string): Promise<NoteRow[]> {
  return fetchAll((from, to) =>
    db
      .from("notes")
      .select("*", { count: "exact" })
      .eq("entity_id", personId)
      .eq("kind", "meeting")
      .order("note_date", { ascending: false })
      .order("id")
      .range(from, to),
  );
}

/** Every meeting note (all people), newest first. Lets any page show a relationship's originating meeting. */
export async function listAllMeetingNotes(db: DbClient): Promise<NoteRow[]> {
  return fetchAll((from, to) =>
    db
      .from("notes")
      .select("*", { count: "exact" })
      .eq("kind", "meeting")
      .order("note_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to),
  );
}

export async function createNote(db: DbClient, input: Record<string, unknown>): Promise<NoteRow> {
  const values = validated(validateNoteCreate(input));
  return unwrap(await db.from("notes").insert(values).select().single());
}

/** Edits a note's contents. Its kind and owning entry are fixed. */
export async function updateNote(
  db: DbClient,
  note: Pick<NoteRow, "id" | "kind">,
  input: Record<string, unknown>,
): Promise<NoteRow> {
  const values = validated(validateNoteUpdate(note.kind, input));
  return unwrap(await db.from("notes").update(values).eq("id", note.id).select().single());
}

/** Relationships that referenced this note keep existing; only the reference is cleared. */
export async function deleteNote(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("notes").delete().eq("id", id).select("id"));
}

/** All notes on entries of one kind (one section's notes), newest first. */
export async function listNotesByEntityKind(
  db: DbClient,
  kind: NoteRow["entity_kind"],
): Promise<NoteRow[]> {
  return fetchAll((from, to) =>
    db
      .from("notes")
      .select("*", { count: "exact" })
      .eq("entity_kind", kind)
      .order("note_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to),
  );
}

/** Every note (all entry kinds), newest first. Used by the network page. */
export async function listAllNotes(db: DbClient): Promise<NoteRow[]> {
  return fetchAll((from, to) =>
    db
      .from("notes")
      .select("*", { count: "exact" })
      .order("note_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to),
  );
}
