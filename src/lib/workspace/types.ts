import type { EntityKind } from "@/lib/db/constants";
import type {
  CompanyRow, EntityTagRow, FollowUpRow, NoteRow, PersonRow, RelationshipRow, RelationshipTypeRow, TagRow, TaskRow,
} from "@/lib/db/database.types";

export type WorkspaceData = {
  tasks: TaskRow[];
  companies: CompanyRow[];
  people: PersonRow[];
  relationships: RelationshipRow[];
  relationshipTypes: RelationshipTypeRow[];
  tags: TagRow[];
  entityTags: EntityTagRow[];
  /** Notes for the current section's entry kind only (all kinds on the network page). */
  notes: NoteRow[];
  /** Every follow-up of the user, open and completed, linked to any entry. */
  followUps: FollowUpRow[];
  loadedAt: number;
};

export type EntryRow = TaskRow | CompanyRow | PersonRow;

export type EntryRef = { id: string; kind: EntityKind; name: string };

export const SECTION_PATH: Record<EntityKind, string> = {
  task: "/tasks",
  company: "/companies",
  person: "/people",
};

export const KIND_LABEL: Record<EntityKind, { one: string; many: string }> = {
  task: { one: "Task", many: "Tasks" },
  company: { one: "Company", many: "Companies" },
  person: { one: "Person", many: "People" },
};
