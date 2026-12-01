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

describe("notes", () => {
  it("supports multiple dated notes on every entity kind", async () => {
    await asUser(db, user, async (tx) => {
      const ids: [string, string][] = [
        [await make.task(tx, "T"), "task"],
        [await make.company(tx, "C"), "company"],
        [await make.person(tx, "P"), "person"],
      ];
      for (const [id, kind] of ids) {
        await tx.query(
          "insert into public.notes (entity_id, entity_kind, note_date, body) values ($1, $2, '2026-01-01', 'a'), ($1, $2, '2026-02-01', 'b')",
          [id, kind],
        );
      }
      const n = await one<{ n: number }>(tx, "select count(*)::int as n from public.notes");
      expect(n.n).toBe(6);
    });
  });

  it("allows meeting notes with all sections optional", async () => {
    await asUser(db, user, async (tx) => {
      const p = await make.person(tx, "P");
      await tx.query("insert into public.notes (entity_id, entity_kind, kind) values ($1, 'person', 'meeting')", [p]);
    });
  });

  it("rejects meeting notes on companies and tasks", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const c = await make.company(tx, "C");
        await tx.query("insert into public.notes (entity_id, entity_kind, kind) values ($1, 'company', 'meeting')", [c]);
      }),
    ).rejects.toMatchObject({ constraint: "notes_meeting_only_for_people_check" });
  });

  it("rejects meeting sections on plain notes", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const p = await make.person(tx, "P");
        await tx.query("insert into public.notes (entity_id, entity_kind, topics) values ($1, 'person', 'x')", [p]);
      }),
    ).rejects.toMatchObject({ constraint: "notes_meeting_fields_check" });
  });

  it("allows editing contents but not the note type or owning entry", async () => {
    const { note, other } = await asUser(db, user, async (tx) => {
      const p = await make.person(tx, "P");
      const other = await make.person(tx, "Q");
      const note = await make.meetingNote(tx, p);
      await tx.query("update public.notes set topics = 'Updated', note_date = '2026-03-03' where id = $1", [note]);
      return { note, other };
    });
    await expect(
      asUser(db, user, (tx) => tx.query("update public.notes set kind = 'note', topics = null where id = $1", [note])),
    ).rejects.toMatchObject({ constraint: "notes_identity_immutable" });
    await expect(
      asUser(db, user, (tx) => tx.query("update public.notes set entity_id = $1 where id = $2", [other, note])),
    ).rejects.toMatchObject({ constraint: "notes_identity_immutable" });
  });
});

describe("tags", () => {
  it("are reusable across companies and people", async () => {
    await asUser(db, user, async (tx) => {
      const tag = await one<{ id: string }>(tx, "insert into public.tags (name) values ('Fintech') returning id");
      const c = await make.company(tx, "C");
      const p = await make.person(tx, "P");
      await tx.query(
        "insert into public.entity_tags (entity_id, entity_kind, tag_id) values ($1, 'company', $3), ($2, 'person', $3)",
        [c, p, tag.id],
      );
    });
  });

  it("are unique per owner ignoring case and surrounding spaces", async () => {
    await expect(
      asUser(db, user, (tx) => tx.query("insert into public.tags (name) values ('AI'), (' ai ')")),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("cannot be attached to tasks", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const tag = await one<{ id: string }>(tx, "insert into public.tags (name) values ('X') returning id");
        const t = await make.task(tx, "T");
        await tx.query("insert into public.entity_tags (entity_id, entity_kind, tag_id) values ($1, 'task', $2)", [t, tag.id]);
      }),
    ).rejects.toMatchObject({ constraint: "entity_tags_kind_check" });
  });

  it("deleting a tag keeps entries; deleting an entry keeps the tag", async () => {
    const { tag1, tag2, c, p } = await asUser(db, user, async (tx) => {
      const tag1 = (await one<{ id: string }>(tx, "insert into public.tags (name) values ('A') returning id")).id;
      const tag2 = (await one<{ id: string }>(tx, "insert into public.tags (name) values ('B') returning id")).id;
      const c = await make.company(tx, "C");
      const p = await make.person(tx, "P");
      await tx.query(
        "insert into public.entity_tags (entity_id, entity_kind, tag_id) values ($1, 'company', $3), ($2, 'person', $4)",
        [c, p, tag1, tag2],
      );
      await tx.query("delete from public.tags where id = $1", [tag1]);
      await tx.query("delete from public.people where id = $1", [p]);
      return { tag1, tag2, c, p };
    });
    expect(await rows(db, "select 1 from public.companies where id = $1", [c])).toHaveLength(1);
    expect(await rows(db, "select 1 from public.tags where id = $1", [tag2])).toHaveLength(1);
    expect(await rows(db, "select 1 from public.entity_tags where tag_id = any($1) or entity_id = $2", [[tag1, tag2], p])).toHaveLength(0);
  });
});

describe("node positions", () => {
  it("upserts one position per entry", async () => {
    await asUser(db, user, async (tx) => {
      const p = await make.person(tx, "P");
      const upsert = `insert into public.node_positions (entity_id, entity_kind, x, y) values ($1, 'person', $2, $3)
                      on conflict (entity_id) do update set x = excluded.x, y = excluded.y`;
      await tx.query(upsert, [p, 10, 20]);
      await tx.query(upsert, [p, -5.5, 7.25]);
      const pos = await one<{ x: number; y: number }>(tx, "select x, y from public.node_positions where entity_id = $1", [p]);
      expect(pos).toEqual({ x: -5.5, y: 7.25 });
    });
  });

  it.each(["NaN", "Infinity", "-Infinity", "1e10"])("rejects x = %s", async (value) => {
    await expect(
      asUser(db, user, async (tx) => {
        const p = await make.person(tx, "P");
        await tx.query(
          "insert into public.node_positions (entity_id, entity_kind, x, y) values ($1, 'person', $2::double precision, 0)",
          [p, value],
        );
      }),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("account deletion", () => {
  it("deleting the auth user removes all of their data, including task hierarchies", async () => {
    await asUser(db, user, async (tx) => {
      const root = await make.task(tx, "Root");
      const child = await make.task(tx, "Child", root);
      await make.task(tx, "Grandchild", child);
      const p = await make.person(tx, "P");
      await make.relationship(tx, [p, "person"], [child, "task"]);
      await tx.query("insert into public.tags (name) values ('T')");
      await tx.query("insert into public.relationship_types (name) values ('Custom')");
    });
    await db.query("delete from auth.users where id = $1", [user]);
    for (const table of ["entities", "tasks", "people", "relationships", "tags", "relationship_types"]) {
      expect(await rows(db, `select 1 from public.${table} where owner_id = $1`, [user])).toHaveLength(0);
    }
  });
});
