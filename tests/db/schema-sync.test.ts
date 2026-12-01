/**
 * Keeps the hand-written TypeScript types in sync with the migration.
 *
 * Two layers:
 * 1. Compile time: each spec below must list exactly the keys of the Row
 *    type, with "nullable" exactly where the Row type allows null
 *    (`satisfies ColumnSpec<Row>`). `npm run typecheck` fails otherwise.
 * 2. Run time: each spec must match the real columns in the database.
 */

import { beforeAll, describe, expect, it } from "vitest";
import {
  CONFIDENCE_LEVELS,
  CONTACT_STATUSES,
  ENTITY_KINDS,
  INTEREST_LEVELS,
  LIMITS,
  NOTE_KINDS,
  BUILTIN_RELATIONSHIP_TYPE_KEYS,
} from "@/lib/db/constants";
import type { Database, RowOf, TableName } from "@/lib/db/database.types";
import { asUser, createTestDb, createUser, rows, type Db } from "./helpers";

type ColumnSpec<Row> = {
  [K in keyof Row]-?: null extends Row[K] ? "nullable" : "not null";
};

const NN = "not null" as const;
const N = "nullable" as const;

const SPECS = {
  entities: { id: NN, owner_id: NN, kind: NN, created_at: NN } satisfies ColumnSpec<RowOf<"entities">>,
  tasks: {
    id: NN, kind: NN, owner_id: NN, name: NN, description: N, potential_value: N,
    parent_id: N, created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"tasks">>,
  companies: {
    id: NN, kind: NN, owner_id: NN, name: NN, description: N, industry: N, location: N,
    website: N, interest_level: N, created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"companies">>,
  people: {
    id: NN, kind: NN, owner_id: NN, name: NN, job_title: N, linkedin_url: N,
    contact_status: NN, is_career_inspiration: NN, is_networking_contact: NN,
    created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"people">>,
  notes: {
    id: NN, owner_id: NN, entity_id: NN, entity_kind: NN, kind: NN, note_date: NN,
    body: N, topics: N, recommendations: N, takeaways: N, next_steps: N,
    created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"notes">>,
  relationship_types: {
    id: NN, owner_id: N, key: N, name: NN, is_directed: NN, source_kind: N, target_kind: N,
    created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"relationship_types">>,
  relationships: {
    id: NN, owner_id: NN, source_id: NN, source_kind: NN, target_id: NN, target_kind: NN,
    type_id: N, custom_label: N, is_directed: NN, description: N, confidence: NN,
    source_note_id: N, source_note_kind: NN, created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"relationships">>,
  tags: { id: NN, owner_id: NN, name: NN, created_at: NN, updated_at: NN } satisfies ColumnSpec<RowOf<"tags">>,
  entity_tags: {
    owner_id: NN, entity_id: NN, entity_kind: NN, tag_id: NN, created_at: NN,
  } satisfies ColumnSpec<RowOf<"entity_tags">>,
  node_positions: {
    entity_id: NN, entity_kind: NN, owner_id: NN, x: NN, y: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"node_positions">>,
  follow_ups: {
    id: NN, owner_id: NN, entity_id: NN, entity_kind: NN, title: NN, description: N, due_date: N,
    is_completed: NN, completed_at: N, meeting_note_id: N, meeting_person_id: N, meeting_note_kind: NN,
    created_at: NN, updated_at: NN,
  } satisfies ColumnSpec<RowOf<"follow_ups">>,
} satisfies Record<TableName, unknown>;

const ENUMS: Record<keyof Database["public"]["Enums"], readonly string[]> = {
  entity_kind: ENTITY_KINDS,
  contact_status: CONTACT_STATUSES,
  interest_level: INTEREST_LEVELS,
  confidence_level: CONFIDENCE_LEVELS,
  note_kind: NOTE_KINDS,
};

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
});

describe("schema matches hand-written types", () => {
  it("has exactly the expected tables in public", async () => {
    const tables = await rows<{ table_name: string }>(
      db,
      "select table_name from information_schema.tables where table_schema = 'public' order by 1",
    );
    expect(tables.map((t) => t.table_name)).toEqual(Object.keys(SPECS).sort());
  });

  it.each(Object.entries(SPECS))("%s columns and nullability", async (table, spec) => {
    const columns = await rows<{ column_name: string; is_nullable: "YES" | "NO" }>(
      db,
      "select column_name, is_nullable from information_schema.columns where table_schema = 'public' and table_name = $1",
      [table],
    );
    const actual = Object.fromEntries(
      columns.map((c) => [c.column_name, c.is_nullable === "YES" ? N : NN]),
    );
    expect(actual).toEqual(spec);
  });

  it.each(Object.entries(ENUMS))("enum %s values and order", async (name, values) => {
    const actual = await rows<{ v: string }>(
      db,
      `select e.enumlabel as v from pg_enum e join pg_type t on t.oid = e.enumtypid
       where t.typname = $1 order by e.enumsortorder`,
      [name],
    );
    expect(actual.map((r) => r.v)).toEqual(values);
  });

  it("has exactly the expected RPC functions (executable by authenticated)", async () => {
    const fns = await rows<{ proname: string; args: string }>(
      db,
      `select proname, pg_get_function_identity_arguments(oid) as args from pg_proc
       where pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', oid, 'EXECUTE')
       order by 1`,
    );
    expect(fns).toEqual([
      { proname: "create_follow_ups", args: "p_items jsonb" },
      { proname: "delete_task_keep_children", args: "p_task_id uuid" },
      { proname: "delete_task_subtree", args: "p_task_id uuid" },
    ] satisfies { proname: keyof Database["public"]["Functions"]; args: string }[]);
  });

  it("seeds exactly the built-in relationship type keys", async () => {
    const keys = await rows<{ key: string }>(
      db,
      "select key from public.relationship_types where owner_id is null order by key",
    );
    expect(keys.map((k) => k.key)).toEqual([...BUILTIN_RELATIONSHIP_TYPE_KEYS].sort());
  });
});

describe("limits match database constraints", () => {
  const cases: [string, string, number][] = [
    ["tasks", "name", LIMITS.name],
    ["companies", "name", LIMITS.name],
    ["people", "name", LIMITS.name],
    ["people", "job_title", LIMITS.shortText],
    ["companies", "description", LIMITS.longText],
    ["tags", "name", LIMITS.tagName],
    ["relationship_types", "name", LIMITS.relationshipLabel],
  ];

  it.each(cases)("%s.%s accepts %i characters and rejects one more", async (table, column, limit) => {
    const user = await createUser(db);
    const required = column === "name" ? "" : ", name";
    const requiredValue = column === "name" ? "" : ", 'n'";
    const insert = (len: number) =>
      asUser(db, user, (tx) =>
        tx.query(`insert into public.${table} (${column}${required}) values ($1${requiredValue})`, ["a".repeat(len)]),
      );
    await expect(insert(limit)).resolves.toBeDefined();
    await expect(insert(limit + 1)).rejects.toMatchObject({ code: "23514" });
  });
});
