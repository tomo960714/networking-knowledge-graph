import { describe, expect, it } from "vitest";
import {
  isAllowedPair,
  todayIsoDate,
  validateCompanyCreate,
  validateCompanyUpdate,
  validateNodePosition,
  validateNoteCreate,
  validateNoteUpdate,
  validatePersonCreate,
  validateRelationshipCreate,
  validateRelationshipTypeCreate,
  validateRelationshipUpdate,
  validateTagName,
  validateTaskCreate,
  validateTaskUpdate,
} from "./entities";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

describe("tasks", () => {
  it("trims the name and turns empty optional text into null", () => {
    expect(validateTaskCreate({ name: "  Data  ", description: "  " })).toEqual({
      ok: true,
      value: { name: "Data", description: null, potential_value: null, parent_id: null },
    });
  });

  it("requires a name on create", () => {
    expect(validateTaskCreate({})).toMatchObject({ ok: false, errors: { name: "Required" } });
  });

  it("validates only provided fields on update", () => {
    expect(validateTaskUpdate({ parent_id: null })).toEqual({ ok: true, value: { parent_id: null } });
    expect(validateTaskUpdate({ name: "" })).toMatchObject({ ok: false, errors: { name: "Required" } });
  });

  it("rejects unknown fields and malformed parent ids", () => {
    expect(validateTaskUpdate({ owner_id: ID_A })).toMatchObject({ ok: false, errors: { owner_id: "Unknown field" } });
    expect(validateTaskUpdate({ parent_id: "abc" })).toMatchObject({ ok: false });
  });

  it("enforces the name length limit", () => {
    expect(validateTaskCreate({ name: "a".repeat(200) }).ok).toBe(true);
    expect(validateTaskCreate({ name: "a".repeat(201) }).ok).toBe(false);
  });
});

describe("companies and people", () => {
  it("accepts http(s) URLs and rejects others", () => {
    expect(validateCompanyCreate({ name: "A", website: "https://acme.example" }).ok).toBe(true);
    expect(validateCompanyUpdate({ website: "acme.example" }).ok).toBe(false);
    expect(validateCompanyUpdate({ website: "javascript:alert(1)" }).ok).toBe(false);
    expect(validateCompanyUpdate({ website: "https://a b.example" }).ok).toBe(false);
  });

  it("keeps interest level optional", () => {
    expect(validateCompanyCreate({ name: "A" })).toMatchObject({ ok: true, value: { interest_level: null } });
    expect(validateCompanyUpdate({ interest_level: "huge" }).ok).toBe(false);
  });

  it("defaults a person's status and classification", () => {
    expect(validatePersonCreate({ name: "Ada" })).toMatchObject({
      ok: true,
      value: { contact_status: "identified", is_career_inspiration: false, is_networking_contact: false },
    });
  });

  it("allows both classifications at once", () => {
    expect(
      validatePersonCreate({ name: "Ada", is_career_inspiration: true, is_networking_contact: true }).ok,
    ).toBe(true);
  });
});

describe("notes", () => {
  it("defaults the date to today", () => {
    const result = validateNoteCreate({ entity_id: ID_A, entity_kind: "task", body: "hi" });
    expect(result).toMatchObject({ ok: true, value: { kind: "note", note_date: todayIsoDate() } });
  });

  it("allows meeting notes only for people", () => {
    expect(validateNoteCreate({ entity_id: ID_A, entity_kind: "person", kind: "meeting" }).ok).toBe(true);
    expect(validateNoteCreate({ entity_id: ID_A, entity_kind: "company", kind: "meeting" })).toMatchObject({
      ok: false,
      errors: { kind: "Meeting notes are only available for people" },
    });
  });

  it("rejects meeting sections on plain notes", () => {
    expect(validateNoteCreate({ entity_id: ID_A, entity_kind: "person", topics: "x" })).toMatchObject({
      ok: false,
      errors: { topics: "Unknown field" },
    });
    expect(validateNoteUpdate("note", { next_steps: "x" }).ok).toBe(false);
    expect(validateNoteUpdate("meeting", { next_steps: "x" }).ok).toBe(true);
  });

  it("validates calendar dates", () => {
    expect(validateNoteUpdate("note", { note_date: "2026-02-29" }).ok).toBe(false);
    expect(validateNoteUpdate("note", { note_date: "2028-02-29" }).ok).toBe(true);
    expect(validateNoteUpdate("note", { note_date: "29.02.2028" }).ok).toBe(false);
  });

  it("formats today in local time", () => {
    expect(todayIsoDate(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });
});

describe("relationships", () => {
  const base = { source_id: ID_A, source_kind: "person", target_id: ID_B, target_kind: "company", custom_label: "Advises" };

  it("knows which pairs are allowed", () => {
    expect(isAllowedPair("task", "company")).toBe(true);
    expect(isAllowedPair("person", "person")).toBe(true);
    expect(isAllowedPair("task", "task")).toBe(false);
    expect(isAllowedPair("company", "company")).toBe(false);
  });

  it("applies defaults", () => {
    expect(validateRelationshipCreate(base)).toMatchObject({
      ok: true,
      value: { confidence: "hypothesis", is_directed: true, type_id: null, source_note_id: null },
    });
  });

  it("rejects self links, unsupported pairs and missing type/label", () => {
    expect(validateRelationshipCreate({ ...base, target_id: ID_A, target_kind: "person" })).toMatchObject({
      ok: false,
      errors: { target_id: "An entry cannot be related to itself" },
    });
    expect(validateRelationshipCreate({ ...base, source_kind: "company" }).ok).toBe(false);
    expect(validateRelationshipCreate({ ...base, custom_label: " " })).toMatchObject({
      ok: false,
      errors: { custom_label: "Choose a relationship type or enter a label" },
    });
  });

  it("allows a meeting reference only when the source is a person", () => {
    expect(validateRelationshipCreate({ ...base, source_note_id: ID_B }).ok).toBe(true);
    expect(
      validateRelationshipCreate({
        ...base, source_kind: "task", target_kind: "company", source_note_id: ID_B,
      }),
    ).toMatchObject({ ok: false, errors: { source_note_id: expect.any(String) } });
  });

  it("checks the type-or-label rule against stored values on update", () => {
    const current = { type_id: null, custom_label: "Advises" };
    expect(validateRelationshipUpdate(current, { custom_label: "" }).ok).toBe(false);
    expect(validateRelationshipUpdate(current, { type_id: ID_A, custom_label: "" }).ok).toBe(true);
    expect(validateRelationshipUpdate(current, { confidence: "confirmed" }).ok).toBe(true);
  });

  it("validates custom relationship types", () => {
    expect(validateRelationshipTypeCreate({ name: "Mentors" }).ok).toBe(true);
    expect(validateRelationshipTypeCreate({ name: "X", source_kind: "person" }).ok).toBe(false);
    expect(validateRelationshipTypeCreate({ name: "X", source_kind: "task", target_kind: "task" }).ok).toBe(false);
  });
});

describe("tags and positions", () => {
  it("validates tag names", () => {
    expect(validateTagName(" AI ")).toEqual({ ok: true, value: "AI" });
    expect(validateTagName("a".repeat(51)).ok).toBe(false);
  });

  it("rejects non-finite or out-of-range coordinates", () => {
    const p = { entity_id: ID_A, entity_kind: "task" };
    expect(validateNodePosition({ ...p, x: 1.5, y: -2 }).ok).toBe(true);
    for (const bad of [NaN, Infinity, 1e9, "1"]) {
      expect(validateNodePosition({ ...p, x: bad, y: 0 }).ok).toBe(false);
    }
  });
});
