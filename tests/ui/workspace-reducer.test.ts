import { describe, expect, it } from "vitest";
import { workspaceReducer } from "@/components/workspace/workspace-provider";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, followUp, note, person, relationship, tag, task, workspace } from "./helpers";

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

describe("workspace store: follow-ups", () => {
  // Fictional networking data: Mira (person) met about Lumen Robotics (company).
  const mira = person({ name: "Mira Okafor" });
  const theo = person({ name: "Theo Lindqvist" });
  const lumen = company({ name: "Lumen Robotics" });
  const parent = task({ name: "Warehouse automation" });
  const sub = task({ name: "Pick-and-place study", parent_id: parent.id });
  const subSub = task({ name: "Gripper benchmarks", parent_id: sub.id });
  const miraMeeting = note({ entity_id: mira.id, kind: "meeting", note_date: "2026-11-20" });
  const theoMeeting = note({ entity_id: theo.id, kind: "meeting", note_date: "2026-11-25" });

  const onLumenFromMira = followUp({
    entity_id: lumen.id, entity_kind: "company", title: "Read Lumen's pilot report",
    description: "Mira mentioned it", due_date: "2026-12-10",
    is_completed: true, completed_at: "2026-12-01T09:00:00Z",
    meeting_note_id: miraMeeting.id, meeting_person_id: mira.id,
  });
  const onMira = followUp({ entity_id: mira.id, title: "Thank Mira", meeting_note_id: miraMeeting.id, meeting_person_id: mira.id });
  const onTheoFromMira = followUp({ entity_id: theo.id, title: "Ask Theo about grippers", meeting_note_id: miraMeeting.id, meeting_person_id: mira.id });
  const onLumenFromTheo = followUp({ entity_id: lumen.id, entity_kind: "company", title: "Intro via Theo", meeting_note_id: theoMeeting.id, meeting_person_id: theo.id });
  const onParent = followUp({ entity_id: parent.id, entity_kind: "task", title: "Scope the study" });
  const onSub = followUp({ entity_id: sub.id, entity_kind: "task", title: "List vendors" });
  const onSubSub = followUp({ entity_id: subSub.id, entity_kind: "task", title: "Collect benchmark data", meeting_note_id: miraMeeting.id, meeting_person_id: mira.id });

  const base: WorkspaceData = workspace({
    people: [mira, theo], companies: [lumen], tasks: [parent, sub, subSub], notes: [miraMeeting, theoMeeting],
    relationships: [relationship({ source_id: mira.id, target_id: lumen.id, target_kind: "company", source_note_id: miraMeeting.id })],
    followUps: [onLumenFromMira, onMira, onTheoFromMira, onLumenFromTheo, onParent, onSub, onSubSub],
  });
  const byId = (state: WorkspaceData, id: string) => state.followUps.find((f) => f.id === id);
  const ids = (state: WorkspaceData) => state.followUps.map((f) => f.id);
  const unchangedExceptFollowUps = (next: WorkspaceData) => {
    expect({ ...next, followUps: [] }).toEqual({ ...base, followUps: [] });
  };

  it("adds a created follow-up; applying the same result again does not duplicate it", () => {
    const created = followUp({ entity_id: theo.id, title: "Send Theo the article" });
    const once = workspaceReducer(base, { type: "upsertFollowUp", followUp: created });
    const twice = workspaceReducer(once, { type: "upsertFollowUp", followUp: created });
    expect(ids(once)).toEqual([...ids(base), created.id]);
    expect(twice.followUps).toEqual(once.followUps);
    unchangedExceptFollowUps(twice);
  });

  it("adds a batch; a retried batch containing existing records replaces them instead of duplicating", () => {
    const a = followUp({ entity_id: mira.id, title: "Share deck" });
    const b = followUp({ entity_id: lumen.id, entity_kind: "company", title: "Check careers page" });
    const once = workspaceReducer(base, { type: "upsertFollowUps", followUps: [a, b] });
    expect(ids(once)).toEqual([...ids(base), a.id, b.id]);
    // The retry returns the database's current state: `a` was completed meanwhile.
    const aCompleted = { ...a, is_completed: true, completed_at: "2026-12-02T10:00:00Z" };
    const retried = workspaceReducer(once, { type: "upsertFollowUps", followUps: [aCompleted, b] });
    expect(ids(retried)).toEqual(ids(once));
    expect(byId(retried, a.id)).toEqual(aCompleted);
    // A batch mixing an existing row and a new one keeps the order and adds only the new one.
    const c = followUp({ entity_id: theo.id, title: "Book a call" });
    const mixed = workspaceReducer(retried, { type: "upsertFollowUps", followUps: [onMira, c] });
    expect(ids(mixed)).toEqual([...ids(retried), c.id]);
    expect(workspaceReducer(base, { type: "upsertFollowUps", followUps: [] }).followUps).toEqual(base.followUps);
  });

  it("an edit replaces the record with the stored row in place", () => {
    const edited = { ...onMira, title: "Thank Mira for the intro", due_date: "2026-12-05", updated_at: "2026-12-02T08:00:00Z" };
    const next = workspaceReducer(base, { type: "upsertFollowUp", followUp: edited });
    expect(ids(next)).toEqual(ids(base));
    expect(byId(next, onMira.id)).toEqual(edited);
    expect(byId(next, onTheoFromMira.id)).toBe(onTheoFromMira); // untouched objects are kept
  });

  it("completion and reopening use the timestamps returned by the database", () => {
    const completed: FollowUpRow = { ...onMira, is_completed: true, completed_at: "2026-12-02T08:15:00.123456+00:00" };
    const afterComplete = workspaceReducer(base, { type: "upsertFollowUp", followUp: completed });
    expect(byId(afterComplete, onMira.id)?.completed_at).toBe("2026-12-02T08:15:00.123456+00:00");
    const reopened: FollowUpRow = { ...completed, is_completed: false, completed_at: null };
    const afterReopen = workspaceReducer(afterComplete, { type: "upsertFollowUp", followUp: reopened });
    expect(byId(afterReopen, onMira.id)).toMatchObject({ is_completed: false, completed_at: null });
  });

  it("re-linking moves the follow-up to the new entry and keeps its meeting", () => {
    const relinked = { ...onTheoFromMira, entity_id: lumen.id, entity_kind: "company" as const };
    const next = workspaceReducer(base, { type: "upsertFollowUp", followUp: relinked });
    expect(byId(next, onTheoFromMira.id)).toMatchObject({ entity_id: lumen.id, entity_kind: "company", meeting_note_id: miraMeeting.id });
    // Deleting the old entry no longer affects it.
    expect(byId(workspaceReducer(next, { type: "removeEntries", ids: [theo.id] }), onTheoFromMira.id)).toBeDefined();
  });

  it("deletes one follow-up", () => {
    const next = workspaceReducer(base, { type: "removeFollowUp", id: onMira.id });
    expect(ids(next)).toEqual(ids(base).filter((id) => id !== onMira.id));
    unchangedExceptFollowUps(next);
  });

  it("deleting a company removes its follow-ups only", () => {
    const next = workspaceReducer(base, { type: "removeEntries", ids: [lumen.id] });
    expect(ids(next)).toEqual([onMira.id, onTheoFromMira.id, onParent.id, onSub.id, onSubSub.id]);
    expect(byId(next, onTheoFromMira.id)).toBe(onTheoFromMira);
  });

  it("deleting a task subtree removes the follow-ups of every deleted task", () => {
    const next = workspaceReducer(base, { type: "removeEntries", ids: [parent.id, sub.id, subSub.id] });
    expect(ids(next)).toEqual([onLumenFromMira.id, onMira.id, onTheoFromMira.id, onLumenFromTheo.id]);
  });

  it("deleting a task but keeping its subtasks keeps the subtasks' follow-ups", () => {
    let next = workspaceReducer(base, { type: "reparentChildren", fromParentId: parent.id, toParentId: null });
    next = workspaceReducer(next, { type: "removeEntries", ids: [parent.id] });
    expect(byId(next, onParent.id)).toBeUndefined();
    expect(byId(next, onSub.id)).toBe(onSub);
    expect(byId(next, onSubSub.id)).toBe(onSubSub);
  });

  it("deleting a meeting keeps its follow-ups and clears only the meeting reference", () => {
    const next = workspaceReducer(base, { type: "removeNote", id: miraMeeting.id });
    expect(next.followUps).toHaveLength(base.followUps.length);
    for (const original of [onLumenFromMira, onMira, onTheoFromMira, onSubSub]) {
      expect(byId(next, original.id)).toEqual({ ...original, meeting_note_id: null, meeting_person_id: null });
    }
    // Title, description, due date, completion and linked entry are kept.
    expect(byId(next, onLumenFromMira.id)).toMatchObject({
      entity_id: lumen.id, title: "Read Lumen's pilot report", description: "Mira mentioned it",
      due_date: "2026-12-10", is_completed: true, completed_at: "2026-12-01T09:00:00Z",
    });
    expect(byId(next, onLumenFromTheo.id)).toBe(onLumenFromTheo); // other meetings untouched
    expect(next.relationships[0].source_note_id).toBeNull(); // existing behaviour unchanged
  });

  it("deleting a person removes their follow-ups and clears references to their meetings elsewhere", () => {
    const next = workspaceReducer(base, { type: "removeEntries", ids: [mira.id] });
    expect(byId(next, onMira.id)).toBeUndefined();
    expect(byId(next, onLumenFromMira.id)).toEqual({ ...onLumenFromMira, meeting_note_id: null, meeting_person_id: null });
    expect(byId(next, onTheoFromMira.id)).toEqual({ ...onTheoFromMira, meeting_note_id: null, meeting_person_id: null });
    expect(byId(next, onSubSub.id)).toEqual({ ...onSubSub, meeting_note_id: null, meeting_person_id: null });
    expect(byId(next, onLumenFromTheo.id)).toBe(onLumenFromTheo);
    expect(next.people).toEqual([theo]);
    expect(next.notes).toEqual([theoMeeting]);
  });

  it("combined: deleting a person and a task subtree at once applies every rule together", () => {
    // Theo and the subtree go; Mira's meeting survives; Theo's meeting goes with him.
    const next = workspaceReducer(base, { type: "removeEntries", ids: [theo.id, sub.id, subSub.id] });
    expect(ids(next)).toEqual([onLumenFromMira.id, onMira.id, onLumenFromTheo.id, onParent.id]);
    expect(byId(next, onLumenFromTheo.id)).toEqual({ ...onLumenFromTheo, meeting_note_id: null, meeting_person_id: null });
    expect(byId(next, onLumenFromMira.id)).toBe(onLumenFromMira);
    expect(next.companies).toEqual([lumen]);
    expect(next.tasks).toEqual([parent]);
  });

  it("combined: a person's deletion after their meeting was deleted, then a follow-up re-created by a retry", () => {
    let next = workspaceReducer(base, { type: "removeNote", id: theoMeeting.id });
    next = workspaceReducer(next, { type: "removeEntries", ids: [mira.id] });
    const retried = followUp({ entity_id: lumen.id, entity_kind: "company", title: "Compare offers" });
    next = workspaceReducer(next, { type: "upsertFollowUps", followUps: [retried] });
    next = workspaceReducer(next, { type: "upsertFollowUps", followUps: [retried] });
    expect(next.followUps.filter((f) => f.meeting_note_id !== null)).toEqual([]);
    expect(ids(next)).toEqual([onLumenFromMira.id, onTheoFromMira.id, onLumenFromTheo.id, onParent.id, onSub.id, onSubSub.id, retried.id]);
  });

  it("unrelated deletions and tag changes leave follow-ups untouched", () => {
    const t = tag({ name: "Robotics" });
    let next = workspaceReducer(base, { type: "upsertTag", tag: t });
    next = workspaceReducer(next, { type: "removeTag", id: t.id });
    next = workspaceReducer(next, { type: "removeRelationship", id: base.relationships[0].id });
    next = workspaceReducer(next, { type: "upsertEntry", kind: "person", row: { ...mira, name: "Mira O." } });
    expect(next.followUps).toBe(base.followUps);
  });
});
