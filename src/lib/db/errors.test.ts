import { describe, expect, it } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { fromPostgrestError, TOKEN_REJECTED_MESSAGE } from "./errors";

const pgError = (code: string, message: string): PostgrestError =>
  ({ code, message, details: "", hint: "", name: "PostgrestError" }) as PostgrestError;

describe("fromPostgrestError", () => {
  it("passes through messages raised by our own triggers", () => {
    const error = fromPostgrestError(
      pgError("23514", "Task hierarchy cycle: a task cannot be placed under itself or one of its subtasks"),
    );
    expect(error.kind).toBe("invalid");
    expect(error.message).toMatch(/cycle/);
  });

  it("hides raw Postgres constraint messages", () => {
    const error = fromPostgrestError(
      pgError("23514", 'new row for relation "tasks" violates check constraint "tasks_name_check"'),
    );
    expect(error.message).toBe("Some values are invalid.");
  });

  it("recognises a task that still has subtasks", () => {
    const error = fromPostgrestError(
      pgError("23503", 'update or delete on table "tasks" violates foreign key constraint "tasks_parent_fkey" on table "tasks"'),
    );
    expect(error.kind).toBe("has_children");
  });

  it.each([
    ["PostgreSQL ≤ 17", "23503", 'update or delete on table "relationship_types" violates foreign key constraint "relationships_type_id_fkey" on table "relationships"'],
    ["PostgreSQL 18+", "23001", 'update or delete on table "relationship_types" violates RESTRICT setting of foreign key constraint "relationships_type_id_fkey" on table "relationships"'],
  ])("maps a blocked delete of a type in use to in_use (%s)", (_version, code, message) => {
    expect(fromPostgrestError(pgError(code, message)).kind).toBe("in_use");
  });

  it("explains a meeting note that does not belong to the source person", () => {
    const error = fromPostgrestError(
      pgError("23503", 'insert or update on table "relationships" violates foreign key constraint "relationships_source_note_fkey"'),
    );
    expect(error.message).toMatch(/meeting note of the relationship's source person/);
    expect(error.fieldErrors).toHaveProperty("source_note_id");
  });

  it.each([
    ["23505", "conflict"],
    ["23001", "in_use"],
    ["P0002", "not_found"],
    ["PGRST116", "not_found"],
    ["42501", "unauthorized"],
    ["XX000", "unknown"],
  ])("maps %s to %s", (code, kind) => {
    expect(fromPostgrestError(pgError(code, "x violates y")).kind).toBe(kind);
  });
});

describe("fromPostgrestError: follow-ups, retries and lost responses", () => {
  it("recognises a follow-up id conflict from create_follow_ups() without exposing the id", () => {
    const error = fromPostgrestError(
      pgError("23505", "A different record already uses follow-up id 00000000-0000-4000-8000-000000000001"),
    );
    expect(error.kind).toBe("id_conflict");
    expect(error.message).not.toContain("00000000");
    expect(fromPostgrestError(pgError("23505", 'violates unique constraint "follow_ups_id_conflict"')).kind).toBe("id_conflict");
    // Other unique violations keep their meaning.
    expect(fromPostgrestError(pgError("23505", 'duplicate key value violates unique constraint "tags_owner_name_key"')).kind).toBe("conflict");
  });

  it("explains an invalid or inaccessible linked entry on the entity field", () => {
    const error = fromPostgrestError(
      pgError("23503", 'insert or update on table "follow_ups" violates foreign key constraint "follow_ups_entity_fkey"'),
    );
    expect(error).toMatchObject({ kind: "invalid", fieldErrors: { entity_id: expect.any(String) } });
    expect(error.message).not.toMatch(/violates/);
  });

  it("explains an invalid originating meeting (another person's, an ordinary note, another user's)", () => {
    const error = fromPostgrestError(
      pgError("23503", 'insert or update on table "follow_ups" violates foreign key constraint "follow_ups_meeting_fkey"'),
    );
    expect(error).toMatchObject({ kind: "invalid", fieldErrors: { meeting_note_id: expect.any(String) } });
    expect(error.message).toMatch(/meeting note of the selected person/);
  });

  it.each([
    ["follow_ups_title_check", "title"],
    ["follow_ups_description_check", "description"],
    ["follow_ups_due_date_check", "due_date"],
    ["follow_ups_meeting_pair_check", "meeting_note_id"],
  ])("maps the check %s to the %s field", (constraint, field) => {
    const error = fromPostgrestError(pgError("23514", `new row for relation "follow_ups" violates check constraint "${constraint}"`));
    expect(error).toMatchObject({ kind: "invalid", message: "Some values are invalid.", fieldErrors: { [field]: expect.any(String) } });
  });

  it.each([
    ["22008", 'date/time field value out of range: "2026-02-30"'],
    ["22007", 'invalid input syntax for type date: "soon"'],
    ["22023", "Unexpected field in follow-up"],
  ])("maps %s to a definitive invalid-input failure", (code, message) => {
    expect(fromPostgrestError(pgError(code, message))).toMatchObject({ kind: "invalid", message: "Some values are invalid." });
  });

  it.each(["40001", "40P01"])("recognises %s as retryable (rolled back, not applied)", (code) => {
    const error = fromPostgrestError(pgError(code, "could not serialize access"));
    expect(error.kind).toBe("retryable");
    expect(error.message).toMatch(/was not applied/);
  });

  it.each([
    ["no response (status 0)", 0],
    ["an unknown status", undefined],
    ["a gateway error (502)", 502],
    ["a gateway timeout (504)", 504],
    ["an unreadable successful response (200)", 200],
  ])("treats a code-less error after %s as an unknown outcome", (_name, status) => {
    // supabase-js: a failed fetch or an unparseable body becomes an error with no code.
    const error = fromPostgrestError(pgError("", "TypeError: fetch failed"), status);
    expect(error.kind).toBe("unavailable");
    expect(error.message).toMatch(/not certain whether the change was saved/);
    expect(error.message).not.toMatch(/fetch failed/);
  });

  it.each([400, 401, 403, 404])("treats a code-less %i from the gateway as a definitive rejection, not a lost response", (status) => {
    const error = fromPostgrestError(pgError("", "Invalid API key"), status);
    expect(error.kind).toBe("unknown");
    expect(error.message).not.toMatch(/API key/);
  });

  it("42501 (no session: the request ran without privileges) is unauthorized", () => {
    expect(fromPostgrestError(pgError("42501", "permission denied for table tasks")).kind).toBe("unauthorized");
  });

  it.each(["PGRST301", "PGRST302", "PGRST303"])("%s is unauthorized without claiming the session expired", (code) => {
    const error = fromPostgrestError(pgError(code, "JWT expired"), 401);
    expect(error.kind).toBe("unauthorized");
    expect(error.message).toBe(TOKEN_REJECTED_MESSAGE);
    expect(error.message).not.toMatch(/expired/i);
  });
});

describe("fromPostgrestError: no follow-up field errors for other tables", () => {
  it.each([
    ["23514", 'new row for relation "tasks" violates check constraint "tasks_name_check"'],
    ["23514", 'new row for relation "notes" violates check constraint "notes_note_date_check"'],
    ["23503", 'insert or update on table "relationships" violates foreign key constraint "relationships_source_fkey"'],
    ["23503", 'insert or update on table "notes" violates foreign key constraint "notes_entity_fkey"'],
    ["23505", 'duplicate key value violates unique constraint "tags_owner_name_key"'],
  ])("%s %s", (code, message) => {
    const error = fromPostgrestError(pgError(code, message));
    expect(error.fieldErrors).toBeUndefined();
    expect(error.kind).not.toBe("id_conflict");
  });

  it("a blocked delete is still in_use even if a follow-up key were named", () => {
    const error = fromPostgrestError(
      pgError("23503", 'update or delete on table "entities" violates foreign key constraint "follow_ups_entity_fkey" on table "follow_ups"'),
    );
    expect(error).toMatchObject({ kind: "in_use", fieldErrors: undefined });
  });

  it("the retryable message does not claim anything about saving for deletes", () => {
    expect(fromPostgrestError(pgError("40P01", "deadlock detected")).message).toBe(
      "The database was busy and the change was not applied. Please try again.",
    );
  });
});
