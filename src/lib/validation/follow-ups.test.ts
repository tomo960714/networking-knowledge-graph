import { describe, expect, it } from "vitest";
import {
  optionalDueDate,
  validateFollowUpBatch,
  validateFollowUpCreate,
  validateFollowUpId,
  validateFollowUpIds,
  validateFollowUpLink,
  validateFollowUpUpdate,
} from "./follow-ups";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORBIT_LABS = id(901); // a fictional company
const MEETING = id(902);
const PRIYA = id(903); // the meeting's person

const valid = { id: id(1), entity_id: ORBIT_LABS, entity_kind: "company", title: "Send the Orbit Labs case study" };
const errorsOf = (result: { ok: boolean; errors?: Record<string, string> }) => (result.ok ? {} : result.errors);

describe("validateFollowUpCreate", () => {
  it("accepts a minimal follow-up and normalizes optional fields to null", () => {
    expect(validateFollowUpCreate(valid)).toEqual({
      ok: true,
      value: { ...valid, description: null, due_date: null, meeting_note_id: null, meeting_person_id: null },
    });
  });

  it("accepts every field and keeps the due date as the same calendar date string", () => {
    const result = validateFollowUpCreate({
      ...valid, description: "  Ask about the robotics pilot  ", due_date: "2026-12-31",
      meeting_note_id: MEETING, meeting_person_id: PRIYA,
    });
    expect(result).toMatchObject({
      ok: true,
      value: { description: "Ask about the robotics pilot", due_date: "2026-12-31", meeting_note_id: MEETING, meeting_person_id: PRIYA },
    });
  });

  it("is deterministic, so a retry sends exactly the same payload", () => {
    const input = { ...valid, id: valid.id.toUpperCase(), title: "  Call Priya  ", description: "" };
    expect(validateFollowUpCreate(input)).toEqual(validateFollowUpCreate({ ...input }));
    expect(validateFollowUpCreate(input)).toMatchObject({ ok: true, value: { id: valid.id, title: "Call Priya", description: null } });
  });

  it.each(["task", "company", "person"])("accepts the entity kind %s", (kind) => {
    expect(validateFollowUpCreate({ ...valid, entity_kind: kind }).ok).toBe(true);
  });

  it.each([["planet"], [""], [null], [undefined], ["Company"]])("rejects the entity kind %j", (kind) => {
    expect(errorsOf(validateFollowUpCreate({ ...valid, entity_kind: kind }))).toHaveProperty("entity_kind");
  });

  it("requires the client-generated id, linked entry and title", () => {
    for (const field of ["id", "entity_id", "entity_kind", "title"] as const) {
      const input: Record<string, unknown> = { ...valid };
      delete input[field];
      expect(errorsOf(validateFollowUpCreate(input))).toHaveProperty(field);
    }
    expect(errorsOf(validateFollowUpCreate({ ...valid, id: "not-a-uuid" }))).toHaveProperty("id");
    expect(errorsOf(validateFollowUpCreate({ ...valid, entity_id: 42 }))).toHaveProperty("entity_id");
  });

  it("title: 1–200 characters after trimming; whitespace-only is rejected", () => {
    expect(validateFollowUpCreate({ ...valid, title: "x" }).ok).toBe(true);
    expect(validateFollowUpCreate({ ...valid, title: "x".repeat(200) }).ok).toBe(true);
    expect(validateFollowUpCreate({ ...valid, title: `  ${"x".repeat(200)}  ` }).ok).toBe(true);
    expect(errorsOf(validateFollowUpCreate({ ...valid, title: "x".repeat(201) }))).toHaveProperty("title");
    for (const blank of ["", "   ", "\t\n"]) {
      expect(errorsOf(validateFollowUpCreate({ ...valid, title: blank }))).toHaveProperty("title");
    }
    expect(errorsOf(validateFollowUpCreate({ ...valid, title: 7 }))).toHaveProperty("title");
  });

  it("description: at most 10,000 characters", () => {
    expect(validateFollowUpCreate({ ...valid, description: "d".repeat(10_000) }).ok).toBe(true);
    expect(errorsOf(validateFollowUpCreate({ ...valid, description: "d".repeat(10_001) }))).toHaveProperty("description");
    expect(errorsOf(validateFollowUpCreate({ ...valid, description: 5 }))).toHaveProperty("description");
  });

  it("meeting references: both or neither", () => {
    expect(validateFollowUpCreate({ ...valid, meeting_note_id: null, meeting_person_id: null }).ok).toBe(true);
    expect(errorsOf(validateFollowUpCreate({ ...valid, meeting_note_id: MEETING }))).toHaveProperty("meeting_person_id");
    expect(errorsOf(validateFollowUpCreate({ ...valid, meeting_person_id: PRIYA }))).toHaveProperty("meeting_note_id");
    expect(errorsOf(validateFollowUpCreate({ ...valid, meeting_note_id: "x", meeting_person_id: PRIYA }))).toHaveProperty("meeting_note_id");
  });

  it("the meeting may belong to a different person than the linked entry", () => {
    // Linked to a company, originating from a meeting with Priya; a person
    // other than the meeting's person is accepted as well (the database
    // checks that the meeting is Priya's).
    expect(validateFollowUpCreate({ ...valid, meeting_note_id: MEETING, meeting_person_id: PRIYA }).ok).toBe(true);
    expect(
      validateFollowUpCreate({ ...valid, entity_id: id(904), entity_kind: "person", meeting_note_id: MEETING, meeting_person_id: PRIYA }).ok,
    ).toBe(true);
  });

  it.each(["owner_id", "completed_at", "created_at", "updated_at", "is_completed", "meeting_note_kind", "priority"])(
    "rejects the field %s",
    (field) => {
      expect(validateFollowUpCreate({ ...valid, [field]: field === "is_completed" ? false : "x" })).toEqual({
        ok: false, errors: { [field]: "Unknown field" },
      });
    },
  );

  it.each([[null], ["text"], [[valid]], [42]])("rejects non-object input %j", (input) => {
    expect(validateFollowUpCreate(input).ok).toBe(false);
  });
});

describe("due dates", () => {
  it.each(["2000-01-01", "2099-12-31", "2024-02-29", "2000-02-29", "2026-12-02"])("accepts %s unchanged", (date) => {
    expect(optionalDueDate(date)).toEqual({ ok: true, value: date });
  });

  it.each(["1999-12-31", "2100-01-01", "0000-01-01"])("rejects %s (outside 2000–2099)", (date) => {
    expect(optionalDueDate(date).ok).toBe(false);
  });

  it.each(["2026-02-29", "2100-02-29", "2023-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-01-00"])(
    "rejects the impossible date %s",
    (date) => {
      expect(optionalDueDate(date).ok).toBe(false);
    },
  );

  it.each(["2026-1-5", "05/01/2026", "2026-01-05T00:00:00Z", "2026-01-05 ", 20260105, new Date("2026-01-05")])(
    "rejects the non-date-only value %j (no timestamps, no time zone conversion)",
    (value) => {
      expect(optionalDueDate(value).ok).toBe(false);
    },
  );

  it("treats an empty or missing date as no date", () => {
    for (const empty of [null, undefined, ""]) expect(optionalDueDate(empty)).toEqual({ ok: true, value: null });
  });
});

describe("validateFollowUpBatch", () => {
  const item = (n: number) => ({ ...valid, id: id(n), title: `Follow-up ${n}` });

  it("accepts 1 and 50 items, in order", () => {
    expect(validateFollowUpBatch([item(1)])).toMatchObject({ ok: true, value: [{ id: id(1) }] });
    const fifty = Array.from({ length: 50 }, (_, i) => item(i + 1));
    const result = validateFollowUpBatch(fifty);
    expect(result.ok && result.value.map((x) => x.id)).toEqual(fifty.map((x) => x.id));
  });

  it("rejects an empty batch, more than 50 items and non-lists", () => {
    expect(errorsOf(validateFollowUpBatch([]))).toHaveProperty("items");
    expect(errorsOf(validateFollowUpBatch(Array.from({ length: 51 }, (_, i) => item(i + 1))))).toHaveProperty("items");
    expect(errorsOf(validateFollowUpBatch(item(1)))).toHaveProperty("items");
    expect(errorsOf(validateFollowUpBatch(null))).toHaveProperty("items");
  });

  it("rejects duplicate ids within a batch (also when only the case differs)", () => {
    expect(errorsOf(validateFollowUpBatch([item(1), item(2), { ...item(1), title: "Other" }]))).toEqual({
      "2.id": "The same id is used by item 1",
    });
    expect(errorsOf(validateFollowUpBatch([item(1), { ...item(2), id: id(1).toUpperCase() }]))).toHaveProperty("1.id");
  });

  it("reports item errors by index, including restricted fields", () => {
    expect(errorsOf(validateFollowUpBatch([item(1), { ...item(2), title: " ", owner_id: "someone" }]))).toEqual({
      "1.title": "Required", "1.owner_id": "Unknown field",
    });
  });
});

describe("validateFollowUpUpdate", () => {
  it("accepts title, description and due date, alone or together", () => {
    expect(validateFollowUpUpdate({ title: " Renamed " })).toEqual({ ok: true, value: { title: "Renamed" } });
    expect(validateFollowUpUpdate({ description: null, due_date: "" })).toEqual({ ok: true, value: { description: null, due_date: null } });
    expect(validateFollowUpUpdate({ title: "T", description: "D", due_date: "2030-06-15" }).ok).toBe(true);
  });

  it("applies the same limits as creation", () => {
    expect(errorsOf(validateFollowUpUpdate({ title: "  " }))).toHaveProperty("title");
    expect(errorsOf(validateFollowUpUpdate({ title: null }))).toHaveProperty("title");
    expect(errorsOf(validateFollowUpUpdate({ title: "x".repeat(201) }))).toHaveProperty("title");
    expect(errorsOf(validateFollowUpUpdate({ description: "d".repeat(10_001) }))).toHaveProperty("description");
    expect(errorsOf(validateFollowUpUpdate({ due_date: "2026-02-30" }))).toHaveProperty("due_date");
    expect(errorsOf(validateFollowUpUpdate({ due_date: "2100-01-01" }))).toHaveProperty("due_date");
  });

  it.each([
    "entity_id", "entity_kind", "meeting_note_id", "meeting_person_id", "is_completed", "completed_at",
    "owner_id", "created_at", "updated_at", "id",
  ])("does not allow changing %s", (field) => {
    expect(errorsOf(validateFollowUpUpdate({ title: "T", [field]: null }))).toEqual({ [field]: "Unknown field" });
  });

  it("rejects an empty patch and non-object input", () => {
    expect(validateFollowUpUpdate({}).ok).toBe(false);
    expect(validateFollowUpUpdate(null).ok).toBe(false);
    expect(validateFollowUpUpdate(["title"]).ok).toBe(false);
  });
});

describe("validateFollowUpLink and validateFollowUpId", () => {
  it("re-linking needs both the entry id and its kind, nothing else", () => {
    expect(validateFollowUpLink({ entity_id: PRIYA, entity_kind: "person" })).toEqual({
      ok: true, value: { entity_id: PRIYA, entity_kind: "person" },
    });
    expect(errorsOf(validateFollowUpLink({ entity_id: PRIYA }))).toHaveProperty("entity_kind");
    expect(errorsOf(validateFollowUpLink({ entity_kind: "task" }))).toHaveProperty("entity_id");
    expect(errorsOf(validateFollowUpLink({ entity_id: PRIYA, entity_kind: "note" }))).toHaveProperty("entity_kind");
    expect(errorsOf(validateFollowUpLink({ entity_id: PRIYA, entity_kind: "person", meeting_note_id: MEETING }))).toHaveProperty("meeting_note_id");
    expect(validateFollowUpLink(undefined).ok).toBe(false);
  });

  it("ids must be UUIDs", () => {
    expect(validateFollowUpId(id(5).toUpperCase())).toEqual({ ok: true, value: id(5) });
    for (const bad of ["", "abc", null, undefined, 5, { id: id(5) }]) {
      expect(validateFollowUpId(bad)).toEqual({ ok: false, errors: { id: "Invalid id" } });
    }
  });
});

describe("validateFollowUpIds (batch read)", () => {
  it("accepts 1–50 ids and returns them lower-case in order", () => {
    const upper = id(7).toUpperCase();
    expect(validateFollowUpIds([id(1), upper])).toEqual({ ok: true, value: [id(1), id(7)] });
    const fifty = Array.from({ length: 50 }, (_, i) => id(i + 1));
    expect(validateFollowUpIds(fifty)).toEqual({ ok: true, value: fifty });
  });

  it("rejects an empty list, more than 50 ids and non-lists", () => {
    expect(errorsOf(validateFollowUpIds([]))).toHaveProperty("ids");
    expect(errorsOf(validateFollowUpIds(Array.from({ length: 51 }, (_, i) => id(i + 1))))).toHaveProperty("ids");
    for (const bad of [null, undefined, id(1), { 0: id(1) }]) expect(errorsOf(validateFollowUpIds(bad))).toHaveProperty("ids");
  });

  it("rejects invalid and repeated ids (case-insensitive), keyed by position", () => {
    expect(errorsOf(validateFollowUpIds([id(1), "nope", id(1).toUpperCase()]))).toEqual({
      1: "Invalid id",
      2: "The same id is used by item 1",
    });
  });
});
