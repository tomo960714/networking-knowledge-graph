/**
 * Pure model of the "After this meeting" workflow's follow-up list: draft
 * rows (from the meeting's next steps, added manually, or thank-you notes
 * for referrers), selection with the 50-item batch limit, advisory duplicate
 * warnings, and turning the selected rows into one create_follow_ups()
 * payload. No React, no network.
 *
 * A row's `id` is generated when a VALID batch containing it is first
 * submitted and is kept from then on (see batch-attempt.ts); it is never
 * replaced automatically.
 */

import { LIMITS } from "@/lib/db/constants";
import type { FollowUpRow, NoteRow, RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import { followUpTitleKey } from "@/lib/follow-ups/duplicates";
import type { NextStepSuggestion } from "@/lib/follow-ups/parse-next-steps";
import { networkingSummary } from "@/lib/meetings/meetings";
import { validateFollowUpCreate, type FollowUpCreateInput } from "@/lib/validation/follow-ups";
import type { EntryRef } from "@/lib/workspace/types";

export const BATCH_LIMIT = LIMITS.followUpBatch;

export type RowOrigin =
  | { type: "suggestion" }
  | { type: "manual" }
  | { type: "referrer"; personId: string };

export type DraftValues = { title: string; description: string; due_date: string };

export type DraftRow = DraftValues & {
  /** Stable local key (never sent). */
  key: string;
  origin: RowOrigin;
  /** The linked entry; the meeting's person by default. */
  entity: EntryRef | null;
  selected: boolean;
  /** Generated on the first valid submission; then kept. */
  id: string | null;
  /** Proposal details (suggestions only). */
  titleShortened: boolean;
  checkedInSource: boolean;
  looksLikeHeading: boolean;
  occurrences: number;
  /** Changed by the user since it was proposed or added. */
  edited: boolean;
};

const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";

export type MeetingRef = Pick<NoteRow, "id" | "entity_id">;

function blankRow(key: string, origin: RowOrigin, entity: EntryRef | null, values: Partial<DraftValues> = {}): DraftRow {
  return {
    key, origin, entity, selected: false, id: null,
    title: "", description: "", due_date: "", ...values,
    titleShortened: false, checkedInSource: false, looksLikeHeading: false, occurrences: 1, edited: false,
  };
}

/**
 * Field errors of a row as the server would report them (title, description,
 * due date), plus a missing or deleted linked entry. `entryExists` tells
 * whether an id is still among the loaded entries.
 */
export function rowErrors(row: DraftRow, entryExists: (id: string) => boolean): Record<string, string> {
  const errors: Record<string, string> = {};
  const result = validateFollowUpCreate({
    id: PLACEHOLDER_ID,
    entity_id: row.entity?.id ?? PLACEHOLDER_ID,
    entity_kind: row.entity?.kind ?? "person",
    title: row.title,
    description: row.description,
    due_date: row.due_date,
    meeting_note_id: null,
    meeting_person_id: null,
  });
  if (!result.ok) {
    for (const field of ["title", "description", "due_date"] as const) {
      if (result.errors[field]) errors[field] = result.errors[field];
    }
  }
  const length = row.description.trim().length;
  if (length > LIMITS.longText) {
    // Never shortened automatically: the user decides what to keep.
    errors.description =
      `Too long: ${length.toLocaleString("en-US")} characters, at most ${LIMITS.longText.toLocaleString("en-US")}. ` +
      "Shorten it before creating (the meeting notes keep the full text).";
  }
  if (!row.entity) errors.entity_id = "Choose an entry";
  else if (!entryExists(row.entity.id)) errors.entity_id = "This entry no longer exists. Choose another one.";
  return errors;
}

// -----------------------------------------------------------------------------
// Duplicate warnings (advisory; aggressive normalization is used ONLY here)
// -----------------------------------------------------------------------------

export type RowDuplicates = {
  /** Follow-ups from this meeting (open or completed, any entry) with the same title. */
  fromMeeting: FollowUpRow[];
  /** Other OPEN follow-ups of the row's linked entry with the same title. */
  onEntry: FollowUpRow[];
  /** Keys of other selected rows with the same title and linked entry. */
  inBatch: string[];
};

export const NO_DUPLICATES: RowDuplicates = { fromMeeting: [], onEntry: [], inBatch: [] };

export const hasDuplicates = (d: RowDuplicates) => d.fromMeeting.length + d.onEntry.length + d.inBatch.length > 0;

/**
 * Warnings for each row in `rows` (normally the selected ones). Titles are
 * compared after normalization (case, accents, punctuation, spacing); empty
 * normalized titles match nothing. `excludeIds` are the ids of the batch
 * being submitted, so a retry never warns about its own records.
 */
export function batchDuplicates(
  rows: readonly DraftRow[],
  followUps: readonly FollowUpRow[],
  meetingId: string,
  excludeIds: ReadonlySet<string> = new Set(),
): Map<string, RowDuplicates> {
  const keys = new Map(rows.map((r) => [r.key, followUpTitleKey(r.title)]));
  const result = new Map<string, RowDuplicates>();
  for (const row of rows) {
    const key = keys.get(row.key)!;
    if (!key) {
      result.set(row.key, NO_DUPLICATES);
      continue;
    }
    const candidates = followUps.filter((f) => !excludeIds.has(f.id) && followUpTitleKey(f.title) === key);
    const fromMeeting = candidates.filter((f) => f.meeting_note_id === meetingId);
    const onEntry = candidates.filter(
      (f) => !f.is_completed && row.entity && f.entity_id === row.entity.id && f.meeting_note_id !== meetingId,
    );
    const inBatch = rows
      .filter((o) => o.key !== row.key && o.entity && row.entity && o.entity.id === row.entity.id && keys.get(o.key) === key)
      .map((o) => o.key);
    result.set(row.key, { fromMeeting, onEntry, inBatch });
  }
  return result;
}

/**
 * What an acknowledgement refers to: each warned row's linked entry, title
 * and the records/rows it matches. Any change to these makes a new
 * acknowledgement necessary.
 */
export function duplicatesAckKey(rows: readonly DraftRow[], warnings: ReadonlyMap<string, RowDuplicates>): string {
  return rows
    .filter((r) => hasDuplicates(warnings.get(r.key) ?? NO_DUPLICATES))
    .map((r) => {
      const d = warnings.get(r.key)!;
      const ids = [...d.fromMeeting, ...d.onEntry].map((f) => f.id).sort().join(",");
      return [r.key, r.entity?.id ?? "", followUpTitleKey(r.title), ids, [...d.inBatch].sort().join(",")].join("\u0001");
    })
    .join("\u0000");
}

// -----------------------------------------------------------------------------
// Initial rows and selection
// -----------------------------------------------------------------------------

/**
 * One row per suggestion, linked to the meeting's person. Valid suggestions
 * are selected only when the meeting has no follow-ups yet, there are at
 * most 50 of them, and they neither look like a heading nor match an
 * existing follow-up. Otherwise the user selects explicitly.
 */
export function initialRows(
  suggestions: readonly NextStepSuggestion[],
  person: EntryRef,
  context: { meetingId: string; followUps: readonly FollowUpRow[] },
  makeKey: () => string,
): DraftRow[] {
  const rows = suggestions.map((s) => ({
    ...blankRow(makeKey(), { type: "suggestion" }, person, { title: s.title, description: s.description }),
    titleShortened: s.titleShortened,
    checkedInSource: s.checkedInSource,
    looksLikeHeading: s.looksLikeHeading,
    occurrences: s.occurrences,
  }));
  const hasMeetingFollowUps = context.followUps.some((f) => f.meeting_note_id === context.meetingId);
  if (hasMeetingFollowUps || rows.length > BATCH_LIMIT) return rows;
  const warnings = batchDuplicates(rows, context.followUps, context.meetingId);
  return rows.map((r) => {
    const d = warnings.get(r.key) ?? NO_DUPLICATES;
    const matchesExisting = d.fromMeeting.length + d.onEntry.length > 0;
    const valid = Object.keys(rowErrors(r, () => true)).length === 0;
    return { ...r, selected: valid && !r.looksLikeHeading && !matchesExisting };
  });
}

export function manualRow(key: string, person: EntryRef): DraftRow {
  return { ...blankRow(key, { type: "manual" }, person), selected: true };
}

/** Applies an edit; marks the row as changed by the user. */
export function editRow(row: DraftRow, patch: Partial<DraftValues> & { entity?: EntryRef | null }): DraftRow {
  return { ...row, ...patch, edited: true };
}

export type SelectionInfo = {
  selected: number;
  /** Rows that could be selected now (not created, not frozen). */
  selectable: number;
  /** Another row may be selected without exceeding the limit. */
  canSelectMore: boolean;
  /** "Select all" stays within the limit. */
  canSelectAll: boolean;
};

export function selectionInfo(rows: readonly DraftRow[], isSelectable: (row: DraftRow) => boolean): SelectionInfo {
  const selectable = rows.filter(isSelectable);
  const selected = selectable.filter((r) => r.selected).length;
  return {
    selected,
    selectable: selectable.length,
    canSelectMore: selected < BATCH_LIMIT,
    canSelectAll: selectable.length <= BATCH_LIMIT,
  };
}

/**
 * Selects every selectable row — only when that stays within the batch
 * limit; with more rows nothing changes (the user selects explicitly, never
 * "the first 50").
 */
export function selectAll(rows: readonly DraftRow[], isSelectable: (row: DraftRow) => boolean): DraftRow[] {
  if (rows.filter(isSelectable).length > BATCH_LIMIT) return [...rows];
  return rows.map((r) => (isSelectable(r) ? { ...r, selected: true } : r));
}

export function clearSelection(rows: readonly DraftRow[], isSelectable: (row: DraftRow) => boolean): DraftRow[] {
  return rows.map((r) => (isSelectable(r) ? { ...r, selected: false } : r));
}

/** Selecting a row is refused at the limit; unselecting always works. */
export function toggleRow(rows: readonly DraftRow[], key: string, isSelectable: (row: DraftRow) => boolean): DraftRow[] {
  const info = selectionInfo(rows, isSelectable);
  return rows.map((r) => {
    if (r.key !== key || !isSelectable(r)) return r;
    if (!r.selected && !info.canSelectMore) return r;
    return { ...r, selected: !r.selected };
  });
}

// -----------------------------------------------------------------------------
// Building the batch
// -----------------------------------------------------------------------------

export type BuiltBatch =
  | { ok: true; rows: DraftRow[]; items: FollowUpCreateInput[]; keys: string[] }
  | { ok: false; errors: Record<string, Record<string, string>>; message: string };

/**
 * Validates the selected rows and builds the payload: each row keeps its id
 * or, only when the whole batch is valid, gets a new one. Every item carries
 * the originating meeting. Errors are keyed by row key, then field.
 */
export function buildBatch(
  rows: readonly DraftRow[],
  selected: readonly string[],
  meeting: MeetingRef,
  makeId: () => string,
  entryExists: (id: string) => boolean,
): BuiltBatch {
  const chosen = selected.map((key) => rows.find((r) => r.key === key)).filter((r): r is DraftRow => !!r);
  if (chosen.length === 0) return { ok: false, errors: {}, message: "Select at least one follow-up." };
  if (chosen.length > BATCH_LIMIT) {
    return { ok: false, errors: {}, message: `Select at most ${BATCH_LIMIT} follow-ups at a time.` };
  }
  const errors: Record<string, Record<string, string>> = {};
  for (const row of chosen) {
    const e = rowErrors(row, entryExists);
    if (Object.keys(e).length > 0) errors[row.key] = e;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors, message: "Check the highlighted follow-ups." };

  const withIds = new Map(chosen.map((r) => [r.key, r.id ? r : { ...r, id: makeId() }]));
  const items: FollowUpCreateInput[] = [];
  for (const row of withIds.values()) {
    const result = validateFollowUpCreate({
      id: row.id,
      entity_id: row.entity!.id,
      entity_kind: row.entity!.kind,
      title: row.title,
      description: row.description,
      due_date: row.due_date,
      meeting_note_id: meeting.id,
      meeting_person_id: meeting.entity_id,
    });
    if (!result.ok) return { ok: false, errors: { [row.key]: result.errors }, message: "Check the highlighted follow-ups." };
    items.push(result.value);
  }
  return {
    ok: true,
    rows: rows.map((r) => withIds.get(r.key) ?? r),
    items,
    keys: [...withIds.keys()],
  };
}

/** Maps the server's `<index>.<field>` errors back to row keys. */
export function errorsByRow(keys: readonly string[], fieldErrors: Record<string, string>): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const [path, message] of Object.entries(fieldErrors)) {
    const match = /^(\d+)\.(.+)$/.exec(path);
    if (!match) continue;
    const key = keys[Number(match[1])];
    if (!key) continue;
    (result[key] ??= {})[match[2]] = message;
  }
  return result;
}

// -----------------------------------------------------------------------------
// Referrers (thank-you follow-ups)
// -----------------------------------------------------------------------------

export type ReferralKind = "recommended" | "introduced_me_to";

export type Referrer = { person: EntryRef; kinds: ReferralKind[] };

/**
 * People who recommended or introduced the meeting's person (incoming
 * "Recommended" / "Introduced me to" relationships — the networking
 * summary's rules), one entry per person, in the order first recorded.
 * Other relationship types and non-person sources are ignored.
 */
export function eligibleReferrers(
  personId: string,
  data: { notes: readonly NoteRow[]; relationships: readonly RelationshipRow[] },
  typesById: ReadonlyMap<string, RelationshipTypeRow>,
  entries: ReadonlyMap<string, EntryRef>,
): Referrer[] {
  const byPerson = new Map<string, Referrer>();
  for (const { relationship, otherId } of networkingSummary(personId, data, typesById, null).referredBy) {
    const entry = entries.get(otherId);
    if (!entry || entry.kind !== "person" || otherId === personId) continue;
    const kind = typesById.get(relationship.type_id!)?.key as ReferralKind;
    const referrer = byPerson.get(otherId) ?? { person: entry, kinds: [] };
    if (!referrer.kinds.includes(kind)) referrer.kinds.push(kind);
    byPerson.set(otherId, referrer);
  }
  return [...byPerson.values()];
}

/** "recommended Jane Doe", "introduced you to Jane Doe", or both. */
export function referralPhrase(kinds: readonly ReferralKind[], personName: string): string {
  const recommended = kinds.includes("recommended");
  const introduced = kinds.includes("introduced_me_to");
  if (recommended && introduced) return `recommended and introduced you to ${personName}`;
  return introduced ? `introduced you to ${personName}` : `recommended ${personName}`;
}

/** The proposed thank-you title (editable before creation). */
export function thankYouTitle(referrer: Referrer, personName: string): string {
  const introduced = referrer.kinds.includes("introduced_me_to");
  const recommended = referrer.kinds.includes("recommended");
  const what = introduced && !recommended ? `the introduction to ${personName}` : `recommending ${personName}`;
  return `Thank ${referrer.person.name} for ${what}`;
}

export function referrerRow(key: string, referrer: Referrer, personName: string): DraftRow {
  return {
    ...blankRow(key, { type: "referrer", personId: referrer.person.id }, referrer.person, {
      title: thankYouTitle(referrer, personName),
    }),
    selected: true,
  };
}

/** The row already added for this referrer, if any (repeated clicks add nothing). */
export function findReferrerRow(rows: readonly DraftRow[], personId: string): DraftRow | undefined {
  return rows.find((r) => r.origin.type === "referrer" && r.origin.personId === personId);
}

