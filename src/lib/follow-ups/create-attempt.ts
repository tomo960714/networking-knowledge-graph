/**
 * State of one follow-up creation in the create dialog (pure; no React, no
 * network). Implements the retry-safe contract of create_follow_ups()
 * (src/lib/db/follow-ups.ts):
 *
 * - The id is generated on the FIRST submission and reused for every later
 *   submission of this dialog session. Only the explicit "Save as new"
 *   decision (offered after an id conflict that was checked) clears it.
 * - Once an outcome is uncertain (no usable answer), the submitted payload is
 *   frozen: the form is read-only and Retry sends exactly the same request.
 *   A definitive rejection of a LATER retry does not prove the earlier
 *   request failed, so the attempt stays uncertain.
 * - Uncertainty ends only with an authoritative answer: a successful
 *   creation (the database returns the row), or a completed check that finds
 *   a record with this id (an identical one counts as created; a different
 *   one is a conflict). A failed check, or workspace data the dialog did not
 *   fetch itself, never resolves it.
 *
 * Statuses:
 *   draft     – not sent yet (or a definitively rejected draft being fixed)
 *   pending   – a request is in flight
 *   rejected  – the last request definitely created nothing; editable
 *   uncertain – some request with this id may have created it; locked
 *   conflict  – this id belongs to a record with other content; locked
 *   created   – the database confirmed the follow-up (row known)
 */

import type { ActionErrorKind, ActionResult } from "@/lib/actions/result";
import type { EntityKind } from "@/lib/db/constants";
import type { FollowUpRow } from "@/lib/db/database.types";
import { followUpCreateFailure } from "@/lib/follow-ups/create-outcome";
import { validateFollowUpCreate, type FollowUpCreateInput } from "@/lib/validation/follow-ups";

export type FollowUpFormValues = { title: string; description: string; due_date: string };

export const EMPTY_VALUES: FollowUpFormValues = { title: "", description: "", due_date: "" };

export type CreationStatus = "draft" | "pending" | "rejected" | "uncertain" | "conflict" | "created";

/** Result of the last "Check whether it was saved" (an authenticated read of this id). */
export type CheckState = "idle" | "checking" | "failed" | "not_found" | "different";

export type CreationFailure = {
  kind: ActionErrorKind | "network";
  message: string;
  fieldErrors: Record<string, string>;
  signIn: boolean;
  retrySame: boolean;
};

export type CreationState = {
  status: CreationStatus;
  values: FollowUpFormValues;
  /** This attempt's id; null until the first submission. */
  id: string | null;
  /** The exact payload last submitted (Retry re-sends it while locked). */
  sent: FollowUpCreateInput | null;
  /** A request with `id` may have committed and that is not reconciled yet. */
  uncertain: boolean;
  failure: CreationFailure | null;
  check: CheckState;
  /** The record the last check found with this id, when it differs. */
  found: FollowUpRow | null;
  created: FollowUpRow | null;
  /** The duplicate warning the user acknowledged (see duplicateAckKey). */
  ackKey: string | null;
};

export type CreationLink = { entity_id: string; entity_kind: EntityKind };

export function initialCreation(values: FollowUpFormValues = EMPTY_VALUES): CreationState {
  return {
    status: "draft", values, id: null, sent: null, uncertain: false, failure: null,
    check: "idle", found: null, created: null, ackKey: null,
  };
}

/** Whether the fields are read-only (in flight, outcome uncertain, conflict, or done). */
export function isLocked(s: CreationState): boolean {
  return s.status === "pending" || s.status === "created" || s.status === "conflict" || s.uncertain;
}

/** Whether discarding might throw away a follow-up that does exist. */
export function mayHaveBeenSaved(s: CreationState): boolean {
  return s.uncertain || s.status === "conflict";
}

/** Typing in the form. Ignored while locked. */
export function editValues(s: CreationState, values: FollowUpFormValues): CreationState {
  if (isLocked(s)) return s;
  return { ...s, values, status: "draft", failure: s.failure && { ...s.failure, fieldErrors: {} } };
}

/** Stands in for the id while only the input is checked (never sent). */
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";

type Prepared = { ok: true; state: CreationState; payload: FollowUpCreateInput } | { ok: false; state: CreationState };

/**
 * Starts a submission. While locked (uncertain or conflict) it re-sends the
 * frozen payload; otherwise it validates the form (generating the id only if
 * this attempt has none yet). Returns `ok: false` when nothing may be sent —
 * a request is already in flight, the follow-up exists, or the input is
 * invalid (then with field errors).
 */
export function prepareSubmission(
  s: CreationState,
  link: CreationLink,
  makeId: () => string,
  ackKey: string | null = s.ackKey,
): Prepared {
  if (s.status === "pending" || s.status === "created") return { ok: false, state: s };
  if (isLocked(s)) {
    if (!s.sent) return { ok: false, state: s };
    return { ok: true, state: { ...s, status: "pending", check: "idle" }, payload: s.sent };
  }
  const item = (id: string) =>
    validateFollowUpCreate({
      id,
      ...link,
      title: s.values.title,
      description: s.values.description,
      due_date: s.values.due_date,
      meeting_note_id: null,
      meeting_person_id: null,
    });
  // Check the input first: an id is generated only for a request that is sent.
  let result = item(s.id ?? PLACEHOLDER_ID);
  let id = s.id;
  if (result.ok && id === null) {
    id = makeId();
    result = item(id);
  }
  if (!result.ok || id === null) {
    // Nothing was sent: keep the id as it was (null for a first attempt).
    const { _: general, ...fieldErrors } = result.ok ? { _: "Could not create an id for this follow-up." } : result.errors;
    return {
      ok: false,
      state: {
        ...s,
        failure: {
          kind: "validation", message: general ?? "Check the highlighted fields.", fieldErrors,
          signIn: false, retrySame: false,
        },
      },
    };
  }
  return { ok: true, state: { ...s, status: "pending", id, sent: result.value, failure: null, check: "idle", ackKey }, payload: result.value };
}

const NETWORK_MESSAGE =
  "No answer from the server, so it is not certain whether the follow-up was saved.";

/** Applies the answer to a submission (or `"network"` when the call itself failed). */
export function receiveResult(s: CreationState, result: ActionResult<FollowUpRow> | "network"): CreationState {
  if (result !== "network" && result.ok) {
    return { ...s, status: "created", created: result.data, uncertain: false, failure: null };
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
    return { ...s, status: "conflict", failure, check: "idle", found: null };
  }
  if (outcome.created === "unknown") return { ...s, status: "uncertain", uncertain: true, failure };
  // Definitive for THIS request only: an earlier uncertain one may still have committed.
  return { ...s, status: s.uncertain ? "uncertain" : "rejected", failure };
}

/** Whether "Check whether it was saved" applies (and is not already running). */
export function canCheck(s: CreationState): boolean {
  return s.id !== null && s.sent !== null && (s.status === "uncertain" || s.status === "conflict") && s.check !== "different";
}

export function startCheck(s: CreationState): CreationState {
  return canCheck(s) ? { ...s, check: "checking" } : s;
}

/** Whether a stored row has exactly the content this attempt submitted. */
export function matchesSubmission(row: FollowUpRow, sent: FollowUpCreateInput): boolean {
  return (
    row.id.toLowerCase() === sent.id &&
    row.entity_id === sent.entity_id &&
    row.entity_kind === sent.entity_kind &&
    row.title === sent.title &&
    row.description === sent.description &&
    row.due_date === sent.due_date &&
    row.meeting_note_id === sent.meeting_note_id &&
    row.meeting_person_id === sent.meeting_person_id
  );
}

/**
 * Applies the answer of the authenticated read of this id. Only a
 * successful read counts: a failed one ("network" or an error) changes
 * nothing but the check state.
 */
export function receiveCheck(s: CreationState, result: ActionResult<FollowUpRow | null> | "network"): CreationState {
  if (s.check !== "checking" || !s.sent) return s;
  if (result === "network" || !result.ok) return { ...s, check: "failed" };
  const row = result.data;
  if (row === null) return { ...s, check: "not_found" }; // proves nothing about the earlier request
  if (row.id.toLowerCase() !== s.sent.id) return { ...s, check: "failed" };
  if (matchesSubmission(row, s.sent)) {
    return { ...s, status: "created", created: row, uncertain: false, failure: null, check: "idle" };
  }
  // The id is taken by a record with other content: no request with this id
  // can create anything any more, but the record may be this follow-up,
  // edited since. Never overwrite it.
  return { ...s, status: "conflict", uncertain: false, check: "different", found: row };
}

/**
 * "Save as new" is offered only after an id conflict whose check COMPLETED
 * (no accessible record, or a different one) — never after a failed check.
 */
export function canSaveAsNew(s: CreationState): boolean {
  return s.status === "conflict" && (s.check === "not_found" || s.check === "different");
}

/**
 * The user's explicit decision to create a separate follow-up: the form
 * becomes an editable draft with the submitted content and NO id (a new one
 * is generated on the next submission).
 */
export function saveAsNew(s: CreationState): CreationState {
  if (!canSaveAsNew(s) || !s.sent) return s;
  return {
    ...initialCreation({
      title: s.sent.title,
      description: s.sent.description ?? "",
      due_date: s.sent.due_date ?? "",
    }),
  };
}
