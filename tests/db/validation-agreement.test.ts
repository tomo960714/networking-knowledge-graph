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
import { randomUUID } from "node:crypto";
import { LIMITS } from "@/lib/db/constants";
import { fromPostgrestError } from "@/lib/db/errors";
import { matchCreatedRows } from "@/lib/db/follow-ups";
import { validateFollowUpBatch, validateFollowUpCreate, validateFollowUpUpdate } from "@/lib/validation/follow-ups";
import type { PostgrestError } from "@supabase/supabase-js";
import { asUser, createTestDb, createUser, make, one, rows, type Db, type Tx } from "./helpers";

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

describe("follow-ups: validation, create_follow_ups() and error mapping agree", () => {
  const createMany = (tx: Tx, items: unknown) =>
    rows<{ id: string; title: string; description: string | null; is_completed: boolean }>(
      tx, "select * from public.create_follow_ups($1::jsonb)", [JSON.stringify(items)],
    );
  const count = async () => (await one<{ n: number }>(db, "select count(*)::int as n from public.follow_ups")).n;
  /** The DataError kind and field errors the app would derive from the real Postgres error. */
  const mapped = async (userId: string, fn: (tx: Tx) => Promise<unknown>) => {
    try {
      await asUser(db, userId, fn);
    } catch (error) {
      const e = error as { code: string; message: string };
      const data = fromPostgrestError({ code: e.code, message: e.message, details: "", hint: "" } as PostgrestError);
      return { kind: data.kind, fieldErrors: data.fieldErrors, message: data.message };
    }
    throw new Error("expected the statement to fail");
  };

  /** A person (Sana) with a meeting, and a company (Quill Systems), owned by `user`. */
  const sample = () =>
    asUser(db, user, async (tx) => {
      const sana = await make.person(tx, "Sana Whitfield");
      const meeting = await make.meetingNote(tx, sana);
      const quill = await make.company(tx, "Quill Systems");
      const plain = (await one<{ id: string }>(
        tx, "insert into public.notes (entity_id, entity_kind, body) values ($1, 'person', 'Background reading') returning id", [sana],
      )).id;
      return { sana, meeting, quill, plain };
    });

  const valid = (input: Record<string, unknown>) => {
    const result = validateFollowUpCreate(input);
    if (!result.ok) throw new Error(`validation failed: ${JSON.stringify(result.errors)}`);
    return result.value;
  };

  it("validated items at every boundary are accepted, and stored exactly as validated", async () => {
    const { sana, meeting, quill } = await sample();
    const items = [
      valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: `  ${"t".repeat(LIMITS.followUpTitle)}  `, description: "d".repeat(LIMITS.longText), due_date: "2000-01-01" }),
      valid({ id: randomUUID(), entity_id: sana, entity_kind: "person", title: "x", due_date: "2099-12-31", meeting_note_id: meeting, meeting_person_id: sana }),
      valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "Leap day", due_date: "2028-02-29", description: "  ", meeting_note_id: meeting, meeting_person_id: sana }),
    ];
    const created = await asUser(db, user, (tx) => createMany(tx, items));
    expect(created.map((r) => r.id)).toEqual(items.map((i) => i.id));
    expect(created[0].title).toBe("t".repeat(LIMITS.followUpTitle));
    expect(created[2].description).toBeNull();
    expect(created.every((r) => !r.is_completed)).toBe(true);
    const due = await rows<{ d: string }>(db, "select due_date::text as d from public.follow_ups where id = any($1::uuid[]) order by due_date", [items.map((i) => i.id)]);
    expect(due.map((r) => r.d)).toEqual(["2000-01-01", "2028-02-29", "2099-12-31"]); // calendar dates, no shift
  });

  it("a validated batch of 50 is accepted; retrying the same validated payload creates nothing new", async () => {
    const { quill } = await sample();
    const raw = Array.from({ length: LIMITS.followUpBatch }, (_, i) => ({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: ` Item ${i} ` }));
    const batch = validateFollowUpBatch(raw);
    if (!batch.ok) throw new Error("batch invalid");
    const before = await count();
    const first = await asUser(db, user, (tx) => createMany(tx, batch.value));
    // The retry re-validates the same raw input, as the Server Action would.
    const again = validateFollowUpBatch(raw);
    if (!again.ok) throw new Error("batch invalid");
    expect(again.value).toEqual(batch.value);
    const second = await asUser(db, user, (tx) => createMany(tx, again.value));
    expect(second).toEqual(first);
    expect(await count()).toBe(before + LIMITS.followUpBatch);
  });

  it("values the app rejects are rejected by the database too (same limits)", async () => {
    const { quill } = await sample();
    const base = { entity_id: quill, entity_kind: "company", title: "Boundary" };
    const cases: Record<string, unknown>[] = [
      { title: "t".repeat(LIMITS.followUpTitle + 1) },
      { description: "d".repeat(LIMITS.longText + 1) },
      { due_date: "1999-12-31" },
      { due_date: "2100-01-01" },
    ];
    for (const patch of cases) {
      const input = { id: randomUUID(), ...base, ...patch };
      expect(validateFollowUpCreate(input).ok).toBe(false);
      const field = Object.keys(patch)[0];
      expect(await mapped(user, (tx) => createMany(tx, [input]))).toMatchObject({ kind: "invalid", fieldErrors: { [field]: expect.any(String) } });
    }
    const impossible = { id: randomUUID(), ...base, due_date: "2027-02-29" };
    expect(validateFollowUpCreate(impossible).ok).toBe(false);
    expect(await mapped(user, (tx) => createMany(tx, [impossible]))).toMatchObject({ kind: "invalid" });
    const half = { id: randomUUID(), ...base, meeting_note_id: randomUUID() };
    expect(validateFollowUpCreate(half).ok).toBe(false);
    expect(await mapped(user, (tx) => createMany(tx, [half]))).toMatchObject({ kind: "invalid" });
    const extra = { id: randomUUID(), ...base, is_completed: true };
    expect(validateFollowUpCreate(extra).ok).toBe(false);
    expect(await mapped(user, (tx) => createMany(tx, [extra]))).toMatchObject({ kind: "invalid" });
  });

  it("retrying after the record changed: completed → the current row; edited → id conflict; batches stay atomic", async () => {
    const { quill, sana } = await sample();
    const a = valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "Send the roadmap" });
    const b = valid({ id: randomUUID(), entity_id: sana, entity_kind: "person", title: "Ask about the panel" });
    const first = await asUser(db, user, (tx) => createMany(tx, [a, b]));
    // The app matches the answer by id, in request order.
    expect(matchCreatedRows([a, b], first).map((r) => r.id)).toEqual([a.id, b.id]);

    // Completed meanwhile: an identical retry succeeds and returns the completed row.
    await asUser(db, user, (tx) => tx.query("update public.follow_ups set is_completed = true where id = $1", [a.id]));
    const retried = await asUser(db, user, (tx) => createMany(tx, [a, b]));
    expect(retried.map((r) => [r.id, r.is_completed])).toEqual([[a.id, true], [b.id, false]]);

    // Edited meanwhile: an identical retry is an id conflict, and nothing new is created.
    await asUser(db, user, (tx) => tx.query("update public.follow_ups set title = 'Send the 2027 roadmap' where id = $1", [a.id]));
    const before = await count();
    const c = valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "New in the retried batch" });
    expect(await mapped(user, (tx) => createMany(tx, [a, b, c]))).toMatchObject({ kind: "id_conflict" });
    expect(await count()).toBe(before);

    // A batch with one invalid item creates nothing at all.
    const d = valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "Valid" });
    const bad = valid({ id: randomUUID(), entity_id: randomUUID(), entity_kind: "company", title: "Linked to nothing" });
    expect(await mapped(user, (tx) => createMany(tx, [d, bad]))).toMatchObject({ kind: "invalid" });
    expect(await count()).toBe(before);
    // Duplicate ids in one request (bypassing app validation) are rejected by the database too.
    expect(await mapped(user, (tx) => createMany(tx, [d, d]))).toMatchObject({ kind: "invalid" });
  });

  it("maps the real id-conflict, reference and session errors", async () => {
    const { sana, meeting, quill, plain } = await sample();
    const original = valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "Original" });
    await asUser(db, user, (tx) => createMany(tx, [original]));

    // An edited item reusing the id: never a successful retry.
    const edited = valid({ ...original, title: "Edited" });
    expect(await mapped(user, (tx) => createMany(tx, [edited]))).toMatchObject({ kind: "id_conflict" });
    // Another user sending the same id: the row is theirs to never see, so
    // it is an id conflict, never reported as created.
    const other = await createUser(db);
    expect(await mapped(other, (tx) => createMany(tx, [original]))).toMatchObject({ kind: "id_conflict" });

    // Linked entry that does not exist / of the wrong kind.
    const missing = valid({ id: randomUUID(), entity_id: randomUUID(), entity_kind: "company", title: "Ghost" });
    expect(await mapped(user, (tx) => createMany(tx, [missing]))).toMatchObject({ kind: "invalid", fieldErrors: { entity_id: expect.any(String) } });
    const wrongKind = valid({ id: randomUUID(), entity_id: quill, entity_kind: "person", title: "Wrong kind" });
    expect(await mapped(user, (tx) => createMany(tx, [wrongKind]))).toMatchObject({ kind: "invalid", fieldErrors: { entity_id: expect.any(String) } });

    // An ordinary note, or a meeting paired with the wrong person.
    const ordinary = valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "From a note", meeting_note_id: plain, meeting_person_id: sana });
    expect(await mapped(user, (tx) => createMany(tx, [ordinary]))).toMatchObject({ kind: "invalid", fieldErrors: { meeting_note_id: expect.any(String) } });
    const otherPerson = await asUser(db, user, (tx) => make.person(tx, "Ivo Brandt"));
    const wrongPerson = valid({ id: randomUUID(), entity_id: quill, entity_kind: "company", title: "Wrong person", meeting_note_id: meeting, meeting_person_id: otherPerson });
    expect(await mapped(user, (tx) => createMany(tx, [wrongPerson]))).toMatchObject({ kind: "invalid", fieldErrors: { meeting_note_id: expect.any(String) } });

    // Re-linking to an entry that does not exist (update path).
    const relink = await mapped(user, (tx) =>
      tx.query("update public.follow_ups set entity_id = $1, entity_kind = 'person' where id = $2", [randomUUID(), original.id]),
    );
    expect(relink).toMatchObject({ kind: "invalid", fieldErrors: { entity_id: expect.any(String) } });

    // A validated update is accepted; the title check maps to the field.
    const patch = validateFollowUpUpdate({ title: "  Renamed  ", due_date: "2031-07-04" });
    if (!patch.ok) throw new Error("patch invalid");
    await asUser(db, user, (tx) =>
      tx.query("update public.follow_ups set title = $1, due_date = $2 where id = $3", [patch.value.title, patch.value.due_date, original.id]),
    );
    expect(await mapped(user, (tx) => tx.query("update public.follow_ups set title = ' ' where id = $1", [original.id])))
      .toMatchObject({ kind: "invalid", fieldErrors: { title: expect.any(String) } });

    // Signed out (no auth.uid()) inside the function.
    expect(await mapped(null as unknown as string, (tx) => createMany(tx, [original]))).toMatchObject({ kind: "unauthorized" });
  });
});
