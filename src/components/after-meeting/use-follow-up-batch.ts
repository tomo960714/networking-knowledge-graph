"use client";

/**
 * State of the follow-up list in the after-meeting workflow: draft rows,
 * selection, duplicate acknowledgement and the batch attempts (see
 * src/lib/follow-ups/after-meeting.ts and batch-attempt.ts). Every
 * successful answer is dispatched to the workspace with the database rows
 * (upsertFollowUps, never duplicated). Nothing is retried automatically.
 */

import { useMemo, useRef, useState } from "react";
import { createFollowUps, findFollowUps } from "@/app/actions/follow-ups";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { ActionResult } from "@/lib/actions/result";
import type { FollowUpRow, NoteRow } from "@/lib/db/database.types";
import {
  BATCH_LIMIT, batchDuplicates, buildBatch, clearSelection, duplicatesAckKey, editRow, errorsByRow, findReferrerRow, hasDuplicates,
  initialRows, manualRow, referrerRow, rowErrors, selectAll, selectionInfo, toggleRow, NO_DUPLICATES,
  type DraftRow, type DraftValues, type Referrer, type RowDuplicates,
} from "@/lib/follow-ups/after-meeting";
import {
  blocksNewBatch, canCheckAttempt, canRetryAttempt, confirmedRows, frozenIds, mayHaveCreated, missingItems,
  receiveAttemptCheck, receiveAttemptResult, replaceableItems, retryAttempt, startAttempt, startAttemptCheck, supersede,
  type BatchAttempt,
} from "@/lib/follow-ups/batch-attempt";
import { parseNextSteps } from "@/lib/follow-ups/parse-next-steps";
import type { EntryRef } from "@/lib/workspace/types";

export type RowState = "editable" | "created" | "frozen" | "differs";

export type FocusRequest = { key: string; field: "title" | "description" | "due_date" | "entity_id" | "select" };

const MEETING_GONE_MESSAGE =
  "This meeting no longer exists, so no new follow-ups can be created from it. Follow-ups already created are kept.";

/** Local row keys (never sent); unique within the page. */
let keySeq = 0;
const makeKey = () => `row-${++keySeq}`;

export function useFollowUpBatch({ meeting, person, onAnnounce, onStaleData }: {
  /** The meeting as saved when the workflow opened (its next steps are not re-read). */
  meeting: NoteRow;
  person: EntryRef;
  onAnnounce: (message: string) => void;
  /** The server reported a deleted entry or meeting: reload the workspace data. */
  onStaleData: () => void;
}) {
  const { data, dispatch, entries } = useWorkspace();
  const [suggestionCount] = useState(() => parseNextSteps(meeting.next_steps).length);
  const [rows, setRows] = useState<DraftRow[]>(() =>
    initialRows(parseNextSteps(meeting.next_steps), person, { meetingId: meeting.id, followUps: data.followUps }, makeKey),
  );
  const [attempts, setAttempts] = useState<BatchAttempt[]>([]);
  const [submitErrors, setSubmitErrors] = useState<Record<string, Record<string, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [ackKey, setAckKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [meetingConfirmedGone, setMeetingConfirmedGone] = useState(false);
  const [busy, setBusy] = useState(false);
  // Synchronous guard: one request at a time, whatever React has rendered.
  const inFlight = useRef(false);
  const seq = useRef(0);

  const meetingGone = meetingConfirmedGone || !data.notes.some((n) => n.id === meeting.id);
  const entryExists = (id: string) => entries.has(id);

  // Ids confirmed by the database, ids whose outcome is still open, ids that exist with other content.
  const { confirmed, frozen, differing } = useMemo(() => {
    const confirmed = new Map<string, FollowUpRow>();
    const frozen = new Set<string>();
    const differing = new Map<string, FollowUpRow>();
    for (const a of attempts) {
      for (const row of confirmedRows(a)) confirmed.set(row.id, row);
      for (const id of frozenIds(a)) frozen.add(id);
      if (a.status === "reconciled" && a.reconciliation) {
        for (const d of a.reconciliation.differing) if (!a.superseded.includes(d.sent.id)) differing.set(d.sent.id, d.row);
      }
    }
    return { confirmed, frozen, differing };
  }, [attempts]);

  const rowState = (row: DraftRow): RowState =>
    row.id && confirmed.has(row.id) ? "created"
      : row.id && frozen.has(row.id) ? "frozen"
        : row.id && differing.has(row.id) ? "differs"
          : "editable";
  const isSelectable = (row: DraftRow) => rowState(row) === "editable";

  const info = selectionInfo(rows, isSelectable);
  const selectedRows = rows.filter((r) => isSelectable(r) && r.selected);
  const excludeIds = new Set(selectedRows.flatMap((r) => (r.id ? [r.id] : [])));
  const warnings = batchDuplicates(selectedRows, data.followUps, meeting.id, excludeIds);
  const warnedCount = selectedRows.filter((r) => hasDuplicates(warnings.get(r.key) ?? NO_DUPLICATES)).length;
  const currentAck = duplicatesAckKey(selectedRows, warnings);
  const needsAck = warnedCount > 0 && ackKey !== currentAck;
  const blocked = blocksNewBatch(attempts);
  const lastRejected = [...attempts].reverse().find((a) => a.status === "rejected");

  const liveErrors = (row: DraftRow): Record<string, string> => {
    if (!isSelectable(row)) return {};
    const live = rowErrors(row, entryExists);
    // Shown before any submission: too-long descriptions and a missing linked entry.
    const shown: Record<string, string> = {};
    if (live.description && row.description.length > 0) shown.description = live.description;
    if (live.entity_id && row.entity) shown.entity_id = live.entity_id;
    return { ...shown, ...(submitErrors[row.key] ?? {}) };
  };

  const update = (key: string, change: (row: DraftRow) => DraftRow) =>
    setRows((list) => list.map((r) => (r.key === key ? change(r) : r)));

  const clearRowError = (key: string, fields: string[]) =>
    setSubmitErrors((all) => {
      if (!all[key]) return all;
      const rest = Object.fromEntries(Object.entries(all[key]).filter(([f]) => !fields.includes(f)));
      return { ...all, [key]: rest };
    });

  const edit = (key: string, patch: Partial<DraftValues> & { entity?: EntryRef | null }) => {
    const row = rows.find((r) => r.key === key);
    if (!row || !isSelectable(row)) return; // created or frozen rows never change
    update(key, (r) => editRow(r, patch));
    clearRowError(key, [...Object.keys(patch).map((f) => (f === "entity" ? "entity_id" : f))]);
  };

  const toggle = (key: string) => {
    const row = rows.find((r) => r.key === key);
    if (row && !row.selected && !info.canSelectMore) {
      onAnnounce(`At most ${BATCH_LIMIT} follow-ups can be created at a time. Unselect one first.`);
      return;
    }
    setRows((list) => toggleRow(list, key, isSelectable));
  };

  const toggleExpanded = (key: string, open?: boolean) =>
    setExpanded((set) => {
      const next = new Set(set);
      if (open ?? !next.has(key)) next.add(key);
      else next.delete(key);
      return next;
    });

  const addManual = () => {
    const key = makeKey();
    const row = manualRow(key, person);
    setRows((list) => [...list, { ...row, selected: info.canSelectMore }]);
    toggleExpanded(key, true);
    setFocusRequest({ key, field: "title" });
  };

  /** Adds the thank-you row once; a repeated click points at the existing row instead. */
  const addReferrer = (referrer: Referrer) => {
    const existing = findReferrerRow(rows, referrer.person.id);
    if (existing) {
      setFocusRequest({ key: existing.key, field: isSelectable(existing) ? "title" : "select" });
      onAnnounce(`A thank-you for ${referrer.person.name} is already in the list.`);
      return;
    }
    const key = makeKey();
    const row = referrerRow(key, referrer, person.name);
    setRows((list) => [...list, { ...row, selected: info.canSelectMore }]);
    setFocusRequest({ key, field: "title" });
    onAnnounce(`Added a thank-you follow-up for ${referrer.person.name}.`);
  };

  const replaceAttempt = (next: BatchAttempt) => setAttempts((list) => list.map((a) => (a.seq === next.seq ? next : a)));

  /** Rows of an attempt, in item order (for mapping `<index>.<field>` errors). */
  const keysOf = (attempt: BatchAttempt, list: readonly DraftRow[]) =>
    attempt.items.map((item) => list.find((r) => r.id === item.id)?.key ?? "");

  const focusFirstError = (errors: Record<string, Record<string, string>>, list: readonly DraftRow[]) => {
    const first = list.find((r) => errors[r.key] && Object.keys(errors[r.key]).length > 0);
    if (!first) return;
    const fields = Object.keys(errors[first.key]);
    const field = (["title", "description", "due_date", "entity_id"] as const).find((f) => fields.includes(f)) ?? "title";
    toggleExpanded(first.key, true);
    setFocusRequest({ key: first.key, field });
  };

  const send = async (attempt: BatchAttempt, list: readonly DraftRow[]) => {
    inFlight.current = true;
    setBusy(true);
    let result: ActionResult<FollowUpRow[]> | "network";
    try {
      result = await createFollowUps(attempt.items);
    } catch {
      result = "network";
    }
    inFlight.current = false;
    setBusy(false);
    const next = receiveAttemptResult(attempt, result);
    replaceAttempt(next);
    if (next.status === "created" && next.created) {
      dispatch({ type: "upsertFollowUps", followUps: next.created });
      const ids = new Set(next.created.map((r) => r.id));
      setRows((rs) => rs.map((r) => (r.id && ids.has(r.id) ? { ...r, selected: false } : r)));
      setMessage(null);
      onAnnounce(`Created ${next.created.length} follow-up${next.created.length === 1 ? "" : "s"}.`);
      return;
    }
    if (result !== "network" && !result.ok && result.fieldErrors) {
      const byRow = errorsByRow(keysOf(attempt, list), result.fieldErrors);
      if (Object.values(byRow).some((e) => e.meeting_note_id || e.meeting_person_id)) {
        // The database confirms the meeting is gone (or no longer this person's).
        setMeetingConfirmedGone(true);
      }
      let stale = false;
      for (const errors of Object.values(byRow)) {
        if (errors.entity_id) errors.entity_id = "This entry no longer exists or is not accessible. Choose another one.";
        if (errors.entity_id || errors.meeting_note_id || errors.meeting_person_id) stale = true;
      }
      if (stale) onStaleData();
      if (next.status === "rejected") {
        setSubmitErrors(byRow);
        focusFirstError(byRow, list);
      }
    }
  };

  /** "Create" for the selected rows: validates, keeps or generates ids, sends one batch. */
  const submit = async () => {
    if (inFlight.current || blocked) return;
    if (meetingGone) return setMessage(MEETING_GONE_MESSAGE);
    const keys = selectedRows.map((r) => r.key);
    const built = buildBatch(rows, keys, meeting, () => crypto.randomUUID(), entryExists);
    if (!built.ok) {
      setSubmitErrors(built.errors);
      setMessage(built.message);
      focusFirstError(built.errors, rows);
      return;
    }
    // Pressing "Create anyway" acknowledges exactly the warnings shown.
    if (warnedCount > 0) setAckKey(currentAck);
    setSubmitErrors({});
    setMessage(null);
    setRows(built.rows);
    const attempt = startAttempt(++seq.current, built.items);
    // A definitively rejected attempt is replaced (its rows keep their ids).
    setAttempts((list) => [...list.filter((a) => a.status !== "rejected"), attempt]);
    await send(attempt, built.rows);
  };

  /** Re-sends an uncertain attempt unchanged. */
  const retry = async (seqNo: number) => {
    const attempt = attempts.find((a) => a.seq === seqNo);
    if (inFlight.current || !attempt || !canRetryAttempt(attempt)) return;
    const next = retryAttempt(attempt);
    replaceAttempt(next);
    await send(next, rows);
  };

  /** The authoritative read of an attempt's ids. */
  const check = async (seqNo: number) => {
    const attempt = attempts.find((a) => a.seq === seqNo);
    if (inFlight.current || !attempt || !canCheckAttempt(attempt)) return;
    inFlight.current = true;
    setBusy(true);
    const checking = startAttemptCheck(attempt);
    replaceAttempt(checking);
    let result: ActionResult<FollowUpRow[]> | "network";
    try {
      result = await findFollowUps(attempt.items.map((i) => i.id));
    } catch {
      result = "network";
    }
    inFlight.current = false;
    setBusy(false);
    const next = receiveAttemptCheck(checking, result);
    replaceAttempt(next);
    // Records that exist are shown as stored (never changed here).
    const found = [...confirmedRows(next), ...(next.reconciliation?.differing.map((d) => d.row) ?? [])];
    if (found.length > 0) dispatch({ type: "upsertFollowUps", followUps: found });
    const ids = new Set(found.map((r) => r.id));
    if (ids.size > 0) setRows((rs) => rs.map((r) => (r.id && ids.has(r.id) ? { ...r, selected: false } : r)));
  };

  /** After a completed read: sends ONLY the missing items, original ids and content, as a new attempt. */
  const createMissing = async (seqNo: number) => {
    const parent = attempts.find((a) => a.seq === seqNo);
    if (inFlight.current || !parent || blocked) return;
    const items = missingItems(parent);
    if (items.length === 0) return;
    if (meetingGone) return setMessage(MEETING_GONE_MESSAGE);
    const attempt = startAttempt(++seq.current, items, "missing", parent.seq);
    setAttempts((list) => [...list.map((a) => (a.seq === parent.seq ? supersede(a, items.map((i) => i.id)) : a)), attempt]);
    await send(attempt, rows);
  };

  /**
   * After an id conflict and a completed read only: the user's explicit
   * decision to turn the unresolved items into editable drafts WITHOUT ids
   * (new ids on the next "Create"). May duplicate follow-ups that exist.
   */
  const replaceWithNew = (seqNo: number) => {
    const parent = attempts.find((a) => a.seq === seqNo);
    if (!parent) return;
    const items = replaceableItems(parent);
    if (items.length === 0) return;
    const ids = new Set(items.map((i) => i.id));
    setAttempts((list) => list.map((a) => (a.seq === parent.seq ? supersede(a, [...ids]) : a)));
    setRows((list) => list.map((r) => (r.id && ids.has(r.id) ? { ...r, id: null, selected: true } : r)));
    setAckKey(null);
  };

  const createdRows = [...confirmed.values()];
  const dirty = rows.some((r) => rowState(r) === "editable" && (r.edited || r.origin.type === "referrer"));

  return {
    rows, attempts, suggestionCount, info, selectedRows, warnings, warnedCount, needsAck, blocked, lastRejected,
    expanded, focusRequest, message, meetingGone, busy, dirty, createdRows,
    mayHaveCreated: mayHaveCreated(attempts),
    meetingGoneMessage: MEETING_GONE_MESSAGE,
    rowState, isSelectable, liveErrors, differing,
    edit, toggle, toggleExpanded, addManual, addReferrer,
    selectAll: () => setRows((list) => selectAll(list, isSelectable)),
    clearSelection: () => setRows((list) => clearSelection(list, isSelectable)),
    clearFocusRequest: () => setFocusRequest(null),
    submit, retry, check, createMissing, replaceWithNew,
    warningsFor: (key: string): RowDuplicates => warnings.get(key) ?? NO_DUPLICATES,
  };
}

export type FollowUpBatch = ReturnType<typeof useFollowUpBatch>;
