import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, make, one, rows, type Db } from "./helpers";

let db: Db;
let user: string;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  user = await createUser(db);
});

describe("task creation", () => {
  it("creates a matching entities row owned by the user", async () => {
    const id = await asUser(db, user, (tx) => make.task(tx, "Data engineering"));
    const entity = await one(db, "select kind, owner_id from public.entities where id = $1", [id]);
    expect(entity).toEqual({ kind: "task", owner_id: user });
  });

  it("rejects blank names", async () => {
    await expect(asUser(db, user, (tx) => make.task(tx, "   "))).rejects.toMatchObject({
      code: "23514",
      constraint: "tasks_name_check",
    });
  });

  it("does not leave an orphaned entity when the insert fails", async () => {
    await expect(asUser(db, user, (tx) => make.task(tx, ""))).rejects.toThrow();
    const count = await one<{ n: number }>(
      db,
      "select count(*)::int as n from public.entities where owner_id = $1",
      [user],
    );
    expect(count.n).toBe(0);
  });

  it("maintains updated_at on update", async () => {
    const id = await asUser(db, user, (tx) => make.task(tx, "A"));
    const before = await one<{ updated_at: Date }>(db, "select updated_at from public.tasks where id = $1", [id]);
    await asUser(db, user, (tx) => tx.query("update public.tasks set name = 'B' where id = $1", [id]));
    const after = await one<{ updated_at: Date }>(db, "select updated_at from public.tasks where id = $1", [id]);
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
  });
});

describe("task hierarchy", () => {
  it("supports multiple levels and multiple children", async () => {
    await asUser(db, user, async (tx) => {
      const root = await make.task(tx, "Root");
      const child = await make.task(tx, "Child", root);
      await make.task(tx, "Sibling", root);
      await make.task(tx, "Grandchild", child);
      const count = await one<{ n: number }>(tx, "select count(*)::int as n from public.tasks where parent_id = $1", [root]);
      expect(count.n).toBe(2);
    });
  });

  it("rejects a task as its own parent", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const id = await make.task(tx, "A");
        await tx.query("update public.tasks set parent_id = id where id = $1", [id]);
      }),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects moving a task under its own descendant", async () => {
    const { a, c } = await asUser(db, user, async (tx) => {
      const a = await make.task(tx, "A");
      const b = await make.task(tx, "B", a);
      const c = await make.task(tx, "C", b);
      return { a, c };
    });
    await expect(
      asUser(db, user, (tx) => tx.query("update public.tasks set parent_id = $1 where id = $2", [c, a])),
    ).rejects.toMatchObject({ code: "23514", constraint: "tasks_no_cycle" });
  });

  it("allows valid reparenting", async () => {
    await asUser(db, user, async (tx) => {
      const a = await make.task(tx, "A");
      const b = await make.task(tx, "B");
      const c = await make.task(tx, "C", a);
      await tx.query("update public.tasks set parent_id = $1 where id = $2", [b, c]);
      await tx.query("update public.tasks set parent_id = null where id = $1", [c]);
    });
  });

  it("rejects a parent that does not exist", async () => {
    await expect(
      asUser(db, user, (tx) => make.task(tx, "A", "00000000-0000-0000-0000-000000000001")),
    ).rejects.toMatchObject({ code: "23503" });
  });
});

describe("task deletion", () => {
  it("deletes a leaf task with its entity, relationships, notes and position", async () => {
    const { task, company } = await asUser(db, user, async (tx) => {
      const task = await make.task(tx, "Leaf");
      const company = await make.company(tx, "Acme");
      await make.relationship(tx, [task, "task"], [company, "company"]);
      await tx.query("insert into public.notes (entity_id, entity_kind, body) values ($1, 'task', 'n')", [task]);
      await tx.query("insert into public.node_positions (entity_id, entity_kind, x, y) values ($1, 'task', 1, 2)", [task]);
      await tx.query("delete from public.tasks where id = $1", [task]);
      return { task, company };
    });
    for (const table of ["entities"]) {
      expect(await rows(db, `select 1 from public.${table} where id = $1`, [task])).toHaveLength(0);
    }
    expect(await rows(db, "select 1 from public.relationships where source_id = $1", [task])).toHaveLength(0);
    expect(await rows(db, "select 1 from public.notes where entity_id = $1", [task])).toHaveLength(0);
    expect(await rows(db, "select 1 from public.node_positions where entity_id = $1", [task])).toHaveLength(0);
    // Unrelated data survives.
    expect(await rows(db, "select 1 from public.companies where id = $1", [company])).toHaveLength(1);
  });

  it("refuses a plain delete of a task that has children", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const parent = await make.task(tx, "Parent");
        await make.task(tx, "Child", parent);
        await tx.query("delete from public.tasks where id = $1", [parent]);
      }),
    ).rejects.toMatchObject({ code: "23503", constraint: "tasks_parent_fkey" });
  });

  it("delete_task_keep_children moves children to the grandparent", async () => {
    await asUser(db, user, async (tx) => {
      const grand = await make.task(tx, "Grand");
      const parent = await make.task(tx, "Parent", grand);
      const c1 = await make.task(tx, "C1", parent);
      const c2 = await make.task(tx, "C2", parent);
      const gc = await make.task(tx, "GC", c1);

      await tx.query("select public.delete_task_keep_children($1)", [parent]);

      const remaining = await rows<{ id: string; parent_id: string | null }>(
        tx,
        "select id, parent_id from public.tasks where id = any($1)",
        [[parent, c1, c2, gc]],
      );
      expect(remaining).toHaveLength(3);
      const parentOf = Object.fromEntries(remaining.map((r) => [r.id, r.parent_id]));
      expect(parentOf[c1]).toBe(grand);
      expect(parentOf[c2]).toBe(grand);
      expect(parentOf[gc]).toBe(c1); // deeper levels unchanged
    });
  });

  it("delete_task_keep_children moves children of a root task to top level", async () => {
    await asUser(db, user, async (tx) => {
      const root = await make.task(tx, "Root");
      const child = await make.task(tx, "Child", root);
      await tx.query("select public.delete_task_keep_children($1)", [root]);
      const r = await one<{ parent_id: string | null }>(tx, "select parent_id from public.tasks where id = $1", [child]);
      expect(r.parent_id).toBeNull();
    });
  });

  it("delete_task_subtree removes the subtree and its relationships, nothing else", async () => {
    const ids = await asUser(db, user, async (tx) => {
      const root = await make.task(tx, "Root");
      const child = await make.task(tx, "Child", root);
      const grandchild = await make.task(tx, "Grandchild", child);
      const other = await make.task(tx, "Other");
      const person = await make.person(tx, "Ada");
      await make.relationship(tx, [person, "person"], [grandchild, "task"]);
      await make.relationship(tx, [person, "person"], [other, "task"]);
      const count = await one<{ n: number }>(tx, "select public.delete_task_subtree($1) as n", [root]);
      expect(count.n).toBe(3);
      return { root, child, grandchild, other, person };
    });

    const left = await rows<{ id: string }>(db, "select id from public.tasks where owner_id = $1", [user]);
    expect(left.map((r) => r.id)).toEqual([ids.other]);
    const rels = await rows<{ target_id: string }>(db, "select target_id from public.relationships where owner_id = $1", [user]);
    expect(rels.map((r) => r.target_id)).toEqual([ids.other]);
    expect(await rows(db, "select 1 from public.people where id = $1", [ids.person])).toHaveLength(1);
  });

  it("delete functions report a missing task", async () => {
    const missing = "00000000-0000-0000-0000-000000000002";
    await expect(
      asUser(db, user, (tx) => tx.query("select public.delete_task_subtree($1)", [missing])),
    ).rejects.toMatchObject({ code: "P0002" });
    await expect(
      asUser(db, user, (tx) => tx.query("select public.delete_task_keep_children($1)", [missing])),
    ).rejects.toMatchObject({ code: "P0002" });
  });
});
