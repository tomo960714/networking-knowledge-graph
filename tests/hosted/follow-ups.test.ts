/**
 * HOSTED follow-up verification through the real Data API (PostgREST) with
 * the publishable key and real sessions of two dedicated TEMPORARY accounts
 * in the dedicated TEST project:
 *   OWNER = fu-verify-owner@example.invalid
 *   OTHER = fu-verify-other@example.invalid
 *
 * Safety (all checked before the first write):
 * - Target: only the project in .env.e2e.local, never the one in .env.local,
 *   confirmed per run with CONFIRM_TEST_PROJECT=<ref> (tests/hosted/follow-ups-env.ts).
 * - The signed-in accounts must be exactly the two addresses above, distinct,
 *   and hold nothing but data of earlier verification runs.
 * - Local clock within ±60 s of the server (sessions are judged locally).
 * - The follow-up migration must be applied (otherwise: abort, nothing written).
 *
 * Every row it creates carries "FU-VERIFY <run id>" and its id is tracked.
 * Cleanup (afterAll, runs even when tests fail) deletes exactly the tracked
 * ids, one row per request, as the owning account, then verifies they are
 * gone and that nothing else carries this run's prefix. No bulk or prefix
 * deletes; Auth accounts are never deleted.
 *
 * Output: test names, counts, error codes and observations only — never
 * credentials, tokens or keys.
 *
 * Section 5 (added in Phase 6.5) covers the batch read used to reconcile an
 * uncertain batch creation: several ids, missing ids, mixed accessible and
 * inaccessible ids, cross-user isolation and the authentication requirement.
 *
 * Run with: CONFIRM_TEST_PROJECT=<ref> npm run verify:hosted:follow-ups
 * (see docs/HOSTED_RLS_TESTING.md, "Follow-ups").
 */

import { randomUUID } from "node:crypto";
import { createClient, type PostgrestError } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbClient } from "@/lib/db/client";
import type { Database, FollowUpRow } from "@/lib/db/database.types";
import { createCompany, createPerson, createTask } from "@/lib/db/entries";
import { DataError, fromPostgrestError, type DataErrorKind } from "@/lib/db/errors";
import {
  completeFollowUp, createFollowUp, createFollowUps, deleteFollowUp, findFollowUpsByIds, listFollowUps,
  listFollowUpsForEntity, listFollowUpsForMeeting, matchCreatedRows, relinkFollowUp, reopenFollowUp, updateFollowUp,
} from "@/lib/db/follow-ups";
import { createNote } from "@/lib/db/notes";
import { FOLLOW_UP_VERIFY_ACCOUNTS as EXPECTED, loadFollowUpVerifyEnv } from "./follow-ups-env";

if (process.env.RUN_HOSTED_FOLLOW_UPS_VERIFY !== "1") {
  throw new Error("Refusing to run the hosted follow-up verification outside `npm run verify:hosted:follow-ups`.");
}

const env = loadFollowUpVerifyEnv(); // throws (naming variables only) before any request

const PREFIX = "FU-VERIFY";
const RUN = `${PREFIX} ${Date.now().toString(36)}`;

const newClient = (headers?: Record<string, string>): DbClient =>
  createClient<Database>(env.url, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    ...(headers ? { global: { headers } } : {}),
  });

const anon = newClient();
const owner = newClient();
const other = newClient();
let ownerId = "";
let otherId = "";
type Who = "owner" | "other";
const clientOf = (who: Who) => (who === "owner" ? owner : other);

// -----------------------------------------------------------------------------
// Tracking of every created row (exact ids) for cleanup
// -----------------------------------------------------------------------------

type TrackedTable = "follow_ups" | "notes" | "tasks" | "companies" | "people";
const tracked: { who: Who; table: TrackedTable; id: string }[] = [];
const track = (who: Who, table: TrackedTable, id: string) => {
  if (!tracked.some((t) => t.table === table && t.id === id)) tracked.push({ who, table, id });
};
/** Follow-up ids are generated before the request, so they are tracked before it is sent. */
const newId = (who: Who) => {
  const id = randomUUID();
  track(who, "follow_ups", id);
  return id;
};

/** OWNER's and OTHER's entries. */
const a = { company: "", person: "", task: "", meeting: "", plainNote: "", idem: "" };
const b = { person: "", company: "", meeting: "", followUp: "" };

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

async function signIn(client: DbClient, who: Who): Promise<string> {
  const password = who === "owner" ? env.ownerPassword : env.otherPassword;
  let result = await client.auth.signInWithPassword({ email: EXPECTED[who], password });
  for (const waitSeconds of [15, 30, 60]) {
    if (!result.error || !/rate limit/i.test(result.error.message)) break;
    console.log(`Auth rate limit reached; retrying sign-in for ${EXPECTED[who]} in ${waitSeconds}s…`);
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
    result = await client.auth.signInWithPassword({ email: EXPECTED[who], password });
  }
  const { data, error } = result;
  if (error || !data.user) throw new Error(`Sign-in failed for ${EXPECTED[who]} (${error?.code ?? "no user"}). Nothing was written.`);
  if (data.user.email?.toLowerCase() !== EXPECTED[who]) {
    await client.auth.signOut({ scope: "local" });
    throw new Error(`Signed-in ${who} account is not ${EXPECTED[who]}. Aborting before any write.`);
  }
  return data.user.id;
}

async function assertClockInSync(maxSkewSeconds = 60) {
  const response = await fetch(new URL("/auth/v1/health", env.url), { headers: { apikey: env.publishableKey } });
  const serverDate = response.headers.get("date");
  if (!serverDate) throw new Error("Could not read the server time. Aborting before any write.");
  const skew = Math.round((Date.now() - new Date(serverDate).getTime()) / 1000);
  if (Math.abs(skew) > maxSkewSeconds) {
    throw new Error(`Local clock differs from the server by ${skew} s (limit ±${maxSkewSeconds} s). Fix the clock and rerun. Nothing was created.`);
  }
}

/** Resolves to the DataError kind a call failed with, or "ok". */
async function outcome(promise: Promise<unknown>): Promise<DataErrorKind | "ok" | "thrown"> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof DataError ? error.kind : "thrown";
  }
}

async function expectKind(promise: Promise<unknown>, kind: DataErrorKind): Promise<DataError> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected DataError "${kind}", but the call succeeded`).toBeInstanceOf(DataError);
  expect((error as DataError).kind).toBe(kind);
  return error as DataError;
}

/** A raw Data API error: its code is one of `codes`, and the app classifies it as `kind`. */
function expectRaw(
  result: { error: PostgrestError | null; status: number },
  codes: string[],
  kind: DataErrorKind,
  label: string,
) {
  expect(result.error, `${label}: expected error ${codes.join(" or ")}, but the request succeeded`).not.toBeNull();
  expect(codes).toContain(result.error!.code);
  const mapped = fromPostgrestError(result.error!, result.status);
  expect(mapped.kind, `${label}: app classification`).toBe(kind);
  console.log(`OBSERVED ${label}: status ${result.status}, code ${result.error!.code}, app kind ${mapped.kind}`);
  return mapped;
}

const item = (who: Who, entity: { id: string; kind: "task" | "company" | "person" }, title: string, extra: Record<string, unknown> = {}) => ({
  id: newId(who), entity_id: entity.id, entity_kind: entity.kind, title: `${RUN} ${title}`, ...extra,
});

const byIds = async (client: DbClient, ids: string[]) =>
  ((await client.from("follow_ups").select("*").in("id", ids)).data ?? []) as FollowUpRow[];

// -----------------------------------------------------------------------------
// 0. Safety checks — before anything is written
// -----------------------------------------------------------------------------

beforeAll(async () => {
  console.log(`Target: the TEST project confirmed by CONFIRM_TEST_PROJECT. Run id: ${RUN}`);
  await assertClockInSync();
  ownerId = await signIn(owner, "owner");
  otherId = await signIn(other, "other");
  if (ownerId === otherId) throw new Error("OWNER and OTHER resolved to the same user. Aborting.");

  // The migration must be applied: table and function reachable (read-only probes).
  const table = await owner.from("follow_ups").select("id", { count: "exact", head: true });
  if (table.error) {
    throw new Error(`follow_ups is not reachable (${table.error.code}). Apply 20261130120000_follow_ups.sql to the TEST project first. Nothing was written.`);
  }
  const fn = await owner.rpc("create_follow_ups", { p_items: [] });
  if (fn.error?.code !== "22023") {
    throw new Error(`create_follow_ups() is not available as expected (${fn.error?.code ?? "no error"}). Apply the follow-up migration first. Nothing was written.`);
  }

  // The accounts must hold nothing but data of earlier verification runs.
  for (const who of ["owner", "other"] as const) {
    let leftovers = 0;
    for (const [tbl, column] of [["tasks", "name"], ["companies", "name"], ["people", "name"], ["follow_ups", "title"]] as const) {
      const foreign = await clientOf(who).from(tbl).select("id", { count: "exact", head: true }).not(column, "like", `${PREFIX}%`);
      if (foreign.error) throw new Error(`Pre-check of ${who} ${tbl} failed (${foreign.error.code}). Nothing was written.`);
      if (foreign.count) throw new Error(`${EXPECTED[who]} holds ${foreign.count} ${tbl} row(s) that are not verification data. Aborting before any write.`);
      const old = await clientOf(who).from(tbl).select("id", { count: "exact", head: true }).like(column, `${PREFIX}%`);
      leftovers += old.count ?? 0;
    }
    if (leftovers) console.log(`NOTE: ${EXPECTED[who]} holds ${leftovers} row(s) from earlier runs (listed only, not deleted).`);
  }
  console.log(`Accounts verified: OWNER = ${EXPECTED.owner}, OTHER = ${EXPECTED.other}.`);

  // Sample entries.
  const company = await createCompany(owner, { name: `${RUN} Larkspur Freight` });
  track("owner", "companies", (a.company = company.id));
  const person = await createPerson(owner, { name: `${RUN} Imogen Vale` });
  track("owner", "people", (a.person = person.id));
  const task = await createTask(owner, { name: `${RUN} Route optimisation` });
  track("owner", "tasks", (a.task = task.id));
  const idem = await createCompany(owner, { name: `${RUN} Idempotency checks` });
  track("owner", "companies", (a.idem = idem.id));
  a.meeting = (await createNote(owner, { entity_id: a.person, entity_kind: "person", kind: "meeting", topics: RUN })).id;
  track("owner", "notes", a.meeting);
  a.plainNote = (await createNote(owner, { entity_id: a.person, entity_kind: "person", body: RUN })).id;
  track("owner", "notes", a.plainNote);

  b.person = (await createPerson(other, { name: `${RUN} Ravi Castell` })).id;
  track("other", "people", b.person);
  b.company = (await createCompany(other, { name: `${RUN} Other Co` })).id;
  track("other", "companies", b.company);
  b.meeting = (await createNote(other, { entity_id: b.person, entity_kind: "person", kind: "meeting", topics: RUN })).id;
  track("other", "notes", b.meeting);
  b.followUp = (await createFollowUp(other, item("other", { id: b.person, kind: "person" }, "Other's follow-up"))).id;
});

// -----------------------------------------------------------------------------
// 1. Authenticated operations (OWNER) through the app's data-access layer
// -----------------------------------------------------------------------------

describe("1. authenticated operations", () => {
  const ids = { single: "", batch: [] as string[] };

  it("creates one follow-up; due date stays the same calendar date; open, owned by the session", async () => {
    const row = await createFollowUp(owner, item("owner", { id: a.company, kind: "company" }, "Send rate sheet", {
      description: "  Include the winter tariff  ", due_date: "2028-02-29",
    }));
    ids.single = row.id;
    expect(row).toMatchObject({
      owner_id: ownerId, entity_id: a.company, due_date: "2028-02-29", description: "Include the winter tariff",
      is_completed: false, completed_at: null, meeting_note_id: null,
    });
  });

  it("creates a batch atomically in request order, incl. a meeting of a different entry's person", async () => {
    const items = [
      item("owner", { id: a.person, kind: "person" }, "Thank Imogen", { meeting_note_id: a.meeting, meeting_person_id: a.person }),
      item("owner", { id: a.company, kind: "company" }, "Research Larkspur", { meeting_note_id: a.meeting, meeting_person_id: a.person }),
      item("owner", { id: a.task, kind: "task" }, "Draft the comparison", { due_date: "2027-01-15" }),
    ];
    const rows = await createFollowUps(owner, items);
    ids.batch = rows.map((r) => r.id);
    expect(ids.batch).toEqual(items.map((i) => i.id));
    expect(rows[1]).toMatchObject({ entity_id: a.company, meeting_note_id: a.meeting, meeting_person_id: a.person });
  });

  it("reads all, by entry and by meeting", async () => {
    const all = (await listFollowUps(owner)).map((r) => r.id);
    expect(all).toEqual(expect.arrayContaining([ids.single, ...ids.batch]));
    expect((await listFollowUpsForEntity(owner, a.company)).map((r) => r.id)).toEqual(expect.arrayContaining([ids.single, ids.batch[1]]));
    expect((await listFollowUpsForMeeting(owner, a.meeting)).map((r) => r.id).sort()).toEqual([ids.batch[0], ids.batch[1]].sort());
  });

  it("edits title, description and due date", async () => {
    const row = await updateFollowUp(owner, ids.single, { title: `${RUN} Send the rate sheet`, description: null, due_date: "2027-03-01" });
    expect(row).toMatchObject({ title: `${RUN} Send the rate sheet`, description: null, due_date: "2027-03-01" });
    expect(new Date(row.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(row.created_at).getTime());
  });

  it("re-links to another entry and keeps the originating meeting", async () => {
    const row = await relinkFollowUp(owner, ids.batch[1], { entity_id: a.task, entity_kind: "task" });
    expect(row).toMatchObject({ entity_id: a.task, entity_kind: "task", meeting_note_id: a.meeting, meeting_person_id: a.person });
  });

  it("completion time is set, kept and cleared by the database; forged values are ignored", async () => {
    const before = Date.now();
    const done = await completeFollowUp(owner, ids.single);
    const after = Date.now();
    expect(done.is_completed).toBe(true);
    const at = new Date(done.completed_at!).getTime();
    expect(at).toBeGreaterThan(before - 120_000);
    expect(at).toBeLessThan(after + 120_000);

    const again = await completeFollowUp(owner, ids.single);
    expect(again.completed_at).toBe(done.completed_at);
    const forged = await owner.from("follow_ups").update({ completed_at: "2001-01-01T00:00:00Z" } as never).eq("id", ids.single).select().single();
    expect(forged.error).toBeNull();
    expect((forged.data as FollowUpRow).completed_at).toBe(done.completed_at);

    const reopened = await reopenFollowUp(owner, ids.single);
    expect(reopened).toMatchObject({ is_completed: false, completed_at: null });
    const forgedOpen = await owner.from("follow_ups").update({ completed_at: "2001-01-01T00:00:00Z" } as never).eq("id", ids.single).select().single();
    expect((forgedOpen.data as FollowUpRow).completed_at).toBeNull();
  });

  it("deletes, and a second delete or edit of the deleted row is not_found", async () => {
    const victim = await createFollowUp(owner, item("owner", { id: a.task, kind: "task" }, "To be deleted"));
    await deleteFollowUp(owner, victim.id);
    expect(await byIds(owner, [victim.id])).toEqual([]);
    await expectKind(deleteFollowUp(owner, victim.id), "not_found");
    await expectKind(completeFollowUp(owner, victim.id), "not_found");
  });
});

// -----------------------------------------------------------------------------
// 2. Security
// -----------------------------------------------------------------------------

describe("2. security", () => {
  let ownersFollowUp = "";
  const ownersPayload = () => ({ id: ownersFollowUp, entity_id: a.company, entity_kind: "company", title: `${RUN} Owner only` });

  it("OTHER cannot read OWNER's follow-ups", async () => {
    ownersFollowUp = (await createFollowUp(owner, { ...item("owner", { id: a.company, kind: "company" }, "Owner only"), title: `${RUN} Owner only` })).id;
    expect(await byIds(other, [ownersFollowUp])).toEqual([]);
    const visible = await listFollowUps(other);
    expect(visible.every((r) => r.owner_id === otherId)).toBe(true);
    expect(visible.map((r) => r.id)).toContain(b.followUp);
    expect(await listFollowUpsForMeeting(other, a.meeting)).toEqual([]);
  });

  it("OTHER cannot modify or delete OWNER's follow-ups (0 rows; app reports not_found)", async () => {
    const upd = await other.from("follow_ups").update({ title: "hacked" }).eq("id", ownersFollowUp).select("id");
    const del = await other.from("follow_ups").delete().eq("id", ownersFollowUp).select("id");
    expect([upd.data, del.data]).toEqual([[], []]);
    await expectKind(updateFollowUp(other, ownersFollowUp, { title: "hacked" }), "not_found");
    await expectKind(completeFollowUp(other, ownersFollowUp), "not_found");
    await expectKind(deleteFollowUp(other, ownersFollowUp), "not_found");
    expect((await byIds(owner, [ownersFollowUp]))[0]).toMatchObject({ title: `${RUN} Owner only`, is_completed: false });
  });

  it("OTHER cannot create follow-ups linked to OWNER's entries, or re-link to them", async () => {
    const error = await expectKind(createFollowUp(other, item("other", { id: a.company, kind: "company" }, "Forged link")), "invalid");
    expect(error.fieldErrors).toHaveProperty("entity_id");
    const relink = await expectKind(relinkFollowUp(other, b.followUp, { entity_id: a.person, entity_kind: "person" }), "invalid");
    expect(relink.fieldErrors).toHaveProperty("entity_id");
  });

  it("OTHER cannot reference OWNER's meeting; nobody can use an ordinary note as a meeting", async () => {
    const meeting = await expectKind(
      createFollowUp(other, item("other", { id: b.person, kind: "person" }, "Forged meeting", { meeting_note_id: a.meeting, meeting_person_id: a.person })),
      "invalid",
    );
    expect(meeting.fieldErrors).toHaveProperty("meeting_note_id");
    const plain = await expectKind(
      createFollowUp(owner, item("owner", { id: a.company, kind: "company" }, "From a plain note", { meeting_note_id: a.plainNote, meeting_person_id: a.person })),
      "invalid",
    );
    expect(plain.fieldErrors).toHaveProperty("meeting_note_id");
  });

  it("OTHER sending OWNER's id with OWNER's exact payload is an id conflict, revealing no row", async () => {
    const result = await other.rpc("create_follow_ups", { p_items: [ownersPayload()] as never });
    expectRaw(result, ["23505"], "id_conflict", "cross-user id reuse");
    expect(result.data).toBeNull();
  });

  it("anonymous requests are refused", async () => {
    expectRaw(await anon.from("follow_ups").select("id").limit(1), ["42501"], "unauthorized", "anon select");
    expectRaw(
      await anon.from("follow_ups").insert({ id: newId("owner"), entity_id: a.company, entity_kind: "company", title: `${RUN} anon` }).select("id"),
      ["42501"], "unauthorized", "anon insert",
    );
    expectRaw(await anon.rpc("create_follow_ups", { p_items: [ownersPayload()] as never }), ["42501"], "unauthorized", "anon rpc");
  });

  it("an unusable token is refused and classified as an authentication failure, not a lost response", async () => {
    const forged = newClient({ Authorization: "Bearer not-a-valid-token" });
    const result = await forged.from("follow_ups").select("id").limit(1);
    expect(result.error, "a forged token was accepted").not.toBeNull();
    const kind = fromPostgrestError(result.error!, result.status).kind;
    console.log(`OBSERVED forged token: status ${result.status}, code ${result.error!.code || "(none)"}, app kind ${kind}`);
    expect(["unauthorized", "unknown"]).toContain(kind);
  });

  it("the RPC refuses ownership, completion and other database-managed fields", async () => {
    for (const field of ["owner_id", "is_completed", "completed_at", "created_at", "updated_at", "meeting_note_kind"]) {
      const value = field === "owner_id" ? otherId : field === "is_completed" ? true : field === "meeting_note_kind" ? "note" : "2001-01-01T00:00:00Z";
      const payload = { ...item("owner", { id: a.company, kind: "company" }, `Forged ${field}`), [field]: value };
      expectRaw(await owner.rpc("create_follow_ups", { p_items: [payload] as never }), ["22023"], "invalid", `rpc with ${field}`);
    }
  });

  it("the Data API refuses rows for another user and ownership transfer; forged completion times are ignored", async () => {
    const forOther = await owner.from("follow_ups")
      .insert({ id: newId("owner"), entity_id: a.company, entity_kind: "company", title: `${RUN} forged owner`, owner_id: otherId } as never)
      .select("id");
    expectRaw(forOther, ["42501"], "unauthorized", "insert with another owner_id");

    const direct = await owner.from("follow_ups")
      .insert({ id: newId("owner"), entity_id: a.company, entity_kind: "company", title: `${RUN} direct insert`, is_completed: true, completed_at: "2001-01-01T00:00:00Z" } as never)
      .select().single();
    expect(direct.error).toBeNull();
    expect(new Date((direct.data as FollowUpRow).completed_at!).getUTCFullYear()).toBeGreaterThan(2001);

    const transfer = await owner.from("follow_ups").update({ owner_id: otherId } as never).eq("id", ownersFollowUp).select("id");
    expect(transfer.error, "ownership transfer was accepted").not.toBeNull();
    expect(["42501", "23503"]).toContain(transfer.error!.code);
    expect((await byIds(owner, [ownersFollowUp]))[0].owner_id).toBe(ownerId);
  });
});

// -----------------------------------------------------------------------------
// 3. Idempotency and concurrency
// -----------------------------------------------------------------------------

describe("3. idempotency and concurrency", () => {
  const idem = () => ({ id: a.idem, kind: "company" as const });
  const countIdem = async () => (await listFollowUpsForEntity(owner, a.idem)).length;

  it("sequential identical retries return the same rows and create no copies", async () => {
    const items = [item("owner", idem(), "Seq 1"), item("owner", idem(), "Seq 2")];
    const first = await createFollowUps(owner, items);
    const before = await countIdem();
    const second = await createFollowUps(owner, items);
    const third = await createFollowUps(owner, items);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(await countIdem()).toBe(before);
  });

  it("concurrent identical requests end with exactly one row per id; failed ones are safe to retry", async () => {
    const items = [item("owner", idem(), "Concurrent A"), item("owner", idem(), "Concurrent B")];
    const before = await countIdem();
    const results = await Promise.all(Array.from({ length: 6 }, () => outcome(createFollowUps(owner, items))));
    console.log(`OBSERVED 6 concurrent identical batches: ${results.join(", ")}`);
    for (const r of results) expect(["ok", "retryable"]).toContain(r);
    for (let i = 0; i < results.filter((r) => r !== "ok").length; i++) {
      expect(await outcome(createFollowUps(owner, items))).toBe("ok"); // the unchanged retry succeeds
    }
    expect(await countIdem()).toBe(before + 2);
    expect((await byIds(owner, items.map((x) => x.id))).length).toBe(2);
  });

  it("concurrent conflicting payloads with one id: one wins, the other is an id conflict", async () => {
    const id = newId("owner");
    const x = { id, entity_id: a.idem, entity_kind: "company", title: `${RUN} Version X` };
    const y = { ...x, title: `${RUN} Version Y` };
    const results = await Promise.all([outcome(createFollowUp(owner, x)), outcome(createFollowUp(owner, y))]);
    console.log(`OBSERVED conflicting concurrent creates: ${results.join(", ")}`);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    for (const r of results.filter((r) => r !== "ok")) expect(["id_conflict", "retryable"]).toContain(r);
    const stored = await byIds(owner, [id]);
    expect(stored).toHaveLength(1);
    const loser = results[0] === "ok" ? y : x;
    expect(await outcome(createFollowUp(owner, loser))).toBe("id_conflict"); // the retry of the loser stays a conflict
  });

  it("a batch retry with an added item creates only the new item", async () => {
    const first = item("owner", idem(), "Partial 1");
    await createFollowUps(owner, [first]);
    const before = await countIdem();
    const added = item("owner", idem(), "Partial 2");
    const rows = await createFollowUps(owner, [first, added]);
    expect(rows.map((r) => r.id)).toEqual([first.id, added.id]);
    expect(await countIdem()).toBe(before + 1);
  });

  it("a batch with one invalid item creates nothing; the unchanged valid item can then be created", async () => {
    const good = item("owner", idem(), "Atomic good");
    const bad = item("owner", { id: randomUUID(), kind: "company" }, "Atomic bad");
    const before = await countIdem();
    await expectKind(createFollowUps(owner, [good, bad]), "invalid");
    expect(await byIds(owner, [good.id])).toEqual([]);
    expect(await countIdem()).toBe(before);
    expect((await createFollowUp(owner, good)).id).toBe(good.id);
  });

  it("retry after the record changed: completed → the current row; edited → id conflict, row unchanged", async () => {
    const original = item("owner", idem(), "Changed later");
    const created = await createFollowUp(owner, original);
    const completed = await completeFollowUp(owner, created.id);
    expect(await createFollowUp(owner, original)).toEqual(completed);
    await updateFollowUp(owner, created.id, { title: `${RUN} Changed later (edited)` });
    await expectKind(createFollowUp(owner, original), "id_conflict");
    expect((await byIds(owner, [created.id]))[0].title).toBe(`${RUN} Changed later (edited)`);
  });
});

// -----------------------------------------------------------------------------
// 4. Data API contract
// -----------------------------------------------------------------------------

describe("4. Data API contract", () => {
  const COLUMNS = [
    "id", "owner_id", "entity_id", "entity_kind", "title", "description", "due_date", "is_completed", "completed_at",
    "meeting_note_id", "meeting_person_id", "meeting_note_kind", "created_at", "updated_at",
  ].sort();

  it("the RPC returns an array of full rows; the app matches them by id", async () => {
    const items = [1, 2, 3].map((n) => ({ ...item("owner", { id: a.company, kind: "company" }, `Contract ${n}`), description: null, due_date: "2027-06-30", meeting_note_id: null, meeting_person_id: null }));
    const result = await owner.rpc("create_follow_ups", { p_items: items });
    expect(result.error).toBeNull();
    expect(Array.isArray(result.data)).toBe(true);
    const data = result.data as unknown as Record<string, unknown>[];
    expect(data).toHaveLength(3);
    for (const row of data) expect(Object.keys(row).sort()).toEqual(COLUMNS);
    expect(data.map((r) => r.due_date)).toEqual(["2027-06-30", "2027-06-30", "2027-06-30"]);
    const inOrder = data.map((r) => r.id).join() === items.map((i) => i.id).join();
    console.log(`OBSERVED RPC status ${result.status}; result in request order: ${inOrder}`);
    expect(matchCreatedRows(items, data).map((r) => r.id)).toEqual(items.map((i) => i.id));
  });

  it("error payloads through PostgREST are classified as the app expects", async () => {
    const base = { entity_id: a.company, entity_kind: "company" };
    const existing = await createFollowUp(owner, item("owner", { id: a.company, kind: "company" }, "Conflict probe"));
    const conflict = await owner.rpc("create_follow_ups", {
      p_items: [{ id: existing.id, ...base, title: `${RUN} Conflict probe (changed)` }] as never,
    });
    expectRaw(conflict, ["23505"], "id_conflict", "id conflict");
    const entityFk = await owner.rpc("create_follow_ups", { p_items: [{ id: newId("owner"), entity_id: b.company, entity_kind: "company", title: `${RUN} x` }] as never });
    expect(expectRaw(entityFk, ["23503"], "invalid", "foreign entry").fieldErrors).toHaveProperty("entity_id");
    const meetingFk = await owner.rpc("create_follow_ups", { p_items: [{ id: newId("owner"), ...base, title: `${RUN} x`, meeting_note_id: b.meeting, meeting_person_id: b.person }] as never });
    expect(expectRaw(meetingFk, ["23503"], "invalid", "foreign meeting").fieldErrors).toHaveProperty("meeting_note_id");
    const check = await owner.rpc("create_follow_ups", { p_items: [{ id: newId("owner"), ...base, title: `${RUN} x`, due_date: "2100-01-01" }] as never });
    expect(expectRaw(check, ["23514"], "invalid", "due date check").fieldErrors).toHaveProperty("due_date");
    const badDate = await owner.rpc("create_follow_ups", { p_items: [{ id: newId("owner"), ...base, title: `${RUN} x`, due_date: "2027-02-29" }] as never });
    expectRaw(badDate, ["22008", "22007"], "invalid", "impossible date");
    const tooMany = await owner.rpc("create_follow_ups", {
      p_items: Array.from({ length: 51 }, () => ({ id: newId("owner"), ...base, title: `${RUN} x` })) as never,
    });
    expectRaw(tooMany, ["22023"], "invalid", "51 items");
    const missing = await owner.from("follow_ups").update({ title: `${RUN} x` }).eq("id", randomUUID()).select().single();
    expectRaw(missing, ["PGRST116"], "not_found", "update of a missing row");
  });
});

// -----------------------------------------------------------------------------
// 5. Batch read for reconciliation (findFollowUpsByIds; Phase 6.5)
// -----------------------------------------------------------------------------

describe("5. batch read (findFollowUpsByIds)", () => {
  const own: FollowUpRow[] = [];

  it("returns several requested follow-ups in request order, with their full stored content", async () => {
    const items = [
      item("owner", { id: a.person, kind: "person" }, "Batch read 1", { meeting_note_id: a.meeting, meeting_person_id: a.person }),
      item("owner", { id: a.company, kind: "company" }, "Batch read 2", { meeting_note_id: a.meeting, meeting_person_id: a.person, due_date: "2027-04-01" }),
      item("owner", { id: a.task, kind: "task" }, "Batch read 3", { description: "Synthetic description" }),
    ];
    own.push(...(await createFollowUps(owner, items)));
    const requested = [items[2].id, items[0].id, items[1].id];
    const found = await findFollowUpsByIds(owner, requested);
    expect(found.map((r) => r.id)).toEqual(requested);
    expect(found).toEqual([own[2], own[0], own[1]]);
    console.log(`OBSERVED batch read of ${requested.length} ids: ${found.length} rows`);
  });

  it("missing ids are simply absent; only missing ids give a successful empty list", async () => {
    const missing = [newId("owner"), newId("owner")]; // generated, never created
    const found = await findFollowUpsByIds(owner, [own[0].id, missing[0], own[1].id, missing[1]]);
    expect(found.map((r) => r.id)).toEqual([own[0].id, own[1].id]);
    expect(await findFollowUpsByIds(owner, missing)).toEqual([]);
  });

  it("mixed accessible and inaccessible ids: each user gets only their own rows", async () => {
    const mixed = [own[0].id, b.followUp, own[1].id];
    expect((await findFollowUpsByIds(owner, mixed)).map((r) => r.id)).toEqual([own[0].id, own[1].id]);
    expect((await findFollowUpsByIds(other, mixed)).map((r) => r.id)).toEqual([b.followUp]);
  });

  it("cross-user isolation: OTHER asking for OWNER's ids gets an empty list, also through the raw Data API", async () => {
    const ids = own.map((r) => r.id);
    expect(await findFollowUpsByIds(other, ids)).toEqual([]);
    const raw = await other.from("follow_ups").select("*").in("id", ids);
    expect(raw.error).toBeNull();
    expect(raw.data).toEqual([]);
    // The rows are untouched for their owner.
    expect((await findFollowUpsByIds(owner, ids)).map((r) => r.title)).toEqual(own.map((r) => r.title));
  });

  it("requires authentication: anonymous and forged-token reads are refused, not answered with an empty list", async () => {
    await expectKind(findFollowUpsByIds(anon, [own[0].id]), "unauthorized");
    const forged = newClient({ Authorization: "Bearer not-a-valid-token" });
    const kind = await outcome(findFollowUpsByIds(forged, [own[0].id]));
    console.log(`OBSERVED forged-token batch read: app kind ${kind}`);
    expect(["unauthorized", "unknown"]).toContain(kind);
  });

  it("refuses invalid input before any request (empty, over 50, repeated ids)", async () => {
    await expectKind(findFollowUpsByIds(owner, []), "validation");
    await expectKind(findFollowUpsByIds(owner, Array.from({ length: 51 }, () => randomUUID())), "validation");
    await expectKind(findFollowUpsByIds(owner, [own[0].id, own[0].id.toUpperCase()]), "validation");
  });
});

// -----------------------------------------------------------------------------
// Cleanup: delete exactly the tracked rows, follow-ups first, then verify.
// -----------------------------------------------------------------------------

const DELETE_ORDER: TrackedTable[] = ["follow_ups", "notes", "tasks", "people", "companies"];

afterAll(async () => {
  const problems: string[] = [];
  if (!ownerId || !otherId) {
    await owner.auth.signOut({ scope: "local" });
    await other.auth.signOut({ scope: "local" });
    console.log("CLEANUP: run aborted during the safety checks; nothing was created.");
    return;
  }

  const ordered = [...tracked].sort((x, y) => DELETE_ORDER.indexOf(x.table) - DELETE_ORDER.indexOf(y.table));
  let deleted = 0;
  let neverCreatedOrGone = 0;
  for (const row of ordered) {
    const { data, error } = await clientOf(row.who).from(row.table).delete().eq("id", row.id).select("id");
    if (error) problems.push(`delete ${row.who} ${row.table} ${row.id}: ${error.code}`);
    else if ((data ?? []).length === 1) deleted++;
    else if ((data ?? []).length === 0) neverCreatedOrGone++;
    else problems.push(`delete ${row.who} ${row.table} ${row.id}: affected ${(data ?? []).length} rows`);
  }

  let remaining = 0;
  for (const row of tracked) {
    for (const who of ["owner", "other"] as const) {
      const { data, error } = await clientOf(who).from(row.table).select("id").eq("id", row.id);
      if (error) problems.push(`verify ${row.table} as ${who}: ${error.code}`);
      else remaining += (data ?? []).length;
    }
  }
  if (remaining > 0) problems.push(`${remaining} tracked row(s) still exist after cleanup`);

  for (const who of ["owner", "other"] as const) {
    for (const [tbl, column] of [["tasks", "name"], ["companies", "name"], ["people", "name"], ["follow_ups", "title"]] as const) {
      const { count, error } = await clientOf(who).from(tbl).select("id", { count: "exact", head: true }).like(column, `${RUN}%`);
      if (error) problems.push(`residue check ${who} ${tbl}: ${error.code}`);
      else if (count) problems.push(`${who} ${tbl}: ${count} untracked row(s) of this run remain — not deleted automatically`);
    }
  }

  await owner.auth.signOut({ scope: "local" });
  await other.auth.signOut({ scope: "local" });

  const report = `Tracked ids: ${tracked.length}; deleted: ${deleted}; not present (never created or already gone): ${neverCreatedOrGone}.`;
  const accounts = `The temporary accounts ${EXPECTED.owner} and ${EXPECTED.other} were NOT deleted; delete them in the Dashboard when done.`;
  if (problems.length > 0) {
    console.error(`CLEANUP INCOMPLETE\n${report}\n${problems.join("\n")}\n${accounts}`);
    throw new Error(`Cleanup incomplete:\n${problems.join("\n")}`);
  }
  console.log(`CLEANUP COMPLETE\n${report}\nAll tracked rows verified gone; no residue for run "${RUN}". Sessions signed out.\n${accounts}`);
});
