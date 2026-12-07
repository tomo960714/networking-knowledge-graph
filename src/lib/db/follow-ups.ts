/**
 * Data access for follow-ups (migration 20261130120000_follow_ups.sql).
 * Runs as the signed-in user (publishable key + session): Row Level Security
 * limits every query to their own follow-ups, and the composite keys verify
 * the linked entry and the originating meeting.
 *
 * Every write returns the row as the database stored it (trimmed text,
 * completion time set by the database trigger). An update or delete that
 * matches no row fails with "not_found" instead of reporting success.
 *
 * ## Creating follow-ups (retry-safe)
 *
 * Both single and batch creation call create_follow_ups() once: one call is
 * one transaction, so either every item exists afterwards or nothing the call
 * inserted remains. Responsibilities of the caller:
 *
 * 1. Generate each item's `id` once (crypto.randomUUID()) when the user
 *    confirms, BEFORE the first attempt, and keep it for that item from then
 *    on — never replace it, whatever the outcome. This module never creates
 *    ids. (A failure proves nothing about EARLIER attempts with the same
 *    ids; a replacement id could duplicate a follow-up that an earlier,
 *    unanswered attempt did create.)
 * 2. Keep the items unchanged while their outcome is unknown, and retry with
 *    the very same ids and values. The database then returns the existing
 *    rows (in their current state, e.g. completed meanwhile) instead of
 *    creating copies. A row that was EDITED since (title, description, due
 *    date, linked entry) no longer matches and gives "id_conflict".
 * 3. React to the failure kind (`followUpCreateFailure()` in
 *    src/lib/follow-ups/create-outcome.ts summarizes it). Every outcome below
 *    except success is about THIS request only:
 *    - "validation" / "invalid": this request was rejected and created
 *      nothing; the input must change. Keep the ids: if an earlier attempt
 *      did create the item, the corrected request ends in "id_conflict".
 *    - "id_conflict": this request created nothing, because an id belongs to
 *      a different record. That record may be this item, saved by an
 *      earlier attempt and edited since (or the item was edited after a lost
 *      response). Reload the workspace and let the user decide.
 *    - "unauthorized": nothing was created; sign in again, then retry
 *      unchanged.
 *    - "retryable": the transaction was rolled back; retry unchanged.
 *    - "unavailable", "unknown", or the Server Action call itself rejecting
 *      (network): the follow-ups MAY exist. Retry unchanged to learn the
 *      outcome.
 * 4. Never retry automatically with modified items or new ids.
 */

import {
  validateFollowUpBatch,
  validateFollowUpCreate,
  validateFollowUpId,
  validateFollowUpIds,
  validateFollowUpLink,
  validateFollowUpUpdate,
  type FollowUpCreateInput,
} from "@/lib/validation/follow-ups";
import { deleted, fetchAll, type DbClient, unwrap, validated } from "./client";
import type { Database, FollowUpRow } from "./database.types";
import { DataError, fromPostgrestError } from "./errors";

const NOT_FOUND_MESSAGE = "This follow-up no longer exists or is not accessible. Reload the page.";

const selectAll = (db: DbClient) => db.from("follow_ups").select("*", { count: "exact" });
type ListQuery = ReturnType<typeof selectAll>;

/** Pages through a list in a stable order: oldest first, id as the unique tie-breaker. */
function listQuery(db: DbClient, filter: (q: ListQuery) => ListQuery): Promise<FollowUpRow[]> {
  return fetchAll<FollowUpRow>((from, to) =>
    filter(selectAll(db)).order("created_at").order("id").range(from, to),
  );
}

/** Replaces the generic "entry" wording of a not-found error. */
async function followUpMustExist<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DataError && error.kind === "not_found") {
      throw new DataError("not_found", NOT_FOUND_MESSAGE, { code: error.code, cause: error });
    }
    throw error;
  }
}

// -----------------------------------------------------------------------------
// Reads (paged past the API row limit; a failed or short read throws)
// -----------------------------------------------------------------------------

/** Every follow-up of the signed-in user, open and completed. */
export async function listFollowUps(db: DbClient): Promise<FollowUpRow[]> {
  return listQuery(db, (q) => q);
}

/** Follow-ups linked to one task, company or person. */
export async function listFollowUpsForEntity(db: DbClient, entityId: string): Promise<FollowUpRow[]> {
  const id = validated(validateFollowUpId(entityId));
  return listQuery(db, (q) => q.eq("entity_id", id));
}

/** Follow-ups that originate from one meeting note (linked to any entry). */
export async function listFollowUpsForMeeting(db: DbClient, meetingNoteId: string): Promise<FollowUpRow[]> {
  const id = validated(validateFollowUpId(meetingNoteId));
  return listQuery(db, (q) => q.eq("meeting_note_id", id));
}

/**
 * One follow-up by id, or null when the signed-in user has none with that id
 * (RLS hides other users' rows). Used to reconcile a creation whose outcome
 * is uncertain: unlike a page refresh, a failed read is an error here, never
 * an empty answer.
 */
export async function findFollowUp(db: DbClient, id: unknown): Promise<FollowUpRow | null> {
  const followUpId = validated(validateFollowUpId(id));
  const result = await db.from("follow_ups").select("*").eq("id", followUpId).maybeSingle();
  if (result.error) throw fromPostgrestError(result.error, result.status);
  const row = result.data as FollowUpRow | null;
  if (row === null) return null;
  if (typeof row !== "object" || typeof row.id !== "string" || row.id.toLowerCase() !== followUpId) {
    throw new DataError("unavailable", "The server's answer was unreadable. Try again.");
  }
  return row;
}

export const UNREADABLE_BATCH_READ_MESSAGE =
  "The server's answer to the check was unreadable, so it is still not known which follow-ups exist. Try again.";

/**
 * Checks the answer of a batch read against the requested ids and returns
 * the found rows in request order. Anything unexpected — not a list, a row
 * without an id, an id that was not requested, the same id twice — makes the
 * whole answer unusable ("unavailable"), never a partial or empty result.
 */
export function matchFoundRows(ids: readonly string[], data: unknown): FollowUpRow[] {
  const unreadable = () => new DataError("unavailable", UNREADABLE_BATCH_READ_MESSAGE);
  if (!Array.isArray(data)) throw unreadable();
  const wanted = new Set(ids);
  const byId = new Map<string, FollowUpRow>();
  for (const row of data as unknown[]) {
    const id = typeof row === "object" && row !== null ? (row as { id?: unknown }).id : undefined;
    if (typeof id !== "string") throw unreadable();
    const key = id.toLowerCase();
    if (!wanted.has(key) || byId.has(key)) throw unreadable();
    byId.set(key, row as FollowUpRow);
  }
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * The signed-in user's follow-ups among 1–50 ids, in request order (one
 * query, `id in (…)`; RLS hides other users' rows, which are simply absent).
 * Used to reconcile a batch creation whose outcome is uncertain. An empty
 * list is a successful answer ("none of these exist for you"); a failed or
 * unreadable read throws instead, so it can never be mistaken for one.
 */
export async function findFollowUpsByIds(db: DbClient, input: unknown): Promise<FollowUpRow[]> {
  const ids = validated(validateFollowUpIds(input));
  const result = await db.from("follow_ups").select("*").in("id", ids);
  if (result.error) throw fromPostgrestError(result.error, result.status);
  return matchFoundRows(ids, result.data);
}

// -----------------------------------------------------------------------------
// Creation (create_follow_ups RPC)
// -----------------------------------------------------------------------------

export const INCOMPLETE_CREATE_MESSAGE =
  "The server's answer was incomplete, so it is not certain whether the follow-ups were created. " +
  "Retry without changes, or reload the page to check.";

/**
 * Checks the RPC answer against the request and returns the rows in request
 * order. The function orders its result by the request, but that order is
 * not relied on (it passes through PostgREST's JSON aggregation): rows are
 * matched by id instead. Missing, duplicate, unexpected or malformed rows —
 * or no rows at all — never count as success, and never as "nothing
 * created" either: the call may have committed, so the outcome is unknown.
 */
export function matchCreatedRows(items: readonly FollowUpCreateInput[], data: unknown): FollowUpRow[] {
  const incomplete = () => new DataError("unavailable", INCOMPLETE_CREATE_MESSAGE);
  if (!Array.isArray(data) || data.length !== items.length) throw incomplete();
  const byId = new Map<string, FollowUpRow>();
  for (const row of data as unknown[]) {
    const id = typeof row === "object" && row !== null ? (row as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || byId.has(id.toLowerCase())) throw incomplete();
    byId.set(id.toLowerCase(), row as FollowUpRow);
  }
  return items.map((item) => {
    const row = byId.get(item.id);
    if (!row) throw incomplete();
    return row;
  });
}

async function createValidated(db: DbClient, items: FollowUpCreateInput[]): Promise<FollowUpRow[]> {
  const result = await db.rpc("create_follow_ups", { p_items: items });
  // Not unwrap(): a missing payload after this call is an unknown outcome,
  // not "not found".
  if (result.error) throw fromPostgrestError(result.error, result.status);
  return matchCreatedRows(items, result.data);
}

/** Creates one follow-up (or returns it unchanged when this exact request was already applied). */
export async function createFollowUp(db: DbClient, input: unknown): Promise<FollowUpRow> {
  const item = validated(validateFollowUpCreate(input));
  const [row] = await createValidated(db, [item]);
  return row;
}

/** Creates 1–50 follow-ups atomically in one call; returns them in request order. */
export async function createFollowUps(db: DbClient, input: unknown): Promise<FollowUpRow[]> {
  return createValidated(db, validated(validateFollowUpBatch(input)));
}

// -----------------------------------------------------------------------------
// Updates (each returns the stored row, or throws "not_found")
// -----------------------------------------------------------------------------

/** Columns the app may change (the type excludes completed_at, owner_id and the meeting). */
type FollowUpUpdate = Database["public"]["Tables"]["follow_ups"]["Update"];

async function updateRow(db: DbClient, id: unknown, values: FollowUpUpdate): Promise<FollowUpRow> {
  const followUpId = validated(validateFollowUpId(id));
  // .single(): zero matching rows (deleted, or hidden by RLS) is an error.
  return followUpMustExist(async () =>
    unwrap(await db.from("follow_ups").update(values).eq("id", followUpId).select().single()),
  );
}

/** Edits title, description and/or due date. */
export async function updateFollowUp(db: DbClient, id: unknown, input: unknown): Promise<FollowUpRow> {
  return updateRow(db, id, validated(validateFollowUpUpdate(input)));
}

/** Links the follow-up to another of the user's entries. The originating meeting stays. */
export async function relinkFollowUp(db: DbClient, id: unknown, target: unknown): Promise<FollowUpRow> {
  return updateRow(db, id, validated(validateFollowUpLink(target)));
}

/**
 * Marks the follow-up completed. The database sets completed_at (and keeps
 * the original time if it was already completed); the app never sends it.
 */
export async function completeFollowUp(db: DbClient, id: unknown): Promise<FollowUpRow> {
  return updateRow(db, id, { is_completed: true });
}

/** Reopens the follow-up; the database clears completed_at. */
export async function reopenFollowUp(db: DbClient, id: unknown): Promise<FollowUpRow> {
  return updateRow(db, id, { is_completed: false });
}

export async function deleteFollowUp(db: DbClient, id: unknown): Promise<void> {
  const followUpId = validated(validateFollowUpId(id));
  await followUpMustExist(async () =>
    deleted(await db.from("follow_ups").delete().eq("id", followUpId).select("id")),
  );
}
