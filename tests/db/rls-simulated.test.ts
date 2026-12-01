/**
 * LOCAL SIMULATION of Row Level Security.
 *
 * Uses the real policies and privileges from the migration, but the Supabase
 * roles and auth.uid() are stubbed (see helpers.ts). This verifies the SQL
 * rules; it does not replace verification against hosted Supabase Auth.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, make, one, rows, type Db } from "./helpers";

let db: Db;
let alice: string;
let bob: string;
let aliceTask: string;
let alicePerson: string;
let aliceTag: string;

beforeAll(async () => {
  db = await createTestDb();
  alice = await createUser(db);
  bob = await createUser(db);
  await asUser(db, alice, async (tx) => {
    aliceTask = await make.task(tx, "Alice task");
    alicePerson = await make.person(tx, "Alice contact");
    await make.relationship(tx, [alicePerson, "person"], [aliceTask, "task"]);
    await tx.query("insert into public.notes (entity_id, entity_kind, body) values ($1, 'person', 'private')", [alicePerson]);
    aliceTag = (await one<{ id: string }>(tx, "insert into public.tags (name) values ('Secret') returning id")).id;
    await tx.query("insert into public.node_positions (entity_id, entity_kind, x, y) values ($1, 'task', 0, 0)", [aliceTask]);
    await tx.query("insert into public.relationship_types (name) values ('Alice type')");
    await tx.query("insert into public.follow_ups (entity_id, entity_kind, title) values ($1, 'person', 'private follow-up')", [alicePerson]);
  });
});

const OWNED_TABLES = [
  "entities", "tasks", "companies", "people", "notes",
  "relationships", "tags", "entity_tags", "node_positions", "follow_ups",
];

describe("another authenticated user", () => {
  it.each(OWNED_TABLES)("sees none of the owner's rows in %s", async (table) => {
    const result = await asUser(db, bob, (tx) => rows(tx, `select * from public.${table}`));
    expect(result).toHaveLength(0);
  });

  it("sees built-in relationship types but not the owner's custom types", async () => {
    const types = await asUser(db, bob, (tx) =>
      rows<{ owner_id: string | null }>(tx, "select owner_id from public.relationship_types"),
    );
    expect(types).toHaveLength(7);
    expect(types.every((t) => t.owner_id === null)).toBe(true);
  });

  it("cannot update or delete the owner's rows (silently affects 0 rows)", async () => {
    const updated = await asUser(db, bob, (tx) =>
      tx.query("update public.tasks set name = 'hacked' where id = $1", [aliceTask]),
    );
    const deleted = await asUser(db, bob, (tx) =>
      tx.query("delete from public.people where id = $1", [alicePerson]),
    );
    expect(updated.affectedRows).toBe(0);
    expect(deleted.affectedRows).toBe(0);
    const task = await one<{ name: string }>(db, "select name from public.tasks where id = $1", [aliceTask]);
    expect(task.name).toBe("Alice task");
  });

  it("cannot insert rows owned by someone else", async () => {
    await expect(
      asUser(db, bob, (tx) => tx.query("insert into public.tags (owner_id, name) values ($1, 'x')", [alice])),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asUser(db, bob, (tx) => tx.query("insert into public.tasks (owner_id, name) values ($1, 'x')", [alice])),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("cannot link own entries to the owner's entries", async () => {
    await expect(
      asUser(db, bob, async (tx) => {
        const mine = await make.person(tx, "Bob contact");
        await make.relationship(tx, [mine, "person"], [aliceTask, "task"]);
      }),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      asUser(db, bob, (tx) => make.task(tx, "Bob child", aliceTask)),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      asUser(db, bob, async (tx) => {
        const mine = await make.company(tx, "Bob co");
        await tx.query("insert into public.entity_tags (entity_id, entity_kind, tag_id) values ($1, 'company', $2)", [mine, aliceTag]);
      }),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("cannot reference the owner's meeting notes from own relationships", async () => {
    const aliceMeeting = await asUser(db, alice, (tx) => make.meetingNote(tx, alicePerson));
    await expect(
      asUser(db, bob, async (tx) => {
        const p1 = await make.person(tx, "Bob P1");
        const p2 = await make.person(tx, "Bob P2");
        await tx.query(
          `insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label, source_note_id)
           values ($1, 'person', $2, 'person', 'x', $3)`,
          [p1, p2, aliceMeeting],
        );
      }),
    ).rejects.toMatchObject({ code: "23503", constraint: "relationships_source_note_fkey" });
  });

  it("cannot modify built-in relationship types", async () => {
    const result = await asUser(db, bob, (tx) =>
      tx.query("update public.relationship_types set name = 'x' where owner_id is null"),
    );
    expect(result.affectedRows).toBe(0);
  });

  it("cannot delete the owner's tasks through the delete functions", async () => {
    await expect(
      asUser(db, bob, (tx) => tx.query("select public.delete_task_subtree($1)", [aliceTask])),
    ).rejects.toMatchObject({ code: "P0002" });
    await expect(
      asUser(db, bob, (tx) => tx.query("select public.delete_task_keep_children($1)", [aliceTask])),
    ).rejects.toMatchObject({ code: "P0002" });
  });
});

describe("the owner", () => {
  it("cannot write to the entities registry directly", async () => {
    await expect(
      asUser(db, alice, (tx) => tx.query("insert into public.entities (owner_id, kind) values ($1, 'task')", [alice])),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asUser(db, alice, (tx) => tx.query("delete from public.entities where id = $1", [aliceTask])),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("cannot TRUNCATE (which would bypass RLS)", async () => {
    await expect(
      asUser(db, alice, (tx) => tx.query("truncate public.tasks cascade")),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("cannot call trigger helper functions directly", async () => {
    await expect(
      asUser(db, alice, (tx) => tx.query("select public.set_updated_at()")),
    ).rejects.toThrow();
  });
});

describe("anonymous requests", () => {
  it.each([...OWNED_TABLES, "relationship_types"])("cannot read %s", async (table) => {
    await expect(
      asUser(db, null, (tx) => tx.query(`select * from public.${table}`)),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("cannot insert", async () => {
    await expect(
      asUser(db, null, (tx) => tx.query("insert into public.tasks (name) values ('x')")),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("cannot call the delete functions", async () => {
    await expect(
      asUser(db, null, (tx) => tx.query("select public.delete_task_subtree($1)", [aliceTask])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
