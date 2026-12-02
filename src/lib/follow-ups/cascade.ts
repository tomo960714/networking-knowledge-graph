/**
 * What deleting entries or a meeting does to follow-ups — the database's
 * cascades, mirrored for the workspace reducer AND the deletion
 * confirmations, so both always apply the same rules:
 *
 * - Deleting an entry deletes the follow-ups linked to it
 *   (follow_ups_entity_fkey ON DELETE CASCADE).
 * - Deleting a person deletes their meetings; follow-ups that originate from
 *   one of those meetings but are linked to a SURVIVING entry keep everything
 *   except the meeting reference (follow_ups_meeting_fkey ON DELETE SET NULL
 *   of meeting_note_id and meeting_person_id).
 * - Deleting a meeting note clears the reference the same way.
 *
 * A follow-up that is deleted is never also counted as losing its meeting.
 * Nothing here sets updated_at: a locally cleared reference keeps the old
 * value until the next refresh from the server (accepted limitation).
 */

import type { FollowUpRow, NoteRow } from "@/lib/db/database.types";

export type FollowUpCascade = {
  /** Follow-ups that are deleted. */
  deleted: ReadonlySet<string>;
  /** Follow-ups that are kept but lose their originating-meeting reference. */
  clearedMeeting: ReadonlySet<string>;
};

/** Effect of deleting these entries (one entry, a task subtree, …). */
export function entryRemovalCascade(
  followUps: readonly FollowUpRow[],
  notes: readonly Pick<NoteRow, "id" | "entity_id">[],
  removedEntryIds: Iterable<string>,
): FollowUpCascade {
  const ids = new Set(removedEntryIds);
  const removedNotes = new Set(notes.filter((n) => ids.has(n.entity_id)).map((n) => n.id));
  const deleted = new Set<string>();
  const clearedMeeting = new Set<string>();
  for (const f of followUps) {
    if (ids.has(f.entity_id)) deleted.add(f.id);
    else if (
      (f.meeting_person_id !== null && ids.has(f.meeting_person_id)) ||
      (f.meeting_note_id !== null && removedNotes.has(f.meeting_note_id))
    ) {
      clearedMeeting.add(f.id);
    }
  }
  return { deleted, clearedMeeting };
}

/** Effect of deleting one note: follow-ups from it keep everything except the meeting reference. */
export function noteRemovalCascade(followUps: readonly FollowUpRow[], noteId: string): FollowUpCascade {
  return {
    deleted: new Set(),
    clearedMeeting: new Set(followUps.filter((f) => f.meeting_note_id === noteId).map((f) => f.id)),
  };
}

/** Mirrors ON DELETE SET NULL of follow_ups_meeting_fkey: only the meeting reference is cleared. */
export function clearMeeting(f: FollowUpRow): FollowUpRow {
  return { ...f, meeting_note_id: null, meeting_person_id: null };
}

export function applyFollowUpCascade(followUps: readonly FollowUpRow[], cascade: FollowUpCascade): FollowUpRow[] {
  return followUps
    .filter((f) => !cascade.deleted.has(f.id))
    .map((f) => (cascade.clearedMeeting.has(f.id) ? clearMeeting(f) : f));
}
