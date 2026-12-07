"use server";

/**
 * Server Actions for follow-ups. Every action verifies the signed-in user
 * first (runAction) and validates its input in the data-access layer before
 * any query; RLS and the composite keys are the final boundary. Each
 * successful action returns the rows as stored by the database.
 *
 * Creation is retry-safe only if the caller follows the contract in
 * src/lib/db/follow-ups.ts: ids generated once before the first attempt,
 * items unchanged while the outcome is unknown, no automatic retries with
 * changed items or new ids.
 */

import { runAction } from "@/lib/actions/run";
import type { ActionResult } from "@/lib/actions/result";
import type { FollowUpRow } from "@/lib/db/database.types";
import * as followUps from "@/lib/db/follow-ups";

/** Creates one follow-up. `input.id` is the client-generated id, reused on retries. */
export async function createFollowUp(input: unknown): Promise<ActionResult<FollowUpRow>> {
  return runAction((db) => followUps.createFollowUp(db, input));
}

/** Creates 1–50 follow-ups atomically (all or none), returned in request order. */
export async function createFollowUps(items: unknown): Promise<ActionResult<FollowUpRow[]>> {
  return runAction((db) => followUps.createFollowUps(db, items));
}

/**
 * Reads one follow-up by id (null if the user has none with that id). Lets
 * the create dialog check whether an uncertain creation was saved.
 */
export async function findFollowUp(id: unknown): Promise<ActionResult<FollowUpRow | null>> {
  return runAction((db) => followUps.findFollowUp(db, id));
}

/**
 * Reads the user's follow-ups among 1–50 ids (absent ids are simply not
 * returned). Lets the after-meeting workflow check which items of an
 * uncertain batch creation exist. A failed read is an error, never an
 * empty list.
 */
export async function findFollowUps(ids: unknown): Promise<ActionResult<FollowUpRow[]>> {
  return runAction((db) => followUps.findFollowUpsByIds(db, ids));
}

/** Edits title, description and/or due date. */
export async function updateFollowUp(id: unknown, patch: unknown): Promise<ActionResult<FollowUpRow>> {
  return runAction((db) => followUps.updateFollowUp(db, id, patch));
}

/** Links the follow-up to another entry (`{ entity_id, entity_kind }`). */
export async function relinkFollowUp(id: unknown, target: unknown): Promise<ActionResult<FollowUpRow>> {
  return runAction((db) => followUps.relinkFollowUp(db, id, target));
}

export async function completeFollowUp(id: unknown): Promise<ActionResult<FollowUpRow>> {
  return runAction((db) => followUps.completeFollowUp(db, id));
}

export async function reopenFollowUp(id: unknown): Promise<ActionResult<FollowUpRow>> {
  return runAction((db) => followUps.reopenFollowUp(db, id));
}

export async function deleteFollowUp(id: unknown): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await followUps.deleteFollowUp(db, id);
    return null;
  });
}
