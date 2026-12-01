import "server-only";
import type { DbClient } from "@/lib/db/client";
import type { EntityKind } from "@/lib/db/constants";
import { listCompanies, listPeople, listTasks } from "@/lib/db/entries";
import { listAllMeetingNotes, listAllNotes, listNotesByEntityKind } from "@/lib/db/notes";
import { listRelationshipTypes, listRelationships } from "@/lib/db/relationships";
import { listEntityTags, listTags } from "@/lib/db/tags";
import type { WorkspaceData } from "./types";

/**
 * Loads everything a section page needs in parallel. At personal scale this is
 * simpler and faster than paging; search then filters in the browser.
 * Notes are loaded for the section's entry kind ("all" on the network page),
 * plus every meeting note, so relationships can show their originating meeting
 * on any page.
 */
export async function loadWorkspace(db: DbClient, noteKind: EntityKind | "all"): Promise<WorkspaceData> {
  const [tasks, companies, people, relationships, relationshipTypes, tags, entityTags, sectionNotes, meetings] = await Promise.all([
    listTasks(db),
    listCompanies(db),
    listPeople(db),
    listRelationships(db),
    listRelationshipTypes(db),
    listTags(db),
    listEntityTags(db),
    noteKind === "all" ? listAllNotes(db) : listNotesByEntityKind(db, noteKind),
    noteKind === "all" || noteKind === "person" ? Promise.resolve([]) : listAllMeetingNotes(db),
  ]);
  const notes = [...sectionNotes, ...meetings].sort(
    (a, b) => b.note_date.localeCompare(a.note_date) || b.created_at.localeCompare(a.created_at),
  );
  return { tasks, companies, people, relationships, relationshipTypes, tags, entityTags, notes, loadedAt: Date.now() };
}
