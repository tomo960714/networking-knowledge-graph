import { describe, expect, it } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { fromPostgrestError } from "./errors";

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
