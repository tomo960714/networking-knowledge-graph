import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  asUser,
  builtinTypeId,
  createTestDb,
  createUser,
  make,
  one,
  rows,
  type Db,
  type Tx,
} from "./helpers";

let db: Db;
let user: string;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  user = await createUser(db);
});

async function fixtures(tx: Tx) {
  return {
    task: await make.task(tx, "Analytics"),
    task2: await make.task(tx, "Forecasting"),
    company: await make.company(tx, "Acme"),
    company2: await make.company(tx, "Globex"),
    ada: await make.person(tx, "Ada"),
    bob: await make.person(tx, "Bob"),
  };
}

function insertRel(
  tx: Tx,
  r: {
    source: [string, string];
    target: [string, string];
    typeId?: string | null;
    label?: string | null;
    isDirected?: boolean;
    noteId?: string | null;
  },
) {
  return one<{ id: string; is_directed: boolean }>(
    tx,
    `insert into public.relationships
       (source_id, source_kind, target_id, target_kind, type_id, custom_label, is_directed, source_note_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id, is_directed`,
    [
      r.source[0], r.source[1], r.target[0], r.target[1],
      r.typeId ?? null, r.label ?? null, r.isDirected ?? true, r.noteId ?? null,
    ],
  );
}

describe("entity pairs", () => {
  it("allows the four supported pairs in either direction", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const pairs: [[string, string], [string, string]][] = [
        [[f.task, "task"], [f.company, "company"]],
        [[f.company, "company"], [f.task, "task"]],
        [[f.task, "task"], [f.ada, "person"]],
        [[f.ada, "person"], [f.task, "task"]],
        [[f.ada, "person"], [f.company, "company"]],
        [[f.company, "company"], [f.ada, "person"]],
        [[f.ada, "person"], [f.bob, "person"]],
      ];
      for (const [source, target] of pairs) {
        await insertRel(tx, { source, target, label: "x" });
      }
    });
  });

  it.each([
    ["task–task", "task", "task2", "task", "task"],
    ["company–company", "company", "company2", "company", "company"],
  ] as const)("rejects %s", async (_label, s, t, sk, tk) => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, { source: [f[s], sk], target: [f[t], tk], label: "x" });
      }),
    ).rejects.toMatchObject({ code: "23514", constraint: "relationships_valid_pair_check" });
  });

  it("rejects self-relationships", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, { source: [f.ada, "person"], target: [f.ada, "person"], label: "x" });
      }),
    ).rejects.toMatchObject({ constraint: "relationships_not_self_check" });
  });

  it("rejects nonexistent entities", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, {
          source: [f.ada, "person"],
          target: ["00000000-0000-0000-0000-000000000003", "company"],
          label: "x",
        });
      }),
    ).rejects.toMatchObject({ code: "23503", constraint: "relationships_target_fkey" });
  });

  it("rejects a mislabelled kind (person id claimed as company)", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, { source: [f.task, "task"], target: [f.ada, "company"], label: "x" });
      }),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("allows multiple distinct relationships between the same entries", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"], typeId: await builtinTypeId(tx, "knows") });
      await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"], typeId: await builtinTypeId(tx, "worked_with") });
      await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"], typeId: await builtinTypeId(tx, "recommended") });
      const n = await one<{ n: number }>(tx, "select count(*)::int as n from public.relationships where source_id = $1", [f.ada]);
      expect(n.n).toBe(3);
    });
  });
});

describe("types and labels", () => {
  it("requires a type or a custom label", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"] });
      }),
    ).rejects.toMatchObject({ constraint: "relationships_type_or_label_check" });
  });

  it("rejects a type used on the wrong kinds", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, {
          source: [f.ada, "person"],
          target: [f.bob, "person"],
          typeId: await builtinTypeId(tx, "works_at"),
        });
      }),
    ).rejects.toMatchObject({ code: "23514", constraint: "relationships_type_kinds" });
  });

  it("rejects a directed type in the reverse direction", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        await insertRel(tx, {
          source: [f.company, "company"],
          target: [f.ada, "person"],
          typeId: await builtinTypeId(tx, "works_at"),
        });
      }),
    ).rejects.toMatchObject({ constraint: "relationships_type_kinds" });
  });

  it("copies direction from the type", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const knows = await insertRel(tx, {
        source: [f.ada, "person"],
        target: [f.bob, "person"],
        typeId: await builtinTypeId(tx, "knows"),
        isDirected: true, // ignored: Knows is undirected
      });
      expect(knows.is_directed).toBe(false);
    });
  });

  it("allows a custom label alongside a type", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      await insertRel(tx, {
        source: [f.ada, "person"],
        target: [f.company, "company"],
        typeId: await builtinTypeId(tx, "works_at"),
        label: "Former CTO",
      });
    });
  });

  it("supports custom types, protecting them while in use", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const type = await one<{ id: string }>(
        tx,
        `insert into public.relationship_types (name, is_directed, source_kind, target_kind)
         values ('Mentored', true, 'person', 'person') returning id`,
      );
      await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"], typeId: type.id });
      // Renaming is fine.
      await tx.query("update public.relationship_types set name = 'Mentors' where id = $1", [type.id]);
    });

    await expect(
      asUser(db, user, (tx) =>
        tx.query("update public.relationship_types set is_directed = false where name = 'Mentors'"),
      ),
    ).rejects.toMatchObject({ constraint: "relationship_types_in_use" });

    // ON DELETE RESTRICT: 23503 up to PostgreSQL 17 (hosted), 23001 from 18 (PGlite).
    const error = await asUser(db, user, (tx) =>
      tx.query("delete from public.relationship_types where name = 'Mentors'"),
    ).then(
      () => null,
      (e: { code: string; constraint: string }) => e,
    );
    expect(error, "deleting a type in use must fail").not.toBeNull();
    expect(["23503", "23001"]).toContain(error?.code);
    expect(error?.constraint).toBe("relationships_type_id_fkey");
  });

  it("rejects duplicate custom type names (case-insensitive)", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        await tx.query("insert into public.relationship_types (name) values ('Advisor')");
        await tx.query("insert into public.relationship_types (name) values (' advisor ')");
      }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("seeds the seven built-in types", async () => {
    const types = await asUser(db, user, (tx) =>
      rows<{ key: string }>(tx, "select key from public.relationship_types where owner_id is null order by key"),
    );
    expect(types).toHaveLength(7);
  });
});

describe("meeting note references", () => {
  it("accepts a meeting note and clears the reference when the note is deleted", async () => {
    const relId = await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const note = await make.meetingNote(tx, f.ada);
      const rel = await insertRel(tx, {
        source: [f.ada, "person"],
        target: [f.bob, "person"],
        typeId: await builtinTypeId(tx, "recommended"),
        noteId: note,
      });
      await tx.query("delete from public.notes where id = $1", [note]);
      return rel.id;
    });
    const rel = await one<{ source_note_id: string | null; source_note_kind: string }>(
      db,
      "select source_note_id, source_note_kind from public.relationships where id = $1",
      [relId],
    );
    expect(rel.source_note_id).toBeNull();
  });

  it("rejects a meeting note of the target person (not the recommender)", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        const bobsMeeting = await make.meetingNote(tx, f.bob);
        await insertRel(tx, {
          source: [f.ada, "person"],
          target: [f.bob, "person"],
          typeId: await builtinTypeId(tx, "recommended"),
          noteId: bobsMeeting,
        });
      }),
    ).rejects.toMatchObject({ code: "23503", constraint: "relationships_source_note_fkey" });
  });

  it("rejects a meeting note of an unrelated third person", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        const carol = await make.person(tx, "Carol");
        const carolsMeeting = await make.meetingNote(tx, carol);
        await insertRel(tx, {
          source: [f.ada, "person"],
          target: [f.bob, "person"],
          typeId: await builtinTypeId(tx, "introduced_me_to"),
          noteId: carolsMeeting,
        });
      }),
    ).rejects.toMatchObject({ constraint: "relationships_source_note_fkey" });
  });

  it("rejects later pointing the reference at another person's meeting", async () => {
    const { relId, bobsMeeting } = await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const adasMeeting = await make.meetingNote(tx, f.ada);
      const bobsMeeting = await make.meetingNote(tx, f.bob);
      const rel = await insertRel(tx, {
        source: [f.ada, "person"],
        target: [f.bob, "person"],
        typeId: await builtinTypeId(tx, "recommended"),
        noteId: adasMeeting,
      });
      return { relId: rel.id, bobsMeeting };
    });
    await expect(
      asUser(db, user, (tx) =>
        tx.query("update public.relationships set source_note_id = $1 where id = $2", [bobsMeeting, relId]),
      ),
    ).rejects.toMatchObject({ constraint: "relationships_source_note_fkey" });
  });

  it("allows the source person's meeting on non-recommendation relationships too", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const adasMeeting = await make.meetingNote(tx, f.ada);
      await insertRel(tx, {
        source: [f.ada, "person"],
        target: [f.company, "company"],
        typeId: await builtinTypeId(tx, "works_at"),
        noteId: adasMeeting,
      });
    });
  });

  it("moves the reference to another meeting of the source, clears it, and never changes the endpoints", async () => {
    const ids = await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const first = await make.meetingNote(tx, f.ada);
      const second = await make.meetingNote(tx, f.ada);
      const rel = await insertRel(tx, {
        source: [f.ada, "person"],
        target: [f.bob, "person"],
        typeId: await builtinTypeId(tx, "recommended"),
        noteId: first,
      });
      await tx.query("update public.relationships set source_note_id = $1 where id = $2", [second, rel.id]);
      return { ...f, rel: rel.id, second };
    });
    const read = () =>
      one<{ source_id: string; target_id: string; source_note_id: string | null; is_directed: boolean }>(
        db, "select source_id, target_id, source_note_id, is_directed from public.relationships where id = $1", [ids.rel],
      );
    expect(await read()).toEqual({ source_id: ids.ada, target_id: ids.bob, source_note_id: ids.second, is_directed: true });
    await asUser(db, user, (tx) => tx.query("update public.relationships set source_note_id = null where id = $1", [ids.rel]));
    expect(await read()).toEqual({ source_id: ids.ada, target_id: ids.bob, source_note_id: null, is_directed: true });
  });

  it("allows a relationship without any meeting reference", async () => {
    await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      const rel = await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"], typeId: await builtinTypeId(tx, "introduced_me_to") });
      expect(rel.is_directed).toBe(true);
    });
  });

  it("rejects a plain note as the origin", async () => {
    await expect(
      asUser(db, user, async (tx) => {
        const f = await fixtures(tx);
        const note = await one<{ id: string }>(
          tx,
          "insert into public.notes (entity_id, entity_kind, body) values ($1, 'person', 'hi') returning id",
          [f.ada],
        );
        await insertRel(tx, { source: [f.ada, "person"], target: [f.bob, "person"], label: "x", noteId: note.id });
      }),
    ).rejects.toMatchObject({ code: "23503", constraint: "relationships_source_note_fkey" });
  });
});

describe("cascading deletes", () => {
  it("deleting a person removes only that person's relationships", async () => {
    const f = await asUser(db, user, async (tx) => {
      const f = await fixtures(tx);
      await make.relationship(tx, [f.ada, "person"], [f.bob, "person"]);
      await make.relationship(tx, [f.bob, "person"], [f.company, "company"]);
      await tx.query("delete from public.people where id = $1", [f.ada]);
      return f;
    });
    const rels = await rows<{ source_id: string }>(db, "select source_id from public.relationships where owner_id = $1", [user]);
    expect(rels).toEqual([{ source_id: f.bob }]);
    expect(await rows(db, "select 1 from public.people where id = $1", [f.bob])).toHaveLength(1);
  });
});
