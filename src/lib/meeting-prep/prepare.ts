/**
 * Meeting preparation for one person: a read-only selection of recorded
 * data, never a separate document.
 *
 * - `selectPreparation(data, personId)` runs on the SERVER after the usual
 *   workspace load. It picks only the selected person's context (their
 *   meetings and notes, relevant follow-ups, direct relationships) and turns
 *   everything else into narrow references (id, kind, name; for another
 *   person's meeting: id, owner, date, label). Only this object reaches the
 *   browser. It is date-independent.
 * - `derivePreparation(records, today)` runs in the BROWSER with the local
 *   calendar date: past / future meetings, the meeting summary, open
 *   follow-up groups and completed-since-the-last-meeting.
 *
 * Meetings are structured meeting notes only; ordinary notes, relationship
 * dates and modification times never count as contact. Dates are
 * date-only strings compared as text (never converted to UTC timestamps).
 */

import { daysBetween, localDateOf, systemCalendar, type IsoDate, type LocalCalendar } from "@/lib/dates/local-date";
import type { ConfidenceLevel, EntityKind } from "@/lib/db/constants";
import type { FollowUpRow, NoteRow, PersonRow, RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import { groupFollowUps } from "@/lib/follow-ups/grouping";
import { describeRelationship, type Arrow } from "@/lib/relationships/describe";
import { compareNotesNewestFirst, isReferralType, meetingLabel } from "@/lib/meetings/meetings";
import type { WorkspaceData } from "@/lib/workspace/types";

/** A link target: enough to name and open an entry, nothing more. */
export type EntryLink = { id: string; kind: EntityKind; name: string };

/** A meeting referenced from this page (possibly another person's): no content. */
export type MeetingRef = { id: string; personId: string; personName: string; date: IsoDate; label: string };

export type PrepRelation = {
  id: string;
  /** "Works at", "Knows · College friend", or a custom label. */
  label: string;
  /** From the selected person's perspective. */
  direction: Arrow;
  confidence: ConfidenceLevel;
  description: string | null;
  meeting: MeetingRef | null;
  /** Set for recommended / introduced_me_to relationships. */
  referral: "recommended" | "introduced" | null;
};

export type CounterpartGroup = {
  counterpart: EntryLink;
  /** Task ancestry from the root, ending with the task itself (tasks only). */
  path: string[] | null;
  relations: PrepRelation[];
};

export type PrepFollowUp = {
  row: FollowUpRow;
  /** The entry it is linked to (null if not loaded). */
  entry: EntryLink | null;
  /** Its originating meeting, with the meeting's real owner. */
  meeting: MeetingRef | null;
};

export type PrepRecords = {
  person: Pick<
    PersonRow,
    "id" | "name" | "job_title" | "linkedin_url" | "contact_status" | "is_networking_contact" | "is_career_inspiration"
  >;
  tags: string[];
  /** All of the person's meetings (full content), newest first. */
  meetings: NoteRow[];
  /** All of the person's ordinary notes, newest first. */
  notes: NoteRow[];
  /** Open and completed follow-ups linked to the person OR from a meeting with them (each once). */
  followUps: PrepFollowUp[];
  referrals: { incoming: CounterpartGroup[]; outgoing: CounterpartGroup[] };
  companies: CounterpartGroup[];
  capabilities: CounterpartGroup[];
  /** Other direct person relationships (referrals excluded). */
  people: CounterpartGroup[];
};

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byCounterpartName = (a: CounterpartGroup, b: CounterpartGroup) =>
  a.counterpart.name.localeCompare(b.counterpart.name, "en", { sensitivity: "base" }) || byId(a.counterpart, b.counterpart);

type Selectable = Pick<
  WorkspaceData,
  "tasks" | "companies" | "people" | "relationships" | "relationshipTypes" | "tags" | "entityTags" | "notes" | "followUps"
>;

/** The selected person's preparation records, or null if the person is not in the (RLS-filtered) load. */
export function selectPreparation(data: Selectable, personId: string): PrepRecords | null {
  const person = data.people.find((p) => p.id === personId);
  if (!person) return null;

  const entries = new Map<string, EntryLink>();
  for (const list of [data.tasks, data.companies, data.people] as const) {
    for (const e of list) entries.set(e.id, { id: e.id, kind: e.kind, name: e.name });
  }
  const tasksById = new Map(data.tasks.map((t) => [t.id, t]));
  const typesById = new Map<string, RelationshipTypeRow>(data.relationshipTypes.map((t) => [t.id, t]));
  const notesById = new Map(data.notes.map((n) => [n.id, n]));
  const tagNames = new Map(data.tags.map((t) => [t.id, t.name]));

  const meetingRef = (noteId: string | null): MeetingRef | null => {
    const note = noteId ? notesById.get(noteId) : undefined;
    if (!note || note.kind !== "meeting") return null;
    return {
      id: note.id,
      personId: note.entity_id,
      personName: entries.get(note.entity_id)?.name ?? "Unknown person",
      date: note.note_date,
      label: meetingLabel(note),
    };
  };

  const tags = data.entityTags
    .filter((t) => t.entity_id === personId)
    .map((t) => tagNames.get(t.tag_id))
    .filter((n): n is string => !!n)
    .sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));

  const meetings: NoteRow[] = [];
  const notes: NoteRow[] = [];
  for (const n of data.notes) {
    if (n.entity_id !== personId) continue;
    (n.kind === "meeting" ? meetings : notes).push(n);
  }
  meetings.sort(compareNotesNewestFirst);
  notes.sort(compareNotesNewestFirst);

  // One filter, so a follow-up that is both linked to the person and from their meeting appears once.
  const followUps: PrepFollowUp[] = data.followUps
    .filter((f) => f.entity_id === personId || f.meeting_person_id === personId)
    .map((row) => ({ row, entry: entries.get(row.entity_id) ?? null, meeting: meetingRef(row.meeting_note_id) }));

  // Direct relationships, grouped by counterpart per section.
  const sections = {
    incoming: new Map<string, CounterpartGroup>(),
    outgoing: new Map<string, CounterpartGroup>(),
    companies: new Map<string, CounterpartGroup>(),
    capabilities: new Map<string, CounterpartGroup>(),
    people: new Map<string, CounterpartGroup>(),
  };
  const taskPath = (taskId: string) => {
    const path: string[] = [];
    const seen = new Set<string>();
    let current = tasksById.get(taskId);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      path.unshift(current.name);
      current = current.parent_id ? tasksById.get(current.parent_id) : undefined;
    }
    return path;
  };
  const add = (section: Map<string, CounterpartGroup>, counterpartId: string, relation: PrepRelation) => {
    let group = section.get(counterpartId);
    if (!group) {
      const counterpart = entries.get(counterpartId);
      if (!counterpart) return; // not loaded: nothing to name or open
      group = { counterpart, path: counterpart.kind === "task" ? taskPath(counterpart.id) : null, relations: [] };
      section.set(counterpartId, group);
    }
    group.relations.push(relation);
  };

  const relevant: RelationshipRow[] = data.relationships
    .filter((r) => (r.source_id === personId) !== (r.target_id === personId)) // direct, not a self-loop
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || byId(a, b));
  for (const r of relevant) {
    const view = describeRelationship(r, personId, typesById);
    const type = r.type_id ? typesById.get(r.type_id) : undefined;
    const isReferral = r.is_directed && isReferralType(type);
    const relation: PrepRelation = {
      id: r.id,
      label: view.label,
      direction: view.arrow,
      confidence: r.confidence,
      description: r.description,
      // The originating meeting belongs to the relationship's source person.
      meeting: meetingRef(r.source_note_id),
      referral: isReferral ? (type!.key === "recommended" ? "recommended" : "introduced") : null,
    };
    if (view.counterpartKind === "company") add(sections.companies, view.counterpartId, relation);
    else if (view.counterpartKind === "task") add(sections.capabilities, view.counterpartId, relation);
    else if (isReferral) add(view.arrow === "in" ? sections.incoming : sections.outgoing, view.counterpartId, relation);
    else add(sections.people, view.counterpartId, relation);
  }
  const sorted = (m: Map<string, CounterpartGroup>) => [...m.values()].sort(byCounterpartName);

  return {
    person: {
      id: person.id,
      name: person.name,
      job_title: person.job_title,
      linkedin_url: person.linkedin_url,
      contact_status: person.contact_status,
      is_networking_contact: person.is_networking_contact,
      is_career_inspiration: person.is_career_inspiration,
    },
    tags,
    meetings,
    notes,
    followUps,
    referrals: { incoming: sorted(sections.incoming), outgoing: sorted(sections.outgoing) },
    companies: sorted(sections.companies),
    capabilities: sorted(sections.capabilities),
    people: sorted(sections.people),
  };
}

export type MeetingSummary =
  | { kind: "none" }
  | { kind: "future-only"; total: number; futureCount: number; nextFuture: IsoDate }
  | {
      kind: "past";
      total: number;
      lastPast: NoteRow;
      daysSince: number;
      futureCount: number;
      nextFuture: IsoDate | null;
    };

export type DerivedPreparation = {
  today: IsoDate;
  summary: MeetingSummary;
  /** The most recent meeting dated today or earlier. */
  lastPast: NoteRow | null;
  /** Older past meetings, newest first. */
  earlier: NoteRow[];
  /** Meetings dated after today, earliest first. */
  future: NoteRow[];
  open: { overdue: PrepFollowUp[]; upcoming: PrepFollowUp[]; undated: PrepFollowUp[] };
  openCount: number;
  /** Completed on or after the last past meeting's date (inclusive) and not after today; null = no past meeting. */
  completedSince: { from: IsoDate; items: PrepFollowUp[] } | null;
};

export function derivePreparation(
  records: Pick<PrepRecords, "meetings" | "followUps">,
  today: IsoDate,
  calendar: LocalCalendar = systemCalendar,
): DerivedPreparation {
  const past = records.meetings.filter((m) => m.note_date <= today); // already newest first
  const future = records.meetings.filter((m) => m.note_date > today).reverse();
  const [lastPast = null, ...earlier] = past;
  const total = records.meetings.length;
  const nextFuture = future[0]?.note_date ?? null;
  const summary: MeetingSummary =
    total === 0
      ? { kind: "none" }
      : lastPast === null
        ? { kind: "future-only", total, futureCount: future.length, nextFuture: nextFuture! }
        : { kind: "past", total, lastPast, daysSince: daysBetween(lastPast.note_date, today), futureCount: future.length, nextFuture };

  const byRow = new Map(records.followUps.map((f) => [f.row.id, f]));
  const groups = groupFollowUps(records.followUps.map((f) => f.row), today);
  const wrap = (rows: FollowUpRow[]) => rows.map((r) => byRow.get(r.id)!);

  let completedSince: DerivedPreparation["completedSince"] = null;
  if (lastPast) {
    const from = lastPast.note_date;
    const items = wrap(
      groups.completed.filter((r) => {
        const day = r.completed_at ? localDateOf(r.completed_at, calendar) : null;
        return day !== null && day >= from && day <= today;
      }),
    );
    if (items.length > 0) completedSince = { from, items };
  }

  const open = { overdue: wrap(groups.overdue), upcoming: wrap(groups.upcoming), undated: wrap(groups.undated) };
  return {
    today,
    summary,
    lastPast,
    earlier,
    future,
    open,
    openCount: open.overdue.length + open.upcoming.length + open.undated.length,
    completedSince,
  };
}
