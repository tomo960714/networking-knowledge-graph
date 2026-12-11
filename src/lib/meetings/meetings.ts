/**
 * Pure helpers for meeting notes and the relationships they produced.
 * Meetings are notes of kind "meeting" that belong to a person; a
 * relationship may reference a meeting of its SOURCE person (enforced by the
 * database, mirrored here so the interface only offers valid choices).
 */

import type { EntityKind } from "@/lib/db/constants";
import type { NoteRow, RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import type { IsoDate } from "@/lib/dates/local-date";

/** Built-in types that mean "recommended or introduced (to me)". */
export const REFERRAL_TYPE_KEYS = ["recommended", "introduced_me_to"] as const;

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "2026-11-15" → "15 Nov 2026". */
export function formatNoteDate(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? isoDate : DATE_FORMAT.format(date);
}

const PREVIEW_LENGTH = 60;

/** First non-empty line of a text, shortened. */
export function firstLine(text: string | null | undefined, max = PREVIEW_LENGTH): string | null {
  const line = (text ?? "").split(/\r?\n/).map((l) => l.replace(/^[\s\-*•]+/, "").trim()).find((l) => l.length > 0);
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** "15 Nov 2026 — <first line of topics>", or "Meeting — 15 Nov 2026" without topics. */
export function meetingLabel(note: Pick<NoteRow, "note_date" | "topics">): string {
  const date = formatNoteDate(note.note_date);
  const topic = firstLine(note.topics);
  return topic ? `${date} — ${topic}` : `Meeting — ${date}`;
}

/**
 * Deterministic newest-first order for notes and meetings: recorded date
 * (date-only, compared as text), then creation time, then id. Never uses
 * `updated_at`. Shared by the dashboard and meeting preparation.
 */
export function compareNotesNewestFirst(a: NoteRow, b: NoteRow): number {
  return b.note_date.localeCompare(a.note_date) || b.created_at.localeCompare(a.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const newestFirst = (a: NoteRow, b: NoteRow) =>
  b.note_date.localeCompare(a.note_date) || b.created_at.localeCompare(a.created_at);

/**
 * Meetings a relationship with this source may reference: only meeting notes
 * of that person (none for a task or company source).
 */
export function eligibleMeetings(notes: readonly NoteRow[], source: { id: string; kind: EntityKind }): NoteRow[] {
  if (source.kind !== "person") return [];
  return notes.filter((n) => n.kind === "meeting" && n.entity_id === source.id).sort(newestFirst);
}

/** Relationships that reference the meeting, oldest first. */
export function relationshipsFromMeeting(relationships: readonly RelationshipRow[], noteId: string): RelationshipRow[] {
  return relationships.filter((r) => r.source_note_id === noteId);
}

/** The originating meeting of a relationship, if it is linked and loaded. */
export function originMeeting(relationship: Pick<RelationshipRow, "source_note_id">, notesById: ReadonlyMap<string, NoteRow>): NoteRow | null {
  return relationship.source_note_id ? (notesById.get(relationship.source_note_id) ?? null) : null;
}

export function isReferralType(type: RelationshipTypeRow | undefined): boolean {
  return !!type?.key && (REFERRAL_TYPE_KEYS as readonly string[]).includes(type.key);
}

export type Referral = { relationship: RelationshipRow; otherId: string; meeting: NoteRow | null };

export type NetworkingSummary = {
  /** People who recommended or introduced this person (incoming referrals). */
  referredBy: Referral[];
  /** Entries this person recommended or introduced (outgoing referrals). */
  referred: Referral[];
  /**
   * The most recent meeting dated today or earlier (a future-dated meeting has
   * not happened yet). Null without such a meeting, or while today's date is
   * unknown (server rendering).
   */
  latestMeeting: NoteRow | null;
  /** Next steps of the latest meeting (text as entered), if any. */
  latestNextSteps: string | null;
};

/**
 * A compact summary of a person's networking situation, built from existing
 * data. `today` is the browser's local calendar date (null while it is
 * unknown); only the latest meeting depends on it, referrals never do.
 */
export function networkingSummary(
  personId: string,
  data: { notes: readonly NoteRow[]; relationships: readonly RelationshipRow[] },
  typesById: ReadonlyMap<string, RelationshipTypeRow>,
  today: IsoDate | null,
): NetworkingSummary {
  const notesById = new Map(data.notes.map((n) => [n.id, n]));
  const referredBy: Referral[] = [];
  const referred: Referral[] = [];
  for (const r of data.relationships) {
    if (!r.is_directed || !r.type_id || !isReferralType(typesById.get(r.type_id))) continue;
    if (r.target_id === personId) referredBy.push({ relationship: r, otherId: r.source_id, meeting: originMeeting(r, notesById) });
    else if (r.source_id === personId) referred.push({ relationship: r, otherId: r.target_id, meeting: originMeeting(r, notesById) });
  }
  let latestMeeting: NoteRow | null = null;
  if (today !== null) {
    for (const n of data.notes) {
      if (n.kind !== "meeting" || n.entity_id !== personId || n.note_date > today) continue;
      if (!latestMeeting || compareNotesNewestFirst(n, latestMeeting) < 0) latestMeeting = n;
    }
  }
  const steps = latestMeeting?.next_steps?.trim();
  return { referredBy, referred, latestMeeting, latestNextSteps: steps ? steps : null };
}
