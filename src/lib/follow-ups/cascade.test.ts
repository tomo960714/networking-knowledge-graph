import { describe, expect, it } from "vitest";
import { workspaceReducer } from "@/components/workspace/workspace-provider";
import type { FollowUpRow, NoteRow } from "@/lib/db/database.types";
import type { WorkspaceData } from "@/lib/workspace/types";
import { applyFollowUpCascade, entryRemovalCascade, noteRemovalCascade } from "./cascade";

const T = "2026-01-01T00:00:00Z";
const fu = (id: string, p: Partial<FollowUpRow>): FollowUpRow => ({
  id, owner_id: "u", entity_id: "", entity_kind: "person", title: id, description: null, due_date: null,
  is_completed: false, completed_at: null, meeting_note_id: null, meeting_person_id: null,
  meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});
const note = (id: string, entity_id: string, kind: "note" | "meeting" = "meeting") =>
  ({ id, entity_id, kind }) as Pick<NoteRow, "id" | "entity_id" | "kind">;

// Fictional workspace: person Ada (P1) with meeting M1, person Bo (P2) with meeting M2,
// company Copperleaf (C1), tasks T1 > T2 > T3.
const notes = [note("M1", "P1"), note("M2", "P2"), note("N1", "C1", "note")];
const followUps = [
  fu("ada-own", { entity_id: "P1" }),
  fu("ada-own-from-M1", { entity_id: "P1", meeting_note_id: "M1", meeting_person_id: "P1" }),
  fu("company-from-M1", { entity_id: "C1", entity_kind: "company", meeting_note_id: "M1", meeting_person_id: "P1" }),
  fu("task-from-M2", { entity_id: "T1", entity_kind: "task", meeting_note_id: "M2", meeting_person_id: "P2" }),
  fu("t2-own", { entity_id: "T2", entity_kind: "task" }),
  fu("t3-own", { entity_id: "T3", entity_kind: "task" }),
  fu("company-own", { entity_id: "C1", entity_kind: "company" }),
];
const ids = (s: ReadonlySet<string>) => [...s].sort();

describe("entryRemovalCascade", () => {
  it("person: deletes their follow-ups and clears their meetings on surviving entries, never both", () => {
    const c = entryRemovalCascade(followUps, notes, ["P1"]);
    expect(ids(c.deleted)).toEqual(["ada-own", "ada-own-from-M1"]);
    expect(ids(c.clearedMeeting)).toEqual(["company-from-M1"]);
  });

  it("company: deletes only its follow-ups (companies have no meetings)", () => {
    const c = entryRemovalCascade(followUps, notes, ["C1"]);
    expect(ids(c.deleted)).toEqual(["company-from-M1", "company-own"]);
    expect(c.clearedMeeting.size).toBe(0);
  });

  it("task with subtasks kept: only the task's own follow-ups", () => {
    const c = entryRemovalCascade(followUps, notes, ["T1"]);
    expect(ids(c.deleted)).toEqual(["task-from-M2"]);
    expect(c.clearedMeeting.size).toBe(0);
  });

  it("task subtree: the follow-ups of every task in it (counted per follow-up, not per task)", () => {
    const c = entryRemovalCascade(followUps, notes, ["T1", "T2", "T3"]);
    expect(ids(c.deleted)).toEqual(["t2-own", "t3-own", "task-from-M2"]);
  });

  it("an entry without follow-ups affects nothing", () => {
    const c = entryRemovalCascade(followUps, notes, ["P9"]);
    expect(c.deleted.size + c.clearedMeeting.size).toBe(0);
  });
});

describe("noteRemovalCascade", () => {
  it("a deleted meeting keeps its follow-ups and clears only their meeting reference", () => {
    const c = noteRemovalCascade(followUps, "M1");
    expect(c.deleted.size).toBe(0);
    expect(ids(c.clearedMeeting)).toEqual(["ada-own-from-M1", "company-from-M1"]);
    const after = applyFollowUpCascade(followUps, c);
    expect(after).toHaveLength(followUps.length);
    const kept = after.find((f) => f.id === "company-from-M1")!;
    expect(kept).toEqual({ ...followUps[2], meeting_note_id: null, meeting_person_id: null });
    expect(kept.updated_at).toBe(T); // no fabricated timestamp
  });
});

describe("the reducer applies the same rules", () => {
  const data = (): WorkspaceData => ({
    tasks: [], companies: [], people: [], relationships: [], relationshipTypes: [], tags: [], entityTags: [],
    notes: notes as NoteRow[], followUps, loadedAt: 1,
  });

  it.each([[["P1"]], [["C1"]], [["T1"]], [["T1", "T2", "T3"]]])("removeEntries %j", (removed) => {
    const state = workspaceReducer(data(), { type: "removeEntries", ids: removed });
    expect(state.followUps).toEqual(applyFollowUpCascade(followUps, entryRemovalCascade(followUps, notes, removed)));
  });

  it("removeNote", () => {
    const state = workspaceReducer(data(), { type: "removeNote", id: "M1" });
    expect(state.followUps).toEqual(applyFollowUpCascade(followUps, noteRemovalCascade(followUps, "M1")));
    // Unchanged rows keep their identity (nothing else is touched).
    expect(state.followUps.find((f) => f.id === "ada-own")).toBe(followUps[0]);
  });
});
