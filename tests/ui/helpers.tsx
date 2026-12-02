import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import type {
  CompanyRow, FollowUpRow, NoteRow, PersonRow, RelationshipRow, RelationshipTypeRow, TagRow, TaskRow,
} from "@/lib/db/database.types";
import { AutosaveRegistry } from "@/lib/autosave/registry";
import type { WorkspaceData } from "@/lib/workspace/types";

const T = "2026-01-01T00:00:00Z";
let n = 0;
export const uid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

export const task = (p: Partial<TaskRow> = {}): TaskRow => ({
  id: uid(), kind: "task", owner_id: "u", name: "Task", description: null, potential_value: null,
  parent_id: null, created_at: T, updated_at: T, ...p,
});
export const company = (p: Partial<CompanyRow> = {}): CompanyRow => ({
  id: uid(), kind: "company", owner_id: "u", name: "Company", description: null, industry: null,
  location: null, website: null, interest_level: null, created_at: T, updated_at: T, ...p,
});
export const person = (p: Partial<PersonRow> = {}): PersonRow => ({
  id: uid(), kind: "person", owner_id: "u", name: "Person", job_title: null, linkedin_url: null,
  contact_status: "identified", is_career_inspiration: false, is_networking_contact: false,
  created_at: T, updated_at: T, ...p,
});
export const tag = (p: Partial<TagRow> = {}): TagRow => ({ id: uid(), owner_id: "u", name: "Tag", created_at: T, updated_at: T, ...p });
export const note = (p: Partial<NoteRow> = {}): NoteRow => ({
  id: uid(), owner_id: "u", entity_id: "", entity_kind: "person", kind: "note", note_date: "2026-01-01",
  body: null, topics: null, recommendations: null, takeaways: null, next_steps: null,
  created_at: T, updated_at: T, ...p,
});
export const relationship = (p: Partial<RelationshipRow> = {}): RelationshipRow => ({
  id: uid(), owner_id: "u", source_id: "", source_kind: "person", target_id: "", target_kind: "person",
  type_id: null, custom_label: "Related", is_directed: true, description: null, confidence: "hypothesis",
  source_note_id: null, source_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});
export const followUp = (p: Partial<FollowUpRow> = {}): FollowUpRow => ({
  id: uid(), owner_id: "u", entity_id: "", entity_kind: "person", title: "Follow up", description: null,
  due_date: null, is_completed: false, completed_at: null, meeting_note_id: null, meeting_person_id: null,
  meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});

export const BUILTIN_TYPES: RelationshipTypeRow[] = [
  ["works_at", "Works at", "person", "company", true],
  ["has_expertise_in", "Has expertise in", "person", "task", true],
  ["potential_application", "Potential application", "task", "company", true],
  ["recommended", "Recommended", "person", "person", true],
  ["introduced_me_to", "Introduced me to", "person", "person", true],
  ["knows", "Knows", "person", "person", false],
  ["worked_with", "Worked with", "person", "person", false],
].map(([key, name, s, t, d]) => ({
  id: `type-${key}`, key: key as string, name: name as string, owner_id: null, is_directed: d as boolean,
  source_kind: s as RelationshipTypeRow["source_kind"], target_kind: t as RelationshipTypeRow["target_kind"],
  created_at: T, updated_at: T,
}));

export function workspace(p: Partial<WorkspaceData> = {}): WorkspaceData {
  return {
    tasks: [], companies: [], people: [], relationships: [], relationshipTypes: BUILTIN_TYPES,
    tags: [], entityTags: [], notes: [], followUps: [], loadedAt: 1, ...p,
  };
}

/** Renders inside the same providers the app shell and pages use. */
export function renderWithProviders(ui: ReactElement, data: WorkspaceData, registry = new AutosaveRegistry()) {
  return {
    registry,
    ...render(
      <AutosaveProvider registry={registry}>
        <WorkspaceProvider initial={data}>{ui}</WorkspaceProvider>
      </AutosaveProvider>,
    ),
  };
}
