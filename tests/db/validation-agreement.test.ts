/**
 * Values that pass the TypeScript validators must also be accepted by the
 * database, so the app never shows "saved" for data the DB would reject.
 */

import { beforeAll, describe, expect, it } from "vitest";
import {
  validateCompanyCreate,
  validateNoteCreate,
  validatePersonCreate,
  validateRelationshipCreate,
  validateTaskCreate,
} from "@/lib/validation/entities";
import { LIMITS } from "@/lib/db/constants";
import { asUser, createTestDb, createUser, one, type Db, type Tx } from "./helpers";

let db: Db;
let user: string;

beforeAll(async () => {
  db = await createTestDb();
  user = await createUser(db);
});

function insert(tx: Tx, table: string, values: Record<string, unknown>) {
  const keys = Object.keys(values);
  return one<{ id: string }>(
    tx,
    `insert into public.${table} (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(values),
  );
}

function ok<T>(result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) throw new Error("validation failed");
  return result.value;
}

describe("validated input is accepted by the database", () => {
  it("at the maximum lengths", async () => {
    await asUser(db, user, async (tx) => {
      const long = (n: number) => "x".repeat(n);
      const url = "https://example.com/" + long(LIMITS.url - 20);

      const task = await insert(tx, "tasks", ok(validateTaskCreate({ name: long(LIMITS.name), description: long(LIMITS.longText) })));
      const company = await insert(
        tx,
        "companies",
        ok(validateCompanyCreate({ name: long(LIMITS.name), industry: long(LIMITS.shortText), website: url, interest_level: "high" })),
      );
      const person = await insert(
        tx,
        "people",
        ok(validatePersonCreate({ name: "Ada", linkedin_url: "https://www.linkedin.com/in/ada", contact_status: "met" })),
      );
      await insert(
        tx,
        "notes",
        ok(validateNoteCreate({ entity_id: person.id, entity_kind: "person", kind: "meeting", topics: long(LIMITS.noteText) })),
      );
      await insert(
        tx,
        "relationships",
        ok(
          validateRelationshipCreate({
            source_id: task.id, source_kind: "task", target_id: company.id, target_kind: "company",
            custom_label: long(LIMITS.relationshipLabel),
          }),
        ),
      );
    });
    expect(true).toBe(true);
  });
});
