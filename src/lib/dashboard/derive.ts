/**
 * Everything the dashboard shows, derived from the loaded workspace (pure;
 * no React, no requests). Recomputed whenever the workspace or "today"
 * changes; nothing derived is stored anywhere.
 *
 * Two parts:
 * - deriveDatedDashboard(data, today): what depends on the local calendar
 *   date (follow-up sections, reconnect suggestions, recent meetings). The
 *   browser computes it after hydration (the server does not know the
 *   user's time zone).
 * - derivePeopleOverview(data, typesById): what does not (recommended
 *   contacts, contact status counts, the empty-workspace check), so it can
 *   be rendered on the server too.
 *
 * Date windows (calendar dates, see src/lib/dates/local-date.ts):
 * - Overdue: open, due_date < today.
 * - Next 7 days: open, today ≤ due_date ≤ today + 6.
 * - Later: open, due_date > today + 6 (counted only).
 * - No due date: open, due_date null.
 * - Recently completed: completed, and completed_at falls on a local
 *   calendar date from today − 13 to today (14 days, both inclusive). A
 *   completion on a FUTURE local date (a wrong clock somewhere) is left out;
 *   one later than "now" but still today counts. The timestamp itself is
 *   shown and sorted as stored.
 * - Reconnect: Connected or Met; no OPEN follow-up linked directly to the
 *   person (with or without due date); and the latest recorded MEETING is
 *   at least 90 calendar days ago, or none is recorded. A meeting dated in
 *   the future counts as recorded contact (the person is not suggested).
 *   Ordinary notes, entry and relationship dates never count as contact.
 * - Recent meetings: the five newest meeting notes dated today or earlier.
 */

import {
  addDays, daysBetween, localDateOf, systemCalendar, upcomingWindow, type IsoDate, type LocalCalendar,
} from "@/lib/dates/local-date";
import { CONTACT_STATUSES, type ContactStatus } from "@/lib/db/constants";
import type { FollowUpRow, NoteRow, PersonRow, RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import { groupFollowUps } from "@/lib/follow-ups/grouping";
import { isReferralType } from "@/lib/meetings/meetings";
import type { WorkspaceData } from "@/lib/workspace/types";

export const RECENTLY_COMPLETED_DAYS = 14;
export const RECONNECT_AFTER_DAYS = 90;
export const RECENT_MEETING_COUNT = 5;
/** Long lists show this many rows until "Show all". */
export const LIST_PREVIEW = 10;

export type DashboardFollowUpSection = "overdue" | "upcoming" | "undated" | "completed";

/** Where a follow-up appears on the dashboard: a section, the "later" count, or nowhere. */
export type DashboardPlacement = DashboardFollowUpSection | "later" | "hidden";

/** First local calendar date of the "recently completed" window. */
export const completedWindowStart = (today: IsoDate): IsoDate => addDays(today, -(RECENTLY_COMPLETED_DAYS - 1));

export function dashboardPlacement(
  f: Pick<FollowUpRow, "is_completed" | "completed_at" | "due_date">,
  today: IsoDate,
  calendar: LocalCalendar = systemCalendar,
): DashboardPlacement {
  if (f.is_completed) {
    const date = f.completed_at ? localDateOf(f.completed_at, calendar) : null;
    return date !== null && date >= completedWindowStart(today) && date <= today ? "completed" : "hidden";
  }
  if (f.due_date === null) return "undated";
  if (f.due_date < today) return "overdue";
  return f.due_date <= upcomingWindow(today).to ? "upcoming" : "later";
}

// -----------------------------------------------------------------------------
// Date-dependent part
// -----------------------------------------------------------------------------

export type ReconnectSuggestion = {
  person: PersonRow;
  /** The latest recorded meeting (dated today or earlier), or null: "No meeting recorded". */
  lastMeeting: NoteRow | null;
  /** Calendar days since lastMeeting (≥ 90), or null without a meeting. */
  daysSince: number | null;
  /** The latest ordinary note: context only, never part of the rule. */
  latestNote: NoteRow | null;
};

export type RecentMeeting = { note: NoteRow; person: PersonRow };

export type DatedDashboard = {
  today: IsoDate;
  window: { from: IsoDate; to: IsoDate };
  completedFrom: IsoDate;
  followUps: Record<DashboardFollowUpSection, FollowUpRow[]>;
  /** Open follow-ups due after the 7-day window (shown as a count only). */
  later: number;
  reconnect: ReconnectSuggestion[];
  recentMeetings: RecentMeeting[];
  /** Meeting notes dated after today (not shown as "recent"). */
  futureMeetings: number;
};

/** Newest first by date, then by creation, then id (deterministic). */
const newerNote = (a: NoteRow, b: NoteRow) =>
  b.note_date.localeCompare(a.note_date) || b.created_at.localeCompare(a.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const byName = (a: PersonRow, b: PersonRow) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function deriveDatedDashboard(
  data: Pick<WorkspaceData, "people" | "notes" | "followUps">,
  today: IsoDate,
  calendar: LocalCalendar = systemCalendar,
): DatedDashboard {
  // Follow-ups: the Overview's ordering (groupFollowUps), split by the dashboard windows.
  const window = upcomingWindow(today);
  const grouped = groupFollowUps(data.followUps, today);
  const followUps: Record<DashboardFollowUpSection, FollowUpRow[]> = {
    overdue: grouped.overdue,
    upcoming: grouped.upcoming.filter((f) => f.due_date! <= window.to),
    undated: grouped.undated,
    completed: grouped.completed.filter((f) => dashboardPlacement(f, today, calendar) === "completed"),
  };
  const later = grouped.upcoming.length - followUps.upcoming.length;

  // One pass over notes and follow-ups (no per-person rescans).
  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  const latestMeeting = new Map<string, NoteRow>();
  const latestNote = new Map<string, NoteRow>();
  const pastMeetings: NoteRow[] = [];
  let futureMeetings = 0;
  for (const n of data.notes) {
    if (n.entity_kind !== "person" || !peopleById.has(n.entity_id)) continue;
    const latest = n.kind === "meeting" ? latestMeeting : latestNote;
    const current = latest.get(n.entity_id);
    if (!current || newerNote(n, current) < 0) latest.set(n.entity_id, n);
    if (n.kind === "meeting") {
      if (n.note_date <= today) pastMeetings.push(n);
      else futureMeetings += 1;
    }
  }
  const withOpenFollowUp = new Set(data.followUps.filter((f) => !f.is_completed).map((f) => f.entity_id));

  const met: ReconnectSuggestion[] = [];
  const neverMet: ReconnectSuggestion[] = [];
  for (const person of data.people) {
    if (person.contact_status !== "connected" && person.contact_status !== "met") continue;
    if (withOpenFollowUp.has(person.id)) continue;
    const meeting = latestMeeting.get(person.id) ?? null;
    const note = latestNote.get(person.id) ?? null;
    if (!meeting) {
      neverMet.push({ person, lastMeeting: null, daysSince: null, latestNote: note });
      continue;
    }
    const days = daysBetween(meeting.note_date, today); // negative for a future-dated meeting
    if (days >= RECONNECT_AFTER_DAYS) met.push({ person, lastMeeting: meeting, daysSince: days, latestNote: note });
  }
  met.sort((a, b) => a.lastMeeting!.note_date.localeCompare(b.lastMeeting!.note_date) || byName(a.person, b.person));
  neverMet.sort((a, b) => byName(a.person, b.person));

  const recentMeetings = pastMeetings
    .sort(newerNote)
    .slice(0, RECENT_MEETING_COUNT)
    .map((note) => ({ note, person: peopleById.get(note.entity_id)! }));

  return {
    today, window, completedFrom: completedWindowStart(today), followUps, later,
    reconnect: [...met, ...neverMet], recentMeetings, futureMeetings,
  };
}

// -----------------------------------------------------------------------------
// Date-independent part
// -----------------------------------------------------------------------------

export type ReferralContext = {
  relationship: RelationshipRow;
  /** The entry that recommended or introduced the person. */
  referrerId: string;
  kind: "recommended" | "introduced";
  /** The originating meeting, if one is recorded and loaded. */
  meeting: NoteRow | null;
  /**
   * Recency, as a calendar date: the originating meeting's date when
   * available, otherwise the UTC date of the relationship's creation (the
   * same on server and browser). Ties on the same date are broken by the
   * relationship's creation time. updated_at is never used.
   */
  dateKey: IsoDate;
};

export type RecommendedContact = { person: PersonRow; referrals: ReferralContext[] };

export type PeopleOverview = {
  isEmptyWorkspace: boolean;
  recommended: RecommendedContact[];
  statusCounts: { status: ContactStatus; count: number }[];
  totalPeople: number;
};

const utcDate = (timestamp: string): IsoDate => {
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? "0000-00-00" : d.toISOString().slice(0, 10);
};

/** Newer referral first: date, then creation time, then id. */
const newerReferral = (a: ReferralContext, b: ReferralContext) =>
  b.dateKey.localeCompare(a.dateKey) ||
  b.relationship.created_at.localeCompare(a.relationship.created_at) ||
  (a.relationship.id < b.relationship.id ? -1 : a.relationship.id > b.relationship.id ? 1 : 0);

export function derivePeopleOverview(
  data: Pick<WorkspaceData, "tasks" | "companies" | "people" | "notes" | "relationships">,
  typesById: ReadonlyMap<string, RelationshipTypeRow>,
): PeopleOverview {
  const notesById = new Map(data.notes.map((n) => [n.id, n]));
  const recommendedIds = new Set(data.people.filter((p) => p.contact_status === "recommended").map((p) => p.id));

  // Incoming referrals of Recommended people, in one pass.
  const referrals = new Map<string, ReferralContext[]>();
  for (const r of data.relationships) {
    if (!recommendedIds.has(r.target_id) || !r.is_directed || !r.type_id) continue;
    const type = typesById.get(r.type_id);
    if (!isReferralType(type)) continue;
    const meeting = r.source_note_id ? (notesById.get(r.source_note_id) ?? null) : null;
    const context: ReferralContext = {
      relationship: r,
      referrerId: r.source_id,
      kind: type!.key === "recommended" ? "recommended" : "introduced",
      meeting,
      dateKey: meeting ? meeting.note_date : utcDate(r.created_at),
    };
    referrals.set(r.target_id, [...(referrals.get(r.target_id) ?? []), context]);
  }

  const withContext: RecommendedContact[] = [];
  const withoutContext: RecommendedContact[] = [];
  for (const person of data.people) {
    if (!recommendedIds.has(person.id)) continue;
    const list = (referrals.get(person.id) ?? []).sort(newerReferral);
    (list.length > 0 ? withContext : withoutContext).push({ person, referrals: list });
  }
  withContext.sort((a, b) => newerReferral(a.referrals[0], b.referrals[0]) || byName(a.person, b.person));
  withoutContext.sort((a, b) => byName(a.person, b.person));

  const counts = new Map<ContactStatus, number>(CONTACT_STATUSES.map((s) => [s, 0]));
  for (const p of data.people) counts.set(p.contact_status, (counts.get(p.contact_status) ?? 0) + 1);

  return {
    isEmptyWorkspace: data.tasks.length === 0 && data.companies.length === 0 && data.people.length === 0,
    recommended: [...withContext, ...withoutContext],
    statusCounts: CONTACT_STATUSES.map((status) => ({ status, count: counts.get(status) ?? 0 })),
    totalPeople: data.people.length,
  };
}
