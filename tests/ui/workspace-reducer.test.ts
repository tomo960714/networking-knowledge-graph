import { describe, expect, it } from "vitest";
import { workspaceReducer } from "@/components/workspace/workspace-provider";
import { company, note, person, relationship, tag, task, workspace } from "./helpers";

describe("workspace store", () => {
  const ada = person({ name: "Ada" });
  const acme = company({ name: "Acme" });
  const root = task({ name: "Root" });
  const child = task({ name: "Child", parent_id: root.id });
  const meeting = note({ entity_id: ada.id, kind: "meeting" });
  const t = tag({ name: "AI" });
  const base = workspace({
    people: [ada], companies: [acme], tasks: [root, child], notes: [meeting], tags: [t],
    entityTags: [{ owner_id: "u", entity_id: ada.id, entity_kind: "person", tag_id: t.id, created_at: "" }],
    relationships: [
      relationship({ source_id: ada.id, target_id: acme.id, target_kind: "company", source_note_id: meeting.id }),
      relationship({ source_id: ada.id, source_kind: "person", target_id: root.id, target_kind: "task" }),
    ],
  });

  it("removing an entry also removes its relationships, notes and tag links", () => {
    const next = workspaceReducer(base, { type: "removeEntries", ids: [ada.id] });
    expect(next.people).toEqual([]);
    expect(next.relationships).toEqual([]);
    expect(next.notes).toEqual([]);
    expect(next.entityTags).toEqual([]);
    expect(next.companies).toEqual([acme]); // unrelated entries stay
  });

  it("reparents children when a task is deleted with 'keep subtasks'", () => {
    const next = workspaceReducer(base, { type: "reparentChildren", fromParentId: root.id, toParentId: null });
    expect(next.tasks.find((x) => x.id === child.id)?.parent_id).toBeNull();
  });

  it("deleting a meeting note keeps relationships but clears the reference", () => {
    const next = workspaceReducer(base, { type: "removeNote", id: meeting.id });
    expect(next.relationships).toHaveLength(2);
    expect(next.relationships[0].source_note_id).toBeNull();
  });

  it("deleting a tag removes it from all entries", () => {
    const next = workspaceReducer(base, { type: "removeTag", id: t.id });
    expect(next.tags).toEqual([]);
    expect(next.entityTags).toEqual([]);
    expect(next.people).toEqual([ada]);
  });

  it("upserts entries without duplicating them", () => {
    const renamed = { ...acme, name: "Acme Corp" };
    const next = workspaceReducer(base, { type: "upsertEntry", kind: "company", row: renamed });
    expect(next.companies).toEqual([renamed]);
  });
});
