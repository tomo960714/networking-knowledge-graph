import { describe, expect, it } from "vitest";
import type { FollowUpRow } from "@/lib/db/database.types";
import { DEFAULT_EXPANDED, completedLabel, dueLabel, groupFollowUps, groupOf } from "./grouping";

let n = 0;
const fu = (p: Partial<FollowUpRow>): FollowUpRow => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, owner_id: "u", entity_id: "e", entity_kind: "person",
  title: "Send portfolio link", description: null, due_date: null, is_completed: false, completed_at: null,
  meeting_note_id: null, meeting_person_id: null, meeting_note_kind: "meeting",
  created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z", ...p,
});
const TODAY = "2026-12-02";
const titles = (rows: FollowUpRow[]) => rows.map((r) => r.title);

describe("groupOf", () => {
  it("today and tomorrow are upcoming, never overdue; yesterday is overdue", () => {
    expect(groupOf(fu({ due_date: "2026-12-01" }), TODAY)).toBe("overdue");
    expect(groupOf(fu({ due_date: "2026-12-02" }), TODAY)).toBe("upcoming");
    expect(groupOf(fu({ due_date: "2026-12-03" }), TODAY)).toBe("upcoming");
  });

  it("keeps every future date in Upcoming (no 7-day limit)", () => {
    expect(groupOf(fu({ due_date: "2026-12-09" }), TODAY)).toBe("upcoming");
    expect(groupOf(fu({ due_date: "2099-12-31" }), TODAY)).toBe("upcoming");
  });

  it("completed follow-ups are Completed regardless of their due date; no date is No due date", () => {
    expect(groupOf(fu({ is_completed: true, due_date: "2026-01-01" }), TODAY)).toBe("completed");
    expect(groupOf(fu({ is_completed: true, due_date: "2027-01-01" }), TODAY)).toBe("completed");
    expect(groupOf(fu({ is_completed: true }), TODAY)).toBe("completed");
    expect(groupOf(fu({}), TODAY)).toBe("undated");
  });

  it("moves into Overdue when local midnight passes", () => {
    const row = fu({ due_date: "2026-12-02" });
    expect(groupOf(row, "2026-12-02")).toBe("upcoming");
    expect(groupOf(row, "2026-12-03")).toBe("overdue");
  });
});

describe("groupFollowUps ordering and counts", () => {
  const rows = [
    fu({ title: "U later", due_date: "2027-03-01" }),
    fu({ title: "O recent", due_date: "2026-12-01" }),
    fu({ title: "U today b", due_date: "2026-12-02", created_at: "2026-11-02T10:00:00Z" }),
    fu({ title: "O oldest", due_date: "2026-11-20" }),
    fu({ title: "U today a", due_date: "2026-12-02", created_at: "2026-11-01T10:00:00Z" }),
    fu({ title: "N newer", created_at: "2026-11-05T10:00:00Z" }),
    fu({ title: "N older", created_at: "2026-11-03T10:00:00.5+00:00" }),
    fu({ title: "C earlier", is_completed: true, completed_at: "2026-11-10T09:00:00Z" }),
    fu({ title: "C latest", is_completed: true, completed_at: "2026-12-01T09:00:00Z", due_date: "2026-01-01" }),
  ];
  const groups = groupFollowUps(rows, TODAY);

  it("overdue and upcoming: earliest due date first, then oldest created", () => {
    expect(titles(groups.overdue)).toEqual(["O oldest", "O recent"]);
    expect(titles(groups.upcoming)).toEqual(["U today a", "U today b", "U later"]);
  });

  it("no due date: oldest created first; completed: most recently completed first", () => {
    expect(titles(groups.undated)).toEqual(["N older", "N newer"]);
    expect(titles(groups.completed)).toEqual(["C latest", "C earlier"]);
  });

  it("counts every follow-up exactly once", () => {
    const counts = Object.values(groups).map((g) => g.length);
    expect(counts).toEqual([2, 3, 2, 2]);
    expect(counts.reduce((a, b) => a + b)).toBe(rows.length);
  });

  it("breaks full ties deterministically by id", () => {
    const a = fu({ title: "same a", due_date: "2026-12-05" });
    const b = fu({ title: "same b", due_date: "2026-12-05" });
    expect(titles(groupFollowUps([b, a], TODAY).upcoming)).toEqual(["same a", "same b"]);
    expect(titles(groupFollowUps([a, b], TODAY).upcoming)).toEqual(["same a", "same b"]);
  });

  it("starts Overdue and Upcoming expanded, the others collapsed", () => {
    expect(DEFAULT_EXPANDED).toEqual({ overdue: true, upcoming: true, undated: false, completed: false });
  });
});

describe("labels", () => {
  it("relative due labels", () => {
    expect(dueLabel("2026-12-01", TODAY)).toMatchObject({ kind: "overdue", text: "1 day overdue", date: "1 Dec 2026" });
    expect(dueLabel("2026-11-29", TODAY).text).toBe("3 days overdue");
    expect(dueLabel("2026-12-02", TODAY)).toMatchObject({ kind: "today", text: "Today" });
    expect(dueLabel("2026-12-03", TODAY)).toMatchObject({ kind: "tomorrow", text: "Tomorrow" });
    expect(dueLabel("2027-01-04", TODAY)).toMatchObject({ kind: "later", text: "4 Jan 2027" });
    expect(dueLabel("2027-01-01", "2026-12-31").text).toBe("Tomorrow");
  });

  it("completion date in local time", () => {
    expect(completedLabel("2026-12-02T23:30:00Z", "Europe/Budapest")).toBe("Completed 3 Dec 2026");
    expect(completedLabel(null)).toBe("Completed");
  });
});
