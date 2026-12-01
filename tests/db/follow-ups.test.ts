/**
 * Follow-ups (migration 20261130120000_follow_ups.sql) on the real schema in
 * PGlite: constraints, references, completion timestamps, deletion, RLS and
 * the retry-safe create_follow_ups() function.
 *
 * Supabase roles and auth.uid() are SIMULATED (tests/db/helpers.ts). These
 * tests prove the SQL rules; the hosted API (PostgREST RPC) is verified
 * separately after the migration is applied.
 */

import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, make, one, rows, type Db, type Tx } from "./helpers";

type FollowUp = {
  id: string; owner_id: string; entity_id: string; entity_kind: string; title: string;
  description: string | null; due_date: string | null; is_completed: boolean; completed_at: Date | null;
  meeting_note_id: string | null; meeting_person_id: string | null; meeting_note_kind: string;
  created_at: Date; updated_at: Date;
};
type Item = {
  id: string; entity_id: string; entity_kind: string; title: string;
  description?: string | null; due_date?: string | null; meeting_note_id?: string | null; meeting_person_id?: string | null;
};

let db: Db;
let alice: string;
let bob: string;

beforeEach(async () => {
  db = await createTestDb();
  alice = await createUser(db);
  bob = await createUser(db);
});

/** PGlite returns `date` columns as Date objects; compare them as YYYY-MM-DD like the app does. */
const norm = (f: FollowUp): FollowUp => {
  const due = f.due_date as unknown;
  return { ...f, due_date: due instanceof Date ? due.toISOString().slice(0, 10) : f.due_date };
};
const insert = (tx: Tx, values: Record<string, unknown>) => {
  const cols = Object.keys(values);
  return one<FollowUp>(
    tx,
    `insert into public.follow_ups (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    Object.values(values),
  ).then(norm);
};
const get = (tx: Tx | Db, id: string) =>
  one<FollowUp>(tx, "select * from public.follow_ups where id = $1", [id]).then(norm);
const count = async (tx: Tx | Db) => (await one<{ n: number }>(tx, "select count(*)::int as n from public.follow_ups")).n;
const createMany = (tx: Tx, items: Item[]) =>
  rows<FollowUp>(tx, "select * from public.create_follow_ups($1::jsonb)", [JSON.stringify(items)]).then((r) => r.map(norm));
/** Error code (and constraint) of a statement expected to fail, run in its own savepoint-free transaction. */
const failure = async (userId: string | null, fn: (tx: Tx) => Promise<unknown>) => {
  try {
    await asUser(db, userId, fn);
  } catch (error) {
    const e = error as { code?: string; constraint?: string; message: string };
    return { code: e.code, constraint: e.constraint, message: e.message };
  }
  throw new Error("expected the statement to fail");
};

/** Alice's sample entries: a task tree, a company, two people with meetings and a plain note. */
async function aliceData() {
  return asUser(db, alice, async (tx) => {
    const root = await make.task(tx, "Root task");
    const child = await make.task(tx, "Child task", root);
    const grandchild = await make.task(tx, "Grandchild task", child);
    const company = await make.company(tx, "Northwind Labs");
    const anna = await make.person(tx, "Anna");
    const peter = await make.person(tx, "Peter");
    const annaMeeting = await make.meetingNote(tx, anna);
    const peterMeeting = await make.meetingNote(tx, peter);
    const annaPlain = (await one<{ id: string }>(
      tx, "insert into public.notes (entity_id, entity_kind, body) values ($1, 'person', 'research') returning id", [anna],
    )).id;
    return { root, child, grandchild, company, anna, peter, annaMeeting, peterMeeting, annaPlain };
  });
}

describe("creating follow-ups", () => {
  it("for a person, a company and a task; defaults and owner come from the database", async () => {
    const d = await aliceData();
    const created = await asUser(db, alice, async (tx) => [
      await insert(tx, { entity_id: d.anna, entity_kind: "person", title: "Send meeting summary to Anna" }),
      await insert(tx, { entity_id: d.company, entity_kind: "company", title: "Read the Northwind Labs newsletter", description: "Note questions for the next meetup", due_date: "2026-12-05" }),
      await insert(tx, { entity_id: d.root, entity_kind: "task", title: "Prepare a short self-introduction" }),
    ]);
    for (const f of created) {
      expect(f).toMatchObject({ owner_id: alice, is_completed: false, completed_at: null, meeting_note_id: null, meeting_person_id: null, meeting_note_kind: "meeting" });
    }
    expect(created[1]).toMatchObject({ description: "Note questions for the next meetup", due_date: "2026-12-05" });
  });

  it("with an originating meeting of the right person", async () => {
    const d = await aliceData();
    const f = await asUser(db, alice, (tx) =>
      insert(tx, { entity_id: d.company, entity_kind: "company", title: "Look into Northwind Labs", meeting_note_id: d.annaMeeting, meeting_person_id: d.anna }),
    );
    expect(f).toMatchObject({ meeting_note_id: d.annaMeeting, meeting_person_id: d.anna });
  });

  it("allows repeated titles (no unique-title rule), also within one meeting", async () => {
    const d = await aliceData();
    await asUser(db, alice, async (tx) => {
      for (let i = 0; i < 3; i++) {
        await insert(tx, { entity_id: d.anna, entity_kind: "person", title: "Follow up", meeting_note_id: d.annaMeeting, meeting_person_id: d.anna });
      }
      expect(await count(tx)).toBe(3);
    });
  });

  it("accepts a client-generated id", async () => {
    const d = await aliceData();
    const id = randomUUID();
    const f = await asUser(db, alice, (tx) => insert(tx, { id, entity_id: d.anna, entity_kind: "person", title: "x" }));
    expect(f.id).toBe(id);
  });
});

describe("field rules", () => {
  it.each([
    ["empty", ""], ["blank", "   "], ["201 characters", "a".repeat(201)],
  ])("rejects a %s title", async (_name, title) => {
    const d = await aliceData();
    expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title }))).toMatchObject({
      code: "23514", constraint: "follow_ups_title_check",
    });
  });

  it("rejects a missing title", async () => {
    const d = await aliceData();
    expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person" }))).toMatchObject({ code: "23502" });
  });

  it("accepts a 200-character title and a 10,000-character description; rejects 10,001", async () => {
    const d = await aliceData();
    await asUser(db, alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "a".repeat(200), description: "d".repeat(10000) }));
    expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", description: "d".repeat(10001) })))
      .toMatchObject({ code: "23514", constraint: "follow_ups_description_check" });
  });

  it.each(["2000-01-01", "2026-02-28", "2099-12-31"])("accepts due date %s", async (due_date) => {
    const d = await aliceData();
    const f = await asUser(db, alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", due_date }));
    expect(f.due_date).toBe(due_date);
  });

  it.each(["1999-12-31", "2100-01-01", "0201-06-01"])("rejects due date %s (outside 2000–2099)", async (due_date) => {
    const d = await aliceData();
    expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", due_date })))
      .toMatchObject({ code: "23514", constraint: "follow_ups_due_date_check" });
  });

  it.each(["2026-02-30", "not a date"])("rejects an invalid date %j", async (due_date) => {
    const d = await aliceData();
    expect((await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", due_date }))).code).toMatch(/^22/);
  });
});

describe("completion timestamp (database-managed)", () => {
  const isRecent = (t: Date | null) => t !== null && Math.abs(Date.now() - t.getTime()) < 60_000;

  it("completing records the time, reopening clears it, re-saving keeps the original", async () => {
    const d = await aliceData();
    await asUser(db, alice, async (tx) => {
      const f = await insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x" });
      await tx.query("update public.follow_ups set is_completed = true where id = $1", [f.id]);
      const done = await get(tx, f.id);
      expect(done.is_completed).toBe(true);
      expect(isRecent(done.completed_at)).toBe(true);

      // Shift the stored timestamp into the past as the table owner would (simulates time passing).
      await tx.query("set local role postgres");
      await tx.query("alter table public.follow_ups disable trigger follow_ups_manage_completion");
      await tx.query("update public.follow_ups set completed_at = '2026-01-01T10:00:00Z' where id = $1", [f.id]);
      await tx.query("alter table public.follow_ups enable trigger follow_ups_manage_completion");
      await tx.query("set local role authenticated");

      await tx.query("update public.follow_ups set title = 'edited', is_completed = true where id = $1", [f.id]);
      expect((await get(tx, f.id)).completed_at?.toISOString()).toBe("2026-01-01T10:00:00.000Z");

      await tx.query("update public.follow_ups set is_completed = false where id = $1", [f.id]);
      expect(await get(tx, f.id)).toMatchObject({ is_completed: false, completed_at: null });
    });
  });

  it("a follow-up inserted as completed gets the database time", async () => {
    const d = await aliceData();
    const f = await asUser(db, alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", is_completed: true }));
    expect(isRecent(f.completed_at)).toBe(true);
  });

  it("clients cannot forge or alter completed_at", async () => {
    const d = await aliceData();
    await asUser(db, alice, async (tx) => {
      const forged = await insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", is_completed: true, completed_at: "2001-01-01T00:00:00Z" });
      expect(isRecent(forged.completed_at)).toBe(true);
      const open = await insert(tx, { entity_id: d.anna, entity_kind: "person", title: "y", completed_at: "2001-01-01T00:00:00Z" });
      expect(open.completed_at).toBeNull();

      const before = (await get(tx, forged.id)).completed_at;
      await tx.query("update public.follow_ups set completed_at = '2001-01-01T00:00:00Z' where id = $1", [forged.id]);
      expect((await get(tx, forged.id)).completed_at).toEqual(before);
      await tx.query("update public.follow_ups set completed_at = now() where id = $1", [open.id]);
      expect(await get(tx, open.id)).toMatchObject({ is_completed: false, completed_at: null });
    });
  });

  it("status and timestamp stay consistent even without the trigger (check constraint)", async () => {
    const d = await aliceData();
    const f = await asUser(db, alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x" }));
    await db.exec("alter table public.follow_ups disable trigger follow_ups_manage_completion");
    await expect(db.query("update public.follow_ups set is_completed = true where id = $1", [f.id]))
      .rejects.toMatchObject({ code: "23514", constraint: "follow_ups_completion_check" });
    await expect(db.query("update public.follow_ups set completed_at = now() where id = $1", [f.id]))
      .rejects.toMatchObject({ code: "23514", constraint: "follow_ups_completion_check" });
  });
});

describe("references", () => {
  it.each([
    ["a nonexistent entry", () => ({ entity_id: randomUUID(), entity_kind: "person" })],
  ])("rejects %s", async (_name, values) => {
    await aliceData();
    expect(await failure(alice, (tx) => insert(tx, { title: "x", ...values() })))
      .toMatchObject({ code: "23503", constraint: "follow_ups_entity_fkey" });
  });

  it("rejects the wrong kind for an existing entry", async () => {
    const d = await aliceData();
    expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "company", title: "x" })))
      .toMatchObject({ code: "23503", constraint: "follow_ups_entity_fkey" });
  });

  it("rejects another user's entry (even with that user's id as owner)", async () => {
    const bobPerson = await asUser(db, bob, (tx) => make.person(tx, "Bob's contact"));
    expect(await failure(alice, (tx) => insert(tx, { entity_id: bobPerson, entity_kind: "person", title: "x" })))
      .toMatchObject({ code: "23503", constraint: "follow_ups_entity_fkey" });
    expect((await failure(alice, (tx) => insert(tx, { owner_id: bob, entity_id: bobPerson, entity_kind: "person", title: "x" }))).code)
      .toBe("42501"); // RLS: rows must belong to the signed-in user
  });

  it("rejects another user's meeting", async () => {
    const d = await aliceData();
    const { bobPerson, bobMeeting } = await asUser(db, bob, async (tx) => {
      const bobPerson = await make.person(tx, "Bob's contact");
      return { bobPerson, bobMeeting: await make.meetingNote(tx, bobPerson) };
    });
    expect(await failure(alice, (tx) =>
      insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", meeting_note_id: bobMeeting, meeting_person_id: bobPerson }),
    )).toMatchObject({ code: "23503", constraint: "follow_ups_meeting_fkey" });
  });

  it("rejects an ordinary note as the originating meeting", async () => {
    const d = await aliceData();
    expect(await failure(alice, (tx) =>
      insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", meeting_note_id: d.annaPlain, meeting_person_id: d.anna }),
    )).toMatchObject({ code: "23503", constraint: "follow_ups_meeting_fkey" });
  });

  it("rejects a meeting paired with the wrong person, or a nonexistent meeting", async () => {
    const d = await aliceData();
    for (const meeting of [
      { meeting_note_id: d.annaMeeting, meeting_person_id: d.peter },
      { meeting_note_id: randomUUID(), meeting_person_id: d.anna },
    ]) {
      expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", ...meeting })))
        .toMatchObject({ code: "23503", constraint: "follow_ups_meeting_fkey" });
    }
  });

  it("rejects a half meeting reference and a non-meeting kind", async () => {
    const d = await aliceData();
    for (const half of [{ meeting_note_id: d.annaMeeting }, { meeting_person_id: d.anna }]) {
      expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", ...half })))
        .toMatchObject({ code: "23514", constraint: "follow_ups_meeting_pair_check" });
    }
    expect(await failure(alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x", meeting_note_kind: "note" })))
      .toMatchObject({ code: "23514", constraint: "follow_ups_meeting_note_kind_check" });
  });

  it("re-linking to another of the user's entries works; to another user's entry fails", async () => {
    const d = await aliceData();
    const bobCompany = await asUser(db, bob, (tx) => make.company(tx, "Bob Co"));
    const f = await asUser(db, alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "x" }));
    await asUser(db, alice, (tx) => tx.query("update public.follow_ups set entity_id = $1, entity_kind = 'company' where id = $2", [d.company, f.id]));
    expect(await get(db, f.id)).toMatchObject({ entity_id: d.company, entity_kind: "company" });
    expect(await failure(alice, (tx) =>
      tx.query("update public.follow_ups set entity_id = $1, entity_kind = 'company' where id = $2", [bobCompany, f.id]),
    )).toMatchObject({ code: "23503", constraint: "follow_ups_entity_fkey" });
  });
});

describe("deletion", () => {
  async function followUps() {
    const d = await aliceData();
    const ids = await asUser(db, alice, async (tx) => {
      const id = async (values: Record<string, unknown>) => (await insert(tx, { title: "x", ...values })).id;
      return {
        onAnna: await id({ entity_id: d.anna, entity_kind: "person" }),
        onCompanyFromAnnaMeeting: await id({ entity_id: d.company, entity_kind: "company", meeting_note_id: d.annaMeeting, meeting_person_id: d.anna, description: "kept", due_date: "2026-12-24" }),
        onPeterFromAnnaMeeting: await id({ entity_id: d.peter, entity_kind: "person", meeting_note_id: d.annaMeeting, meeting_person_id: d.anna, is_completed: true }),
        onRoot: await id({ entity_id: d.root, entity_kind: "task" }),
        onChild: await id({ entity_id: d.child, entity_kind: "task" }),
        onGrandchild: await id({ entity_id: d.grandchild, entity_kind: "task" }),
        onCompany: await id({ entity_id: d.company, entity_kind: "company" }),
      };
    });
    return { d, ids };
  }
  const exists = async (id: string) => (await rows(db, "select 1 from public.follow_ups where id = $1", [id])).length === 1;

  it("deleting the linked entry removes its follow-ups only", async () => {
    const { d, ids } = await followUps();
    await asUser(db, alice, (tx) => tx.query("delete from public.companies where id = $1", [d.company]));
    expect(await exists(ids.onCompany)).toBe(false);
    expect(await exists(ids.onCompanyFromAnnaMeeting)).toBe(false);
    expect(await exists(ids.onAnna)).toBe(true);
    expect(await exists(ids.onRoot)).toBe(true);
  });

  it("deleting a task subtree removes follow-ups of every deleted task", async () => {
    const { d, ids } = await followUps();
    await asUser(db, alice, (tx) => tx.query("select public.delete_task_subtree($1)", [d.root]));
    for (const id of [ids.onRoot, ids.onChild, ids.onGrandchild]) expect(await exists(id)).toBe(false);
    expect(await exists(ids.onAnna)).toBe(true);
  });

  it("keeping subtasks preserves the subtasks' follow-ups", async () => {
    const { d, ids } = await followUps();
    await asUser(db, alice, (tx) => tx.query("select public.delete_task_keep_children($1)", [d.root]));
    expect(await exists(ids.onRoot)).toBe(false);
    expect(await exists(ids.onChild)).toBe(true);
    expect(await exists(ids.onGrandchild)).toBe(true);
  });

  it("deleting the originating meeting keeps the follow-ups and clears only the meeting reference", async () => {
    const { d, ids } = await followUps();
    const before = await get(db, ids.onPeterFromAnnaMeeting);
    await asUser(db, alice, (tx) => tx.query("delete from public.notes where id = $1", [d.annaMeeting]));
    expect(await get(db, ids.onCompanyFromAnnaMeeting)).toMatchObject({
      meeting_note_id: null, meeting_person_id: null, title: "x", description: "kept", due_date: "2026-12-24", is_completed: false,
    });
    const after = await get(db, ids.onPeterFromAnnaMeeting);
    expect(after).toMatchObject({ meeting_note_id: null, meeting_person_id: null, is_completed: true });
    expect(after.completed_at).toEqual(before.completed_at);
  });

  it("deleting the meeting's person keeps follow-ups linked to other entries", async () => {
    const { d, ids } = await followUps();
    await asUser(db, alice, (tx) => tx.query("delete from public.people where id = $1", [d.anna]));
    expect(await exists(ids.onAnna)).toBe(false);
    expect(await get(db, ids.onCompanyFromAnnaMeeting)).toMatchObject({ meeting_note_id: null, meeting_person_id: null });
    expect(await get(db, ids.onPeterFromAnnaMeeting)).toMatchObject({ meeting_note_id: null, meeting_person_id: null });
  });

  it("deleting the user removes all of their follow-ups and nobody else's", async () => {
    await followUps();
    await asUser(db, bob, async (tx) => insert(tx, { entity_id: await make.person(tx, "B"), entity_kind: "person", title: "bob's" }));
    await db.query("delete from auth.users where id = $1", [alice]);
    expect(await rows(db, "select owner_id from public.follow_ups")).toEqual([{ owner_id: bob }]);
  });

  it("existing deletion behaviour is unchanged: entries, notes and relationships go as before", async () => {
    const { d } = await followUps();
    await asUser(db, alice, (tx) => make.relationship(tx, [d.anna, "person"], [d.company, "company"]));
    await asUser(db, alice, (tx) => tx.query("delete from public.people where id = $1", [d.anna]));
    expect(await rows(db, "select 1 from public.notes where entity_id = $1", [d.anna])).toEqual([]);
    expect(await rows(db, "select 1 from public.relationships where source_id = $1", [d.anna])).toEqual([]);
    expect(await rows(db, "select 1 from public.entities where id = $1", [d.anna])).toEqual([]);
  });
});

describe("Row Level Security and privileges", () => {
  async function aliceFollowUp() {
    const d = await aliceData();
    return asUser(db, alice, (tx) => insert(tx, { entity_id: d.anna, entity_kind: "person", title: "private" }));
  }

  it("another user cannot see, update or delete the owner's follow-ups", async () => {
    const f = await aliceFollowUp();
    await asUser(db, bob, async (tx) => {
      expect(await rows(tx, "select * from public.follow_ups")).toEqual([]);
      expect((await tx.query("update public.follow_ups set title = 'hacked' where id = $1", [f.id])).affectedRows).toBe(0);
      expect((await tx.query("delete from public.follow_ups where id = $1", [f.id])).affectedRows).toBe(0);
    });
    expect((await get(db, f.id)).title).toBe("private");
  });

  it("the owner cannot hand a follow-up to another user", async () => {
    const f = await aliceFollowUp();
    expect((await failure(alice, (tx) => tx.query("update public.follow_ups set owner_id = $1 where id = $2", [bob, f.id]))).code).toBe("42501");
  });

  it("anonymous requests cannot read, write or call the create function", async () => {
    const f = await aliceFollowUp();
    for (const sql of [
      "select * from public.follow_ups",
      `insert into public.follow_ups (entity_id, entity_kind, title) values ('${f.entity_id}', 'person', 'x')`,
      `select * from public.create_follow_ups('[]'::jsonb)`,
    ]) {
      expect((await failure(null, (tx) => tx.query(sql))).code).toBe("42501");
    }
  });

  it("TRUNCATE is not allowed for anon or authenticated", async () => {
    await aliceFollowUp();
    expect((await failure(alice, (tx) => tx.query("truncate public.follow_ups"))).code).toBe("42501");
    expect((await failure(null, (tx) => tx.query("truncate public.follow_ups"))).code).toBe("42501");
    expect(await count(db)).toBe(1);
  });

  it("the completion trigger function cannot be called directly", async () => {
    expect((await failure(alice, (tx) => tx.query("select public.follow_ups_manage_completion()"))).code).toBe("42501");
  });
});

describe("create_follow_ups(): retry-safe creation", () => {
  const item = (d: Awaited<ReturnType<typeof aliceData>>, overrides: Partial<Item> = {}): Item => ({
    id: randomUUID(), entity_id: d.anna, entity_kind: "person", title: "Send meeting summary", ...overrides,
  });
  /** Copy of `obj` without the given keys (to send a request with fields omitted). */
  const omit = <T extends object, K extends keyof T>(obj: T, ...keys: K[]): Omit<T, K> =>
    Object.fromEntries(Object.entries(obj).filter(([key]) => !(keys as PropertyKey[]).includes(key))) as Omit<T, K>;

  it("creates every item in one call, in request order, owned by the caller", async () => {
    const d = await aliceData();
    const items = [
      item(d, { title: "One", due_date: "2026-12-01", meeting_note_id: d.annaMeeting, meeting_person_id: d.anna }),
      item(d, { title: "Two", entity_id: d.company, entity_kind: "company", description: "Desc" }),
      item(d, { title: "Two" }), // repeated title allowed
    ];
    const created = await asUser(db, alice, (tx) => createMany(tx, items));
    expect(created.map((f) => [f.id, f.title, f.owner_id])).toEqual(items.map((i) => [i.id, i.title, alice]));
    expect(created[0]).toMatchObject({ due_date: "2026-12-01", meeting_note_id: d.annaMeeting, is_completed: false });
  });

  it("DATABASE GUARANTEE: retrying the same request (lost response) returns the same rows and creates no copies", async () => {
    const d = await aliceData();
    const items = [item(d, { title: "A" }), item(d, { title: "B", description: null, due_date: null })];
    const first = await asUser(db, alice, (tx) => createMany(tx, items));
    const second = await asUser(db, alice, (tx) => createMany(tx, items));
    expect(second.map((f) => f.id)).toEqual(first.map((f) => f.id));
    expect(second.map((f) => f.created_at)).toEqual(first.map((f) => f.created_at));
    expect(await count(db)).toBe(2);
  });

  it("a retry returns existing rows in their current state (e.g. completed meanwhile)", async () => {
    const d = await aliceData();
    const items = [item(d)];
    await asUser(db, alice, (tx) => createMany(tx, items));
    await asUser(db, alice, (tx) => tx.query("update public.follow_ups set is_completed = true where id = $1", [items[0].id]));
    const again = await asUser(db, alice, (tx) => createMany(tx, items));
    expect(again[0].is_completed).toBe(true);
  });

  it("DATABASE GUARANTEE: a partially existing batch inserts only the missing items", async () => {
    const d = await aliceData();
    const a = item(d, { title: "A" }), b = item(d, { title: "B" }), c = item(d, { title: "C" });
    await asUser(db, alice, (tx) => createMany(tx, [a]));
    const result = await asUser(db, alice, (tx) => createMany(tx, [a, b, c]));
    expect(result.map((f) => f.title)).toEqual(["A", "B", "C"]);
    expect(await count(db)).toBe(3);
  });

  it("DATABASE GUARANTEE: one call is atomic — any invalid item means nothing from that call is created", async () => {
    const d = await aliceData();
    const items = [item(d, { title: "Fine" }), item(d, { title: "   " })];
    expect(await failure(alice, (tx) => createMany(tx, items))).toMatchObject({ code: "23514", constraint: "follow_ups_title_check" });
    expect(await count(db)).toBe(0);
  });

  it("an existing id with different content fails the whole call (never reported as created)", async () => {
    const d = await aliceData();
    const a = item(d, { title: "Original" });
    await asUser(db, alice, (tx) => createMany(tx, [a]));
    const fresh = item(d, { title: "New" });
    for (const changed of [
      { title: "Changed" }, { description: "added" }, { due_date: "2026-12-31" },
      { entity_id: d.company, entity_kind: "company" }, { meeting_note_id: d.annaMeeting, meeting_person_id: d.anna },
    ]) {
      expect(await failure(alice, (tx) => createMany(tx, [fresh, { ...a, ...changed }])))
        .toMatchObject({ code: "23505", constraint: "follow_ups_id_conflict" });
    }
    expect(await count(db)).toBe(1); // `fresh` was rolled back each time
    expect((await get(db, a.id)).title).toBe("Original");
  });

  describe("nullable fields in the retry comparison (null-safe, IS DISTINCT FROM)", () => {
    it("a value in the stored row vs. null or omitted in the retry is a conflict", async () => {
      const d = await aliceData();
      const a = item(d, {
        title: "Full", description: "Notes", due_date: "2026-12-01",
        meeting_note_id: d.annaMeeting, meeting_person_id: d.anna,
      });
      await asUser(db, alice, (tx) => createMany(tx, [a]));
      const withoutOptional = omit(a, "description", "due_date");
      for (const retry of [
        { ...a, description: null }, { ...withoutOptional, due_date: a.due_date },
        { ...a, due_date: null }, { ...withoutOptional, description: a.description },
        // The meeting columns are checked as a pair by the table; both cleared:
        { ...a, meeting_note_id: null, meeting_person_id: null },
      ]) {
        expect(await failure(alice, (tx) => createMany(tx, [retry])))
          .toMatchObject({ code: "23505", constraint: "follow_ups_id_conflict" });
      }
      expect(await get(db, a.id)).toMatchObject({ description: "Notes", due_date: "2026-12-01", meeting_note_id: d.annaMeeting });
      expect(await count(db)).toBe(1);
    });

    it("null in the stored row matches both an explicit null and an omitted field", async () => {
      const d = await aliceData();
      const a = item(d, { title: "Bare" }); // no description, due date or meeting
      const [created] = await asUser(db, alice, (tx) => createMany(tx, [a]));
      const explicitNulls = { ...a, description: null, due_date: null, meeting_note_id: null, meeting_person_id: null };
      for (const retry of [a, explicitNulls]) {
        const [again] = await asUser(db, alice, (tx) => createMany(tx, [retry]));
        expect(again.id).toBe(created.id);
        expect(again.created_at).toEqual(created.created_at);
      }
      expect(await count(db)).toBe(1);
    });

    it("an empty description is not the same as no description", async () => {
      const d = await aliceData();
      const a = item(d, { description: "" });
      await asUser(db, alice, (tx) => createMany(tx, [a]));
      expect(await failure(alice, (tx) => createMany(tx, [{ ...a, description: null }])))
        .toMatchObject({ constraint: "follow_ups_id_conflict" });
      const b = item(d);
      await asUser(db, alice, (tx) => createMany(tx, [b]));
      expect(await failure(alice, (tx) => createMany(tx, [{ ...b, description: "" }])))
        .toMatchObject({ constraint: "follow_ups_id_conflict" });
    });

    it("a retry missing a required field fails and never reports the existing row as created", async () => {
      const d = await aliceData();
      const a = item(d);
      await asUser(db, alice, (tx) => createMany(tx, [a]));
      const rest = omit(a, "entity_id", "entity_kind", "title");
      for (const retry of [
        { ...rest, entity_kind: a.entity_kind, title: a.title },
        { ...rest, entity_id: a.entity_id, title: a.title },
        { ...rest, entity_id: a.entity_id, entity_kind: a.entity_kind },
        { ...a, title: null },
      ]) {
        expect((await failure(alice, (tx) => createMany(tx, [retry as Item]))).code).toMatch(/^(23502|23505)$/);
      }
      expect(await get(db, a.id)).toMatchObject({ entity_id: d.anna, entity_kind: "person", title: "Send meeting summary" });
      expect(await count(db)).toBe(1);
    });

    it("the comparison itself is null-safe, even if NOT NULL did not stop the request first", async () => {
      // Isolates the read-back check: with NOT NULL relaxed on this throwaway
      // database, nulls reach the comparison. A plain `<>` would yield NULL
      // (treated as "no difference") and report the existing row as created.
      const d = await aliceData();
      const a = item(d);
      await asUser(db, alice, (tx) => createMany(tx, [a]));
      await db.exec(`
        alter table public.follow_ups
          alter column entity_id drop not null,
          alter column entity_kind drop not null,
          alter column title drop not null;
      `);
      for (const field of ["entity_id", "entity_kind", "title"] as const) {
        expect(await failure(alice, (tx) => createMany(tx, [{ ...a, [field]: null }])))
          .toMatchObject({ code: "23505", constraint: "follow_ups_id_conflict" });
      }
      expect(await count(db)).toBe(1);
    });

    it("a nullable mismatch in one item rolls back the whole batch", async () => {
      const d = await aliceData();
      const a = item(d, { due_date: "2026-12-01" });
      await asUser(db, alice, (tx) => createMany(tx, [a]));
      const fresh1 = item(d, { title: "New 1" }), fresh2 = item(d, { title: "New 2" });
      expect(await failure(alice, (tx) => createMany(tx, [fresh1, { ...a, due_date: null }, fresh2])))
        .toMatchObject({ constraint: "follow_ups_id_conflict" });
      expect(await count(db)).toBe(1);
    });
  });

  it("an existing id after the row was edited elsewhere also fails rather than matching stale content", async () => {
    const d = await aliceData();
    const a = item(d, { title: "Original" });
    await asUser(db, alice, (tx) => createMany(tx, [a]));
    await asUser(db, alice, (tx) => tx.query("update public.follow_ups set title = 'Edited' where id = $1", [a.id]));
    expect(await failure(alice, (tx) => createMany(tx, [a]))).toMatchObject({ constraint: "follow_ups_id_conflict" });
  });

  it("another user's id is never treated as created (RLS hides it; nothing is inserted or changed)", async () => {
    const d = await aliceData();
    const a = item(d, { title: "Alice's" });
    await asUser(db, alice, (tx) => createMany(tx, [a]));
    const bobPerson = await asUser(db, bob, (tx) => make.person(tx, "B"));
    expect(await failure(bob, (tx) => createMany(tx, [{ ...a, entity_id: bobPerson }])))
      .toMatchObject({ code: "23505", constraint: "follow_ups_id_conflict" });
    // Same request content as Alice's row: still refused for Bob.
    expect(await failure(bob, (tx) => createMany(tx, [a]))).toMatchObject({ code: "23505", constraint: "follow_ups_id_conflict" });
    expect(await get(db, a.id)).toMatchObject({ owner_id: alice, title: "Alice's" });
    expect(await count(db)).toBe(1);
  });

  it("the explicit owner check holds even for a role that bypasses RLS", async () => {
    const d = await aliceData();
    const a = item(d);
    await asUser(db, alice, (tx) => createMany(tx, [a]));
    await expect(
      db.transaction(async (tx) => {
        await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: bob })]);
        return createMany(tx, [a]);
      }),
    ).rejects.toMatchObject({ constraint: "follow_ups_id_conflict" });
  });

  it("references are checked exactly as for a plain insert", async () => {
    const d = await aliceData();
    const bobPerson = await asUser(db, bob, (tx) => make.person(tx, "B"));
    expect(await failure(alice, (tx) => createMany(tx, [item(d, { entity_id: bobPerson })]))).toMatchObject({ constraint: "follow_ups_entity_fkey" });
    expect(await failure(alice, (tx) => createMany(tx, [item(d, { meeting_note_id: d.annaPlain, meeting_person_id: d.anna })])))
      .toMatchObject({ constraint: "follow_ups_meeting_fkey" });
    expect(await failure(alice, (tx) => createMany(tx, [item(d, { due_date: "2100-01-01" })]))).toMatchObject({ constraint: "follow_ups_due_date_check" });
  });

  it.each([
    ["an empty array", []],
    ["more than 50 items", Array.from({ length: 51 }, () => ({ id: randomUUID(), entity_id: randomUUID(), entity_kind: "person", title: "x" }))],
    ["not an array", { id: randomUUID() }],
    ["an item that is not an object", ["x"]],
    ["an item without id", [{ entity_id: randomUUID(), entity_kind: "person", title: "x" }]],
    ["an unexpected field (owner_id)", [{ id: randomUUID(), owner_id: randomUUID(), entity_id: randomUUID(), entity_kind: "person", title: "x" }]],
    ["an unexpected field (completed_at)", [{ id: randomUUID(), completed_at: "2001-01-01", entity_id: randomUUID(), entity_kind: "person", title: "x" }]],
    ["an unexpected field (is_completed)", [{ id: randomUUID(), is_completed: true, entity_id: randomUUID(), entity_kind: "person", title: "x" }]],
  ])("rejects %s", async (_name, payload) => {
    await aliceData();
    const result = await failure(alice, (tx) => rows(tx, "select * from public.create_follow_ups($1::jsonb)", [JSON.stringify(payload)]));
    expect(result.code).toBe("22023");
    expect(await count(db)).toBe(0);
  });

  it("rejects the same id twice in one request", async () => {
    const d = await aliceData();
    const a = item(d);
    expect((await failure(alice, (tx) => createMany(tx, [a, a]))).code).toBe("22023");
    expect(await count(db)).toBe(0);
  });

  it("requires a signed-in user", async () => {
    await expect(db.query("select * from public.create_follow_ups($1::jsonb)", [JSON.stringify([])]))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("creates open follow-ups only (completion is changed afterwards, by update)", async () => {
    const d = await aliceData();
    const [f] = await asUser(db, alice, (tx) => createMany(tx, [item(d)]));
    expect(f).toMatchObject({ is_completed: false, completed_at: null });
  });
});
