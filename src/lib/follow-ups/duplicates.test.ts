import { describe, expect, it } from "vitest";
import type { FollowUpRow } from "@/lib/db/database.types";
import { duplicateAckKey, findFollowUpDuplicates } from "./duplicates";

const T = "2026-01-01T00:00:00Z";
const fu = (id: string, p: Partial<FollowUpRow>): FollowUpRow => ({
  id, owner_id: "u", entity_id: "P1", entity_kind: "person", title: "Send portfolio link", description: null,
  due_date: null, is_completed: false, completed_at: null, meeting_note_id: null, meeting_person_id: null,
  meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});

const rows = [
  fu("open", {}),
  fu("done", { is_completed: true }),
  fu("other-entry", { entity_id: "C1", entity_kind: "company" }),
  fu("symbols", { title: "!!!" }),
];

describe("findFollowUpDuplicates", () => {
  it("matches open follow-ups of the same entry by normalized title", () => {
    expect(findFollowUpDuplicates(rows, { entityId: "P1", title: "  SEND portfolio-link. " }).map((f) => f.id)).toEqual(["open"]);
    expect(findFollowUpDuplicates(rows, { entityId: "P1", title: "Send pörtfolio link" }).map((f) => f.id)).toEqual(["open"]);
  });

  it("ignores completed follow-ups and other entries", () => {
    expect(findFollowUpDuplicates(rows, { entityId: "C9", title: "Send portfolio link" })).toEqual([]);
    expect(findFollowUpDuplicates([rows[1]], { entityId: "P1", title: "Send portfolio link" })).toEqual([]);
  });

  it("excludes the record being edited, or the creation attempt's own id (a retry is not a duplicate)", () => {
    expect(findFollowUpDuplicates(rows, { entityId: "P1", title: "Send portfolio link", excludeId: "open" })).toEqual([]);
  });

  it("a title that normalizes to nothing matches nothing", () => {
    expect(findFollowUpDuplicates(rows, { entityId: "P1", title: "???" })).toEqual([]);
    expect(findFollowUpDuplicates(rows, { entityId: "P1", title: "   " })).toEqual([]);
  });

  it("acknowledgement keys change with the normalized title or the entry", () => {
    expect(duplicateAckKey("P1", "Send portfolio link")).toBe(duplicateAckKey("P1", " send PORTFOLIO link "));
    expect(duplicateAckKey("P1", "Send portfolio link")).not.toBe(duplicateAckKey("P1", "Send portfolio links"));
    expect(duplicateAckKey("P1", "Send portfolio link")).not.toBe(duplicateAckKey("C1", "Send portfolio link"));
  });
});
