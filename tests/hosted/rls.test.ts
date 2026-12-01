/**
 * HOSTED Supabase Auth + RLS verification.
 *
 * Uses the real Data API with the publishable key and real sessions of two
 * dedicated TEMPORARY accounts:
 *   OWNER = rls-verify-owner@example.invalid
 *   OTHER = rls-verify-other@example.invalid
 * The run aborts before any write if the configured or signed-in accounts
 * are not exactly these.
 *
 * Every row it creates is named "RLS-VERIFY <run id> …" and its id is
 * tracked. Cleanup (afterAll, runs even when tests fail) deletes exactly the
 * tracked ids, one row per request, then confirms they are gone. No bulk or
 * prefix deletes. Auth accounts are never deleted by this test.
 *
 * Output: test names, counts and error codes only — never credentials,
 * tokens or row contents.
 *
 * Run with: npm run verify:hosted   (see docs/HOSTED_RLS_TESTING.md)
 */

import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, TableName } from "@/lib/db/database.types";
import type { DbClient } from "@/lib/db/client";
import { DataError } from "@/lib/db/errors";
import {
  createCompany, createPerson, createTask, deleteTask, deleteTaskSubtree, getPerson, getTask,
  updateTask,
} from "@/lib/db/entries";
import { createNote } from "@/lib/db/notes";
import {
  createRelationship, createRelationshipType, deleteRelationshipType,
  listRelationshipsForEntity, listRelationshipTypes,
} from "@/lib/db/relationships";
import { addTagToEntity, createTag } from "@/lib/db/tags";
import { saveNodePositions } from "@/lib/db/positions";
import { requireSupabaseEnv } from "@/lib/env";

if (process.env.RUN_HOSTED_VERIFY !== "1") {
  throw new Error("Refusing to run hosted verification outside `npm run verify:hosted`.");
}

const EXPECTED = {
  owner: "rls-verify-owner@example.invalid",
  other: "rls-verify-other@example.invalid",
} as const;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set in .env.local (see docs/HOSTED_RLS_TESTING.md)`);
  return value;
}

const PREFIX = "RLS-VERIFY";
const RUN = `${PREFIX} ${Date.now().toString(36)}`;
const env = requireSupabaseEnv();

const newClient = (): DbClient =>
  createClient<Database>(env.url, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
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

type Tracked =
  | { who: Who; table: Exclude<TableName, "entity_tags" | "node_positions" | "entities">; id: string }
  | { who: Who; table: "entity_tags"; entityId: string; tagId: string }
  | { who: Who; table: "node_positions"; entityId: string };

const tracked: Tracked[] = [];
const track = (t: Tracked) => tracked.push(t);

/** Named handles for the rows used across tests. */
const a = {
  root: "", child: "", company: "", ada: "", bob: "", adaMeeting: "", bobMeeting: "",
  tag: "", customType: "", relRecommended: "", relCustom: "",
};
const b = { person: "", company: "", task: "" };

/** If an insert that should have been refused succeeded, track what it created. */
function trackUnexpected(who: Who, table: "tasks" | "tags" | "relationships", data: { id: string }[] | null) {
  for (const row of data ?? []) track({ who, table, id: row.id });
}

const ALL_TABLES: TableName[] = [
  "entities", "tasks", "companies", "people", "notes", "relationship_types",
  "relationships", "tags", "entity_tags", "node_positions",
];

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

async function signIn(client: DbClient, who: Who): Promise<string> {
  const emailVar = who === "owner" ? "VERIFY_OWNER_EMAIL" : "VERIFY_OTHER_EMAIL";
  const passwordVar = who === "owner" ? "VERIFY_OWNER_PASSWORD" : "VERIFY_OTHER_PASSWORD";
  // Supabase Auth throttles sign-ins; wait and retry only on a rate-limit response.
  let result = await client.auth.signInWithPassword({ email: required(emailVar), password: required(passwordVar) });
  for (const waitSeconds of [15, 30, 60]) {
    if (!result.error || !/rate limit/i.test(result.error.message)) break;
    console.log(`Auth rate limit reached; retrying sign-in for ${EXPECTED[who]} in ${waitSeconds}s…`);
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
    result = await client.auth.signInWithPassword({ email: required(emailVar), password: required(passwordVar) });
  }
  const { data, error } = result;
  if (error || !data.user) {
    throw new Error(`Sign-in failed for ${EXPECTED[who]}: ${error?.message ?? "no user returned"}`);
  }
  if (data.user.email?.toLowerCase() !== EXPECTED[who]) {
    await client.auth.signOut();
    throw new Error(`Signed-in ${who} account is not ${EXPECTED[who]}. Aborting before any write.`);
  }
  return data.user.id;
}

async function expectDataError(promise: Promise<unknown>, kind: DataError["kind"]) {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected DataError "${kind}", but the call succeeded`).toBeInstanceOf(DataError);
  expect((error as DataError).kind).toBe(kind);
  return error as DataError;
}

function expectPgError(result: { error: { code: string } | null }, codes: string[]) {
  expect(result.error, `expected error ${codes.join(" or ")}, but the request succeeded`).not.toBeNull();
  expect(codes).toContain(result.error!.code);
}

// -----------------------------------------------------------------------------
// 0. Account safety check — before anything is written
// -----------------------------------------------------------------------------

/**
 * supabase-js judges token expiry by the LOCAL clock. A skewed clock makes it
 * refresh before almost every request, hit the Auth rate limit and drop the
 * session (which broke cleanup once). Abort before any write if skewed.
 */
async function assertClockInSync(maxSkewSeconds = 60) {
  const response = await fetch(new URL("/auth/v1/health", env.url), { headers: { apikey: env.publishableKey } });
  const serverDate = response.headers.get("date");
  if (!serverDate) throw new Error("Could not read the server time. Aborting before any write.");
  const skew = Math.round((Date.now() - new Date(serverDate).getTime()) / 1000);
  if (Math.abs(skew) > maxSkewSeconds) {
    throw new Error(
      `Local clock differs from the Supabase server by ${skew} s (limit ±${maxSkewSeconds} s). ` +
        "Sessions would expire early and cleanup could fail. Fix the system clock, then rerun. Nothing was created.",
    );
  }
}

beforeAll(async () => {
  await assertClockInSync();
  for (const who of ["owner", "other"] as const) {
    const configured = required(who === "owner" ? "VERIFY_OWNER_EMAIL" : "VERIFY_OTHER_EMAIL").trim().toLowerCase();
    if (configured !== EXPECTED[who]) {
      throw new Error(`VERIFY_${who.toUpperCase()}_EMAIL must be ${EXPECTED[who]}. Aborting before any request.`);
    }
  }
  ownerId = await signIn(owner, "owner");
  otherId = await signIn(other, "other");
  if (ownerId === otherId) throw new Error("OWNER and OTHER resolved to the same user. Aborting.");
  console.log(`Accounts verified: OWNER = ${EXPECTED.owner}, OTHER = ${EXPECTED.other}. Run id: ${RUN}`);
});

// -----------------------------------------------------------------------------
// 1. Anonymous access
// -----------------------------------------------------------------------------

describe("1. anonymous access (publishable key, no session)", () => {
  it.each(ALL_TABLES)("cannot read %s", async (table) => {
    expectPgError(await anon.from(table).select("*").limit(1), ["42501"]);
  });

  it("cannot insert", async () => {
    const task = await anon.from("tasks").insert({ name: `${RUN} anon` }).select("id");
    const tag = await anon.from("tags").insert({ name: `${RUN} anon` }).select("id");
    expectPgError(task, ["42501"]);
    expectPgError(tag, ["42501"]);
  });

  it("cannot call the task delete functions", async () => {
    const id = "00000000-0000-0000-0000-000000000000";
    expectPgError(await anon.rpc("delete_task_subtree", { p_task_id: id }), ["42501"]);
    expectPgError(await anon.rpc("delete_task_keep_children", { p_task_id: id }), ["42501"]);
  });
});

// -----------------------------------------------------------------------------
// 2. Authenticated CRUD (OWNER)
// -----------------------------------------------------------------------------

describe("2. authenticated CRUD (OWNER test account)", () => {
  it("sees the 7 built-in relationship types", async () => {
    const types = await listRelationshipTypes(owner);
    expect(types.filter((t) => t.owner_id === null)).toHaveLength(7);
  });

  it("creates every kind of record, owned by itself", async () => {
    const root = await createTask(owner, { name: `${RUN} root task` });
    track({ who: "owner", table: "tasks", id: (a.root = root.id) });
    const child = await createTask(owner, { name: `${RUN} child task`, parent_id: root.id });
    track({ who: "owner", table: "tasks", id: (a.child = child.id) });
    const company = await createCompany(owner, { name: `${RUN} company`, website: "https://example.invalid" });
    track({ who: "owner", table: "companies", id: (a.company = company.id) });
    const ada = await createPerson(owner, { name: `${RUN} Ada`, contact_status: "met" });
    track({ who: "owner", table: "people", id: (a.ada = ada.id) });
    const bob = await createPerson(owner, { name: `${RUN} Bob` });
    track({ who: "owner", table: "people", id: (a.bob = bob.id) });

    a.adaMeeting = (await createNote(owner, { entity_id: ada.id, entity_kind: "person", kind: "meeting", topics: RUN })).id;
    track({ who: "owner", table: "notes", id: a.adaMeeting });
    a.bobMeeting = (await createNote(owner, { entity_id: bob.id, entity_kind: "person", kind: "meeting", topics: RUN })).id;
    track({ who: "owner", table: "notes", id: a.bobMeeting });

    a.tag = (await createTag(owner, `${RUN} tag`)).id;
    track({ who: "owner", table: "tags", id: a.tag });
    await addTagToEntity(owner, { id: company.id, kind: "company" }, a.tag);
    track({ who: "owner", table: "entity_tags", entityId: company.id, tagId: a.tag });

    a.customType = (await createRelationshipType(owner, {
      name: `${RUN} type`, is_directed: true, source_kind: "person", target_kind: "person",
    })).id;
    track({ who: "owner", table: "relationship_types", id: a.customType });

    const recommended = (await listRelationshipTypes(owner)).find((t) => t.key === "recommended")!.id;
    a.relRecommended = (await createRelationship(owner, {
      source_id: ada.id, source_kind: "person", target_id: bob.id, target_kind: "person",
      type_id: recommended, source_note_id: a.adaMeeting,
    })).id;
    track({ who: "owner", table: "relationships", id: a.relRecommended });
    a.relCustom = (await createRelationship(owner, {
      source_id: ada.id, source_kind: "person", target_id: bob.id, target_kind: "person", type_id: a.customType,
    })).id;
    track({ who: "owner", table: "relationships", id: a.relCustom });

    await saveNodePositions(owner, [{ entity_id: root.id, entity_kind: "task", x: 1, y: 2 }]);
    track({ who: "owner", table: "node_positions", entityId: root.id });

    for (const row of [root, child, company, ada, bob]) expect(row.owner_id).toBe(ownerId);
  });

  it("reads and updates its own data", async () => {
    expect((await getTask(owner, a.child)).parent_id).toBe(a.root);
    expect(await listRelationshipsForEntity(owner, a.ada)).toHaveLength(2);
    const renamed = await updateTask(owner, a.root, { name: `${RUN} root task (renamed)` });
    expect(new Date(renamed.updated_at).getTime()).toBeGreaterThan(new Date(renamed.created_at).getTime());
  });

  it("gets the database rules through the API, as app-level error kinds", async () => {
    const cycle = await expectDataError(updateTask(owner, a.root, { parent_id: a.child }), "invalid");
    expect(cycle.message).toMatch(/cycle/i);
    await expectDataError(deleteTask(owner, a.root), "has_children");
    await expectDataError(deleteRelationshipType(owner, a.customType), "in_use");
    const wrongMeeting = await expectDataError(
      createRelationship(owner, {
        source_id: a.ada, source_kind: "person", target_id: a.bob, target_kind: "person",
        custom_label: `${RUN} x`, source_note_id: a.bobMeeting,
      }),
      "invalid",
    );
    expect(wrongMeeting.fieldErrors).toHaveProperty("source_note_id");
  });

  it("cannot write the entities registry directly", async () => {
    expectPgError(await owner.from("entities").insert({} as never), ["42501"]);
  });
});

// -----------------------------------------------------------------------------
// 3. Cross-user read isolation (OTHER)
// -----------------------------------------------------------------------------

describe("3. cross-user read isolation (OTHER test account)", () => {
  it("creates its own rows", async () => {
    b.person = (await createPerson(other, { name: `${RUN} other person` })).id;
    track({ who: "other", table: "people", id: b.person });
    b.company = (await createCompany(other, { name: `${RUN} other company` })).id;
    track({ who: "other", table: "companies", id: b.company });
    b.task = (await createTask(other, { name: `${RUN} other task` })).id;
    track({ who: "other", table: "tasks", id: b.task });
  });

  it.each(ALL_TABLES.filter((t) => t !== "relationship_types"))("sees only its own rows in %s", async (table) => {
    const { data, error } = await other.from(table).select("owner_id");
    expect(error).toBeNull();
    const foreign = (data as { owner_id: string }[]).filter((r) => r.owner_id !== otherId).length;
    expect(foreign, "rows owned by another user were visible").toBe(0);
  });

  it("sees built-in relationship types but not the owner's custom type", async () => {
    const types = await listRelationshipTypes(other);
    expect(types.filter((t) => t.owner_id === null)).toHaveLength(7);
    expect(types.some((t) => t.id === a.customType)).toBe(false);
  });

  it("cannot find the owner's rows by id", async () => {
    await expectDataError(getTask(other, a.root), "not_found");
    await expectDataError(getPerson(other, a.ada), "not_found");
    const notes = await other.from("notes").select("id").in("id", [a.adaMeeting, a.bobMeeting]);
    const rels = await other.from("relationships").select("id").in("id", [a.relRecommended, a.relCustom]);
    expect([notes.data, rels.data]).toEqual([[], []]);
  });
});

// -----------------------------------------------------------------------------
// 4. Cross-user update/delete restrictions
// -----------------------------------------------------------------------------

describe("4. cross-user update and delete restrictions", () => {
  it("cannot update the owner's rows (0 rows affected, data unchanged)", async () => {
    const task = await other.from("tasks").update({ name: "hacked" }).eq("id", a.root).select("id");
    const note = await other.from("notes").update({ topics: "hacked" }).eq("id", a.adaMeeting).select("id");
    const rel = await other.from("relationships").update({ description: "hacked" }).eq("id", a.relRecommended).select("id");
    const tag = await other.from("tags").update({ name: "hacked" }).eq("id", a.tag).select("id");
    expect([task.data, note.data, rel.data, tag.data]).toEqual([[], [], [], []]);
    expect((await getTask(owner, a.root)).name).toBe(`${RUN} root task (renamed)`);
  });

  it("cannot delete the owner's rows (0 rows affected, data still there)", async () => {
    const person = await other.from("people").delete().eq("id", a.ada).select("id");
    const rel = await other.from("relationships").delete().eq("id", a.relRecommended).select("id");
    const tag = await other.from("tags").delete().eq("id", a.tag).select("id");
    const type = await other.from("relationship_types").delete().eq("id", a.customType).select("id");
    expect([person.data, rel.data, tag.data, type.data]).toEqual([[], [], [], []]);
    expect((await getPerson(owner, a.ada)).id).toBe(a.ada);
    expect(await listRelationshipsForEntity(owner, a.ada)).toHaveLength(2);
  });

  it("cannot delete the owner's tasks through the delete functions", async () => {
    await expectDataError(deleteTaskSubtree(other, a.root), "not_found");
    expectPgError(await other.rpc("delete_task_keep_children", { p_task_id: a.root }), ["P0002"]);
    expect((await getTask(owner, a.child)).parent_id).toBe(a.root);
  });

  it("cannot modify built-in relationship types", async () => {
    const result = await other.from("relationship_types").update({ name: "hacked" }).is("owner_id", null).select("id");
    expect(result.data ?? []).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// 5. Unauthorized relationships
// -----------------------------------------------------------------------------

describe("5. unauthorized relationships and links", () => {
  it("cannot relate its entries to the owner's entries", async () => {
    const result = await other.from("relationships").insert({
      source_id: b.person, source_kind: "person", target_id: a.root, target_kind: "task", custom_label: `${RUN} x`,
    }).select("id");
    trackUnexpected("other", "relationships", result.data);
    expectPgError(result, ["23503"]);
  });

  it("cannot create a subtask under the owner's task", async () => {
    const result = await other.from("tasks").insert({ name: `${RUN} forged child`, parent_id: a.root }).select("id");
    trackUnexpected("other", "tasks", result.data);
    expectPgError(result, ["23503"]);
  });

  it("cannot use the owner's tag", async () => {
    const result = await other.from("entity_tags")
      .insert({ entity_id: b.company, entity_kind: "company", tag_id: a.tag }).select("entity_id");
    if (result.data?.length) track({ who: "other", table: "entity_tags", entityId: b.company, tagId: a.tag });
    expectPgError(result, ["23503"]);
  });

  it("cannot reference the owner's meeting note", async () => {
    const result = await other.from("relationships").insert({
      source_id: b.person, source_kind: "person", target_id: b.company, target_kind: "company",
      custom_label: `${RUN} x`, source_note_id: a.adaMeeting,
    }).select("id");
    trackUnexpected("other", "relationships", result.data);
    expectPgError(result, ["23503"]);
  });

  it("cannot save a node position for the owner's entry", async () => {
    // a.company has no position yet, so this isolates the ownership check
    // (an entry that already has a position would fail earlier on its primary key).
    const result = await other.from("node_positions")
      .insert({ entity_id: a.company, entity_kind: "company", x: 0, y: 0 }).select("entity_id");
    if (result.data?.length) track({ who: "other", table: "node_positions", entityId: a.company });
    expectPgError(result, ["23503"]);
  });

  it("cannot overwrite the owner's existing node position via upsert", async () => {
    const result = await other.from("node_positions")
      .upsert({ entity_id: a.root, entity_kind: "task", x: 999, y: 999 }, { onConflict: "entity_id" })
      .select("entity_id");
    expectPgError(result, ["42501", "23503"]);
    const { data } = await owner.from("node_positions").select("x, y").eq("entity_id", a.root).single();
    expect(data).toEqual({ x: 1, y: 2 });
  });
});

// -----------------------------------------------------------------------------
// 6. Ownership enforcement
// -----------------------------------------------------------------------------

describe("6. ownership enforcement", () => {
  it("cannot create rows on behalf of another user", async () => {
    const task = await other.from("tasks").insert({ name: `${RUN} forged`, owner_id: ownerId }).select("id");
    trackUnexpected("owner", "tasks", task.data);
    const tag = await other.from("tags").insert({ name: `${RUN} forged`, owner_id: ownerId }).select("id");
    trackUnexpected("owner", "tags", tag.data);
    expectPgError(task, ["42501"]);
    expectPgError(tag, ["42501"]);
  });

  it("cannot transfer its own rows to another user", async () => {
    expectPgError(
      await other.from("tasks").update({ owner_id: ownerId } as never).eq("id", b.task),
      ["42501", "23503"],
    );
    expect((await getTask(other, b.task)).owner_id).toBe(otherId);
  });

  it("owner_id is set from the session, not the client", async () => {
    expect((await getTask(other, b.task)).owner_id).toBe(otherId);
    expect((await getTask(owner, a.root)).owner_id).toBe(ownerId);
  });
});

// -----------------------------------------------------------------------------
// 7. Sign-out behavior
// -----------------------------------------------------------------------------

describe("7. sign-out", () => {
  it("a signed-out client loses access and its refresh token is revoked", async () => {
    const temp = newClient();
    await signIn(temp, "other");
    expect((await temp.from("tasks").select("id").limit(1)).error).toBeNull();

    // Kept in memory only; never printed.
    const refreshToken = (await temp.auth.getSession()).data.session?.refresh_token;
    expect(refreshToken).toBeTruthy();

    // "local" revokes only this session, leaving the main OTHER session intact.
    const { error: signOutError } = await temp.auth.signOut({ scope: "local" });
    expect(signOutError).toBeNull();
    expect((await temp.auth.getSession()).data.session).toBeNull();
    expectPgError(await temp.from("tasks").select("id").limit(1), ["42501"]);

    const refreshed = await newClient().auth.refreshSession({ refresh_token: refreshToken! });
    expect(refreshed.error, "revoked refresh token was accepted").not.toBeNull();
    expect(refreshed.data.session).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Cleanup: delete exactly the tracked rows, children first, then verify.
// -----------------------------------------------------------------------------

const DELETE_ORDER: Tracked["table"][] = [
  "relationships", "entity_tags", "node_positions", "notes",
  "tasks", "people", "companies", "relationship_types", "tags",
];

afterAll(async () => {
  const report: string[] = [];
  const problems: string[] = [];

  if (!ownerId || !otherId) {
    await owner.auth.signOut();
    await other.auth.signOut();
    console.log("CLEANUP: run aborted during the account check; nothing was created.");
    return;
  }

  // Tasks: delete children before parents (only tracked ids).
  const ordered = [...tracked].sort((x, y) => {
    const byTable = DELETE_ORDER.indexOf(x.table) - DELETE_ORDER.indexOf(y.table);
    if (byTable !== 0) return byTable;
    if (x.table === "tasks" && y.table === "tasks") {
      return (x.id === a.root ? 1 : 0) - (y.id === a.root ? 1 : 0);
    }
    return 0;
  });

  let deleted = 0;
  let alreadyGone = 0;
  for (const row of ordered) {
    const db = clientOf(row.who);
    const label =
      row.table === "entity_tags" ? `${row.who} entity_tags (${row.entityId}, ${row.tagId})`
      : row.table === "node_positions" ? `${row.who} node_positions (${row.entityId})`
      : `${row.who} ${row.table} ${row.id}`;
    const query =
      row.table === "entity_tags"
        ? db.from("entity_tags").delete().eq("entity_id", row.entityId).eq("tag_id", row.tagId).select("entity_id")
        : row.table === "node_positions"
          ? db.from("node_positions").delete().eq("entity_id", row.entityId).select("entity_id")
          : db.from(row.table).delete().eq("id", row.id).select("id");
    const { data, error } = await query;
    if (error) problems.push(`delete ${label}: ${error.code} ${error.message}`);
    else if ((data ?? []).length === 1) deleted++;
    else if ((data ?? []).length === 0) alreadyGone++;
    else problems.push(`delete ${label}: affected ${(data ?? []).length} rows (expected at most 1)`);
  }
  report.push(`Tracked rows: ${tracked.length}; deleted: ${deleted}; already gone: ${alreadyGone}.`);

  // Verify every tracked id is gone (read-only).
  let remaining = 0;
  for (const row of tracked) {
    for (const who of ["owner", "other"] as const) {
      const db = clientOf(who);
      const { data, error } =
        row.table === "entity_tags"
          ? await db.from("entity_tags").select("entity_id").eq("entity_id", row.entityId).eq("tag_id", row.tagId)
          : row.table === "node_positions"
            ? await db.from("node_positions").select("entity_id").eq("entity_id", row.entityId)
            : await db.from(row.table).select("id").eq("id", row.id);
      if (error) problems.push(`verify ${row.table} as ${who}: ${error.code} ${error.message}`);
      else remaining += (data ?? []).length;
    }
  }
  if (remaining > 0) problems.push(`${remaining} tracked row(s) still exist after cleanup`);

  // Read-only safety net: anything named with THIS run's prefix that was not tracked.
  for (const who of ["owner", "other"] as const) {
    for (const table of ["tasks", "companies", "people", "tags", "relationship_types"] as const) {
      const { count, error } = await clientOf(who)
        .from(table).select("id", { count: "exact", head: true }).like("name", `${RUN}%`);
      if (error) problems.push(`residue check ${who} ${table}: ${error.code} ${error.message}`);
      else if (count) problems.push(`${who} ${table}: ${count} untracked row(s) named "${RUN}…" remain — not deleted automatically`);
    }
  }

  await owner.auth.signOut();
  await other.auth.signOut();

  if (problems.length > 0) {
    console.error(`CLEANUP INCOMPLETE\n${report.join("\n")}\n${problems.join("\n")}`);
    throw new Error(`Cleanup incomplete:\n${problems.join("\n")}`);
  }
  console.log(`CLEANUP COMPLETE\n${report.join("\n")}\nAll tracked rows verified gone; no residue for run "${RUN}". Both sessions signed out. Auth accounts were not touched.`);
});
