/**
 * State of one BATCH creation in the after-meeting workflow (pure; no React,
 * no network). Same retry-safe contract as the single-item creation
 * (create-attempt.ts, src/lib/db/follow-ups.ts), applied to a whole
 * create_follow_ups() call:
 *
 * - One attempt = one confirmed list of items with ids generated once
 *   (by the caller, when the valid batch was first submitted). The items of
 *   an attempt never change: Retry sends exactly the same payload.
 * - Once an outcome is uncertain, the attempt stays uncertain until an
 *   authoritative answer: a successful creation, or a completed batch read
 *   (findFollowUps). A LATER definitive rejection, a failed read, workspace
 *   data or a page refresh never resolve it.
 * - A completed read may find all, none or some of the items:
 *     all, identical      → created
 *     none                → still uncertain ("none_found"); unchanged retry allowed
 *     some / differing    → "reconciled": matching, differing and missing
 *                           items are reported separately. That says what
 *                           exists NOW — not that the original transaction
 *                           partially committed (it is atomic); records may
 *                           have been edited or deleted since.
 * - Missing items may be sent again with their ORIGINAL ids and content, only
 *   as a new attempt the user explicitly confirms (kind "missing"); the
 *   original attempt stays in the history.
 * - New ids are never generated here. Turning items into new drafts (fresh
 *   ids later) is only offered after an id conflict AND a completed read.
 *
 * Statuses:
 *   pending    – a request is in flight
 *   rejected   – the last request definitely created nothing, and no earlier
 *                one may have; the rows are editable again (ids kept)
 *   uncertain  – some request of this attempt may have created the items
 *   conflict   – an id belongs to a record with other content
 *   created    – every item confirmed by the database
 *   reconciled – a completed read found some items (see `reconciliation`)
 */

import type { ActionResult } from "@/lib/actions/result";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { CreationFailure } from "@/lib/follow-ups/create-attempt";
import { matchesSubmission } from "@/lib/follow-ups/create-attempt";
import { followUpCreateFailure } from "@/lib/follow-ups/create-outcome";
import type { FollowUpCreateInput } from "@/lib/validation/follow-ups";

export type BatchStatus = "pending" | "rejected" | "uncertain" | "conflict" | "created" | "reconciled";

/** Result of the last authoritative read of this attempt's ids. */
export type BatchCheck = "idle" | "checking" | "failed" | "none_found" | "done";

export type AttemptKind = "initial" | "missing";

export type Reconciliation = {
  /** Found with exactly the submitted content (incl. those in `clearedMeeting`). */
  matching: FollowUpRow[];
  /** Ids of matching records whose meeting link was cleared since (the meeting was deleted). */
  clearedMeeting: string[];
  /** Found, but with other content (edited since, or another record). Never overwritten. */
  differing: { sent: FollowUpCreateInput; row: FollowUpRow }[];
  /** Not accessible now: never created, deleted since, or held by a record you cannot see. */
  missing: FollowUpCreateInput[];
};

export type BatchAttempt = {
  seq: number;
  kind: AttemptKind;
  /** The attempt whose missing items this one sends again (history). */
  parentSeq: number | null;
  /** The exact payload, ids included. Never modified. */
  items: readonly FollowUpCreateInput[];
  status: BatchStatus;
  /** A request of this attempt may have committed, and that is not reconciled. */
  uncertain: boolean;
  /** The database reported an id conflict for this attempt at some point. */
  conflicted: boolean;
  failure: CreationFailure | null;
  check: BatchCheck;
  reconciliation: Reconciliation | null;
  /** The confirmed rows, in item order, once `created`. */
  created: FollowUpRow[] | null;
  /** Item ids handed over to a later attempt or turned into new drafts. */
  superseded: readonly string[];
  /** How many requests this attempt has sent. */
  sends: number;
};

export function startAttempt(
  seq: number,
  items: readonly FollowUpCreateInput[],
  kind: AttemptKind = "initial",
  parentSeq: number | null = null,
): BatchAttempt {
  return {
    seq, kind, parentSeq, items, status: "pending", uncertain: false, conflicted: false, failure: null,
    check: "idle", reconciliation: null, created: null, superseded: [], sends: 1,
  };
}

/** Whether some item of the attempt has not been handed over to a later attempt or to new drafts. */
const hasOpenItems = (a: BatchAttempt) => a.items.some((i) => !a.superseded.includes(i.id));

/** Whether "Retry" (the same payload) applies. */
export function canRetryAttempt(a: BatchAttempt): boolean {
  return hasOpenItems(a) && (a.status === "uncertain" || (a.status === "conflict" && a.check === "none_found"));
}

/** Re-sends exactly the same items (state only; the caller sends `a.items`). */
export function retryAttempt(a: BatchAttempt): BatchAttempt {
  if (!canRetryAttempt(a)) return a;
  return { ...a, status: "pending", check: "idle", sends: a.sends + 1 };
}

const NETWORK_MESSAGE =
  "No answer from the server, so it is not certain whether these follow-ups were created.";

/** Applies the answer of a createFollowUps call (or "network" when the call itself failed). */
export function receiveAttemptResult(
  a: BatchAttempt,
  result: ActionResult<FollowUpRow[]> | "network",
): BatchAttempt {
  if (a.status !== "pending") return a;
  if (result !== "network" && result.ok) {
    return { ...a, status: "created", created: result.data, uncertain: false, failure: null };
  }
  const outcome = followUpCreateFailure(result);
  const failure: CreationFailure = {
    kind: result === "network" ? "network" : result.kind,
    message: result === "network" ? NETWORK_MESSAGE : result.message,
    fieldErrors: result === "network" ? {} : (result.fieldErrors ?? {}),
    signIn: outcome.signIn,
    retrySame: outcome.retrySame,
  };
  if (result !== "network" && result.kind === "id_conflict") {
    return { ...a, status: "conflict", conflicted: true, failure, check: "idle" };
  }
  if (outcome.created === "unknown") return { ...a, status: "uncertain", uncertain: true, failure };
  // Definitive for THIS request only: an earlier request of this attempt may still have committed.
  return { ...a, status: a.uncertain ? "uncertain" : a.conflicted ? "conflict" : "rejected", failure };
}

/** Whether the authoritative read ("Check what was created") applies now. */
export function canCheckAttempt(a: BatchAttempt): boolean {
  return hasOpenItems(a) && (a.status === "uncertain" || a.status === "conflict") && a.check !== "checking";
}

export function startAttemptCheck(a: BatchAttempt): BatchAttempt {
  return canCheckAttempt(a) ? { ...a, check: "checking" } : a;
}

/**
 * Whether a found record is the submitted item whose meeting link was cleared
 * afterwards (deleting a meeting keeps its follow-ups and clears the link).
 * A cleared link is no evidence that the creation failed.
 */
export function matchesExceptClearedMeeting(row: FollowUpRow, sent: FollowUpCreateInput): boolean {
  return (
    sent.meeting_note_id !== null &&
    row.meeting_note_id === null &&
    row.meeting_person_id === null &&
    matchesSubmission({ ...row, meeting_note_id: sent.meeting_note_id, meeting_person_id: sent.meeting_person_id }, sent)
  );
}

/**
 * Compares the submitted items with the records a completed read returned.
 * Returns null when the read contains a record that was not asked for (an
 * unusable answer).
 */
export function reconcileItems(items: readonly FollowUpCreateInput[], rows: readonly FollowUpRow[]): Reconciliation | null {
  const byId = new Map(rows.map((r) => [r.id.toLowerCase(), r]));
  if (byId.size !== rows.length) return null;
  const wanted = new Set(items.map((i) => i.id));
  if ([...byId.keys()].some((id) => !wanted.has(id))) return null;
  const result: Reconciliation = { matching: [], clearedMeeting: [], differing: [], missing: [] };
  for (const sent of items) {
    const row = byId.get(sent.id);
    if (!row) result.missing.push(sent);
    else if (matchesSubmission(row, sent)) result.matching.push(row);
    else if (matchesExceptClearedMeeting(row, sent)) {
      result.matching.push(row);
      result.clearedMeeting.push(row.id);
    } else result.differing.push({ sent, row });
  }
  return result;
}

/**
 * Applies the answer of the batch read. Only a successful read counts: a
 * failed one ("network" or an error) changes nothing but the check state.
 */
export function receiveAttemptCheck(a: BatchAttempt, result: ActionResult<FollowUpRow[]> | "network"): BatchAttempt {
  if (a.check !== "checking") return a;
  if (result === "network" || !result.ok) return { ...a, check: "failed" };
  const reconciliation = reconcileItems(a.items, result.data);
  if (!reconciliation) return { ...a, check: "failed" };
  const { matching, differing, missing } = reconciliation;
  if (missing.length === 0 && differing.length === 0) {
    return { ...a, status: "created", created: matching, uncertain: false, failure: null, check: "done", reconciliation };
  }
  // Nothing accessible: proves nothing about the earlier request(s).
  if (matching.length === 0 && differing.length === 0) return { ...a, check: "none_found", reconciliation: null };
  return { ...a, status: "reconciled", check: "done", reconciliation, failure: null, uncertain: missing.length > 0 };
}

/** Missing items of a completed read that can be sent again (original ids and content). */
export function missingItems(a: BatchAttempt): FollowUpCreateInput[] {
  if (a.status !== "reconciled" || a.check !== "done" || !a.reconciliation) return [];
  return a.reconciliation.missing.filter((i) => !a.superseded.includes(i.id));
}

/**
 * Items that may become NEW drafts (fresh ids on the next submission): only
 * after an id conflict, and only after a completed read — never after a
 * failed one. A new follow-up could duplicate one that exists.
 */
export function replaceableItems(a: BatchAttempt): FollowUpCreateInput[] {
  if (!a.conflicted) return [];
  const open = (items: readonly FollowUpCreateInput[]) => items.filter((i) => !a.superseded.includes(i.id));
  if (a.status === "conflict" && a.check === "none_found") return open(a.items);
  if (a.status === "reconciled" && a.check === "done" && a.reconciliation) {
    return open([...a.reconciliation.missing, ...a.reconciliation.differing.map((d) => d.sent)]);
  }
  return [];
}

/** Marks items as handed over (to a "missing" attempt, or to new drafts). */
export function supersede(a: BatchAttempt, ids: readonly string[]): BatchAttempt {
  return { ...a, superseded: [...new Set([...a.superseded, ...ids])] };
}

/** Rows confirmed by this attempt (successful creation or a completed read). */
export function confirmedRows(a: BatchAttempt): FollowUpRow[] {
  if (a.status === "created" && a.created) return a.created;
  if (a.status === "reconciled" && a.reconciliation) return a.reconciliation.matching;
  return [];
}

/** Ids whose outcome this attempt still holds open (they must not be edited or sent elsewhere). */
export function frozenIds(a: BatchAttempt): string[] {
  if (a.status === "pending" || a.status === "uncertain" || a.status === "conflict") {
    return a.items.map((i) => i.id).filter((id) => !a.superseded.includes(id));
  }
  if (a.status === "reconciled") return missingItems(a).map((i) => i.id);
  return [];
}

/** While an attempt is in flight, uncertain or in conflict, no other batch is started. */
export function blocksNewBatch(attempts: readonly BatchAttempt[]): boolean {
  return attempts.some((a) => frozenIds(a).length > 0 && (a.status === "pending" || a.status === "uncertain" || a.status === "conflict"));
}

/** Whether closing the workflow might lose track of follow-ups that do exist. */
export function mayHaveCreated(attempts: readonly BatchAttempt[]): boolean {
  return attempts.some(
    (a) => ((a.status === "uncertain" || a.status === "conflict") && hasOpenItems(a)) || missingItems(a).length > 0,
  );
}
