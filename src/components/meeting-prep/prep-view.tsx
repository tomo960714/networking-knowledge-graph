"use client";

/**
 * The meeting preparation page for one person: a read-only view of recorded
 * data (selected on the server, see src/lib/meeting-prep/prepare.ts). Nothing
 * here changes data — every row links to the existing interface that owns
 * it. Date-dependent parts (meeting summary, past / future split, follow-up
 * groups, completed since the last meeting) appear once the browser's local
 * date is known and update at local midnight.
 *
 * Order: identity and meeting summary, open follow-ups, most recent meeting,
 * future-dated meeting records, recommendations and introductions,
 * companies and capabilities, earlier meetings, notes, other people,
 * completed since the last meeting. Printing includes everything, also what
 * is collapsed on screen (see globals.css).
 */

import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ExternalLink, Printer } from "lucide-react";
import { CONFIDENCE_LABEL } from "@/components/connections/add-connection";
import { STATUS_LABEL } from "@/components/entries/overviews";
import { useLocalToday } from "@/components/follow-ups/use-local-today";
import { Button } from "@/components/ui/button";
import { formatCalendarDate } from "@/lib/dates/local-date";
import type { NoteRow } from "@/lib/db/database.types";
import { completedLabel, dueLabel } from "@/lib/follow-ups/grouping";
import { personHref } from "@/lib/meeting-prep/href";
import {
  derivePreparation, type CounterpartGroup, type DerivedPreparation, type EntryLink, type MeetingRef, type PrepFollowUp,
  type PrepRecords, type PrepRelation,
} from "@/lib/meeting-prep/prepare";
import { meetingLabel } from "@/lib/meetings/meetings";
import { isOpenableUrl } from "@/lib/urls";
import { KIND_LABEL, SECTION_PATH } from "@/lib/workspace/types";
import { ClampedText, Disclosure, Muted, PrepSection, PreviewList } from "./prep-parts";

export const NOTES_PREVIEW = 3;
export const PEOPLE_PREVIEW = 10;
export const COMPLETED_PREVIEW = 10;

const entryHref = (e: Pick<EntryLink, "id" | "kind">) => `${SECTION_PATH[e.kind]}?selected=${encodeURIComponent(e.id)}`;
/** A meeting opens in its owner's Notes tab (another person's, for a referral recorded with them). */
const noteHref = (personId: string, noteId: string) =>
  `/people?selected=${encodeURIComponent(personId)}&note=${encodeURIComponent(noteId)}`;
const link = "underline-offset-2 hover:underline focus-visible:underline";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ago = (days: number) => (days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);

export function MeetingPrepView({ records }: { records: PrepRecords }) {
  const today = useLocalToday();
  const derived = useMemo(() => (today ? derivePreparation(records, today) : null), [records, today]);
  const { person } = records;

  const missing = [
    records.referrals.incoming.length + records.referrals.outgoing.length === 0 && "recommendations or introductions",
    records.companies.length === 0 && "companies",
    records.capabilities.length === 0 && "capabilities",
    records.notes.length === 0 && "notes",
    records.people.length === 0 && "other people",
  ].filter((x): x is string => !!x);

  return (
    <div data-prep-scroll className="min-h-0 flex-1 overflow-y-auto">
      <article data-prep-root aria-labelledby="prep-title" className="mx-auto grid max-w-3xl gap-5 p-4 pb-10 print:max-w-none print:p-0">
        <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link href={personHref(person.id)}>
              <ArrowLeft className="size-4" aria-hidden /> Back to {person.name}
            </Link>
          </Button>
          <div className="grid justify-items-end gap-1">
            <Button type="button" size="sm" variant="outline" disabled={!derived} onClick={() => window.print()}>
              <Printer className="size-4" aria-hidden /> Print or save as PDF
            </Button>
            <p className="max-w-64 text-right text-xs text-muted-foreground">
              Prints everything on this page, including collapsed sections. Choose “Save as PDF” in the print dialog to keep a copy.
            </p>
          </div>
        </div>

        <Overview records={records} derived={derived} today={today} />
        <OpenFollowUps name={person.name} derived={derived} />
        <LastMeeting records={records} derived={derived} />
        {derived && derived.future.length > 0 && (
          <PrepSection
            id="prep-future"
            title="Dated in the future"
            count={derived.future.length}
            intro="Meeting records with a date after today. They are not treated as meetings that took place."
          >
            <MeetingList meetings={derived.future} personId={person.id} />
          </PrepSection>
        )}
        <Referrals records={records} />
        <EntryRelations records={records} />
        {derived && derived.earlier.length > 0 && (
          <PrepSection id="prep-earlier" title="Earlier meetings" count={derived.earlier.length}>
            <MeetingList meetings={derived.earlier} personId={person.id} />
          </PrepSection>
        )}
        {records.notes.length > 0 && <Notes records={records} />}
        {records.people.length > 0 && (
          <PrepSection id="prep-people" title="Other people" count={records.people.length} intro="Direct connections recorded with this person (recommendations and introductions are listed above).">
            <PreviewList limit={PEOPLE_PREVIEW} label="Other people" showAllLabel={(n) => `Show all ${n} people`}>
              {records.people.map((g) => (
                <CounterpartBlock key={g.counterpart.id} group={g} selfName={person.name} />
              ))}
            </PreviewList>
          </PrepSection>
        )}
        {derived?.completedSince && <CompletedSince completed={derived.completedSince} today={derived.today} />}
        {missing.length > 0 && (
          <Muted className="border-t pt-4 text-xs">
            Not recorded yet: {missing.join(", ")}. You can add connections and notes in{" "}
            <Link href={personHref(person.id)} className={link}>{person.name}’s details</Link>.
          </Muted>
        )}
      </article>
    </div>
  );
}

// --- Identity and meeting summary ---------------------------------------------------------

function Overview({ records, derived, today }: { records: PrepRecords; derived: DerivedPreparation | null; today: string | null }) {
  const { person, tags } = records;
  const facts = [
    person.job_title,
    STATUS_LABEL[person.contact_status],
    person.is_networking_contact && "Networking contact",
    person.is_career_inspiration && "Career inspiration",
  ].filter(Boolean);
  return (
    <header className="grid gap-1.5">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Meeting preparation{today && <> · prepared {formatCalendarDate(today)}</>}
      </p>
      <h1 id="prep-title" className="text-2xl font-semibold">{person.name}</h1>
      <p className="text-sm">{facts.join(" · ")}</p>
      {(tags.length > 0 || isOpenableUrl(person.linkedin_url)) && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {tags.length > 0 && <span>Tags: {tags.join(", ")}</span>}
          {isOpenableUrl(person.linkedin_url) && (
            <a href={person.linkedin_url} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 ${link}`}>
              <ExternalLink className="size-3 print:hidden" aria-hidden /> LinkedIn
              <span className="hidden print:inline">: {person.linkedin_url}</span>
            </a>
          )}
        </p>
      )}
      <p className="text-sm" data-meeting-summary>
        {derived ? <SummaryText derived={derived} /> : <span className="text-muted-foreground">Loading meetings…</span>}
      </p>
    </header>
  );
}

function SummaryText({ derived: { summary } }: { derived: DerivedPreparation }) {
  if (summary.kind === "none") return <>No meeting recorded.</>;
  const future =
    summary.futureCount > 0
      ? ` · ${plural(summary.futureCount, "record")} dated in the future (earliest ${formatCalendarDate(summary.nextFuture!)})`
      : "";
  if (summary.kind === "future-only") {
    return <>No past meeting recorded · {plural(summary.total, "meeting record")}{future}</>;
  }
  return (
    <>
      {plural(summary.total, "meeting")} recorded · last {formatCalendarDate(summary.lastPast.note_date)} ({ago(summary.daysSince)})
      {future}
    </>
  );
}

// --- Follow-ups ------------------------------------------------------------------------

function OpenFollowUps({ name, derived }: { name: string; derived: DerivedPreparation | null }) {
  return (
    <PrepSection
      id="prep-follow-ups"
      title="Open follow-ups"
      count={derived?.openCount}
      intro={`Linked to ${name}, or from a meeting with ${name}. Each is managed in the Overview of the entry it is linked to.`}
    >
      {!derived ? (
        <Muted>Loading…</Muted>
      ) : derived.openCount === 0 ? (
        <Muted>No open follow-ups.</Muted>
      ) : (
        (["overdue", "upcoming", "undated"] as const).map((key) =>
          derived.open[key].length === 0 ? null : (
            <div key={key} className="grid gap-2">
              <h3 className="text-sm font-medium text-muted-foreground">
                {{ overdue: "Overdue", upcoming: "Due", undated: "No due date" }[key]}
              </h3>
              <ul aria-label={`${{ overdue: "Overdue", upcoming: "Due", undated: "No due date" }[key]} follow-ups`} className="grid gap-2.5">
                {derived.open[key].map((f) => (
                  <li key={f.row.id} data-print-keep>
                    <FollowUpRow item={f} today={derived.today} />
                  </li>
                ))}
              </ul>
            </div>
          ),
        )
      )}
    </PrepSection>
  );
}

/** One follow-up, read-only: title, description, linked entry, due date, originating meeting. */
function FollowUpRow({ item: { row, entry, meeting }, today }: { item: PrepFollowUp; today: string }) {
  let due: ReactNode = "No due date";
  if (row.is_completed) due = completedLabel(row.completed_at);
  else if (row.due_date) {
    const label = dueLabel(row.due_date, today);
    due = label.kind === "overdue" ? <strong className="font-medium text-destructive">{label.text} (due {label.date})</strong>
      : label.kind === "today" ? "Due today" : `Due ${label.date}`;
  }
  return (
    <div className="grid gap-0.5" data-prep-follow-up={row.id}>
      <p className="text-sm font-medium">{row.title}</p>
      {row.description && <ClampedText text={row.description} />}
      <p className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
        {entry ? (
          <Link href={entryHref(entry)} className={link} aria-label={`Open ${KIND_LABEL[entry.kind].one.toLowerCase()} ${entry.name}`}>
            {KIND_LABEL[entry.kind].one} · {entry.name}
          </Link>
        ) : (
          <span>Linked entry not loaded</span>
        )}
        <span aria-hidden>·</span>
        <span>{due}</span>
        {meeting && (
          <>
            <span aria-hidden>·</span>
            <MeetingLink meeting={meeting} />
          </>
        )}
      </p>
    </div>
  );
}

function MeetingLink({ meeting, prefix = "From meeting" }: { meeting: MeetingRef; prefix?: string }) {
  return (
    <Link href={noteHref(meeting.personId, meeting.id)} className={link}>
      {prefix} with {meeting.personName}: {meeting.label}
    </Link>
  );
}

function CompletedSince({ completed, today }: { completed: NonNullable<DerivedPreparation["completedSince"]>; today: string }) {
  const from = formatCalendarDate(completed.from);
  return (
    <PrepSection
      id="prep-completed"
      title="Completed since the last meeting"
      count={completed.items.length}
      intro={`Completed from ${from} (inclusive). Meetings only have a date, so a follow-up completed that day may have been completed before the meeting.`}
    >
      <Disclosure
        summary={`Completed since ${from} (inclusive)`}
        label={`Show ${plural(completed.items.length, "follow-up")} completed since ${from}`}
      >
        <PreviewList
          limit={COMPLETED_PREVIEW}
          label="Completed follow-ups"
          showAllLabel={(n) => `Show all ${n} completed follow-ups`}
          className="gap-2.5"
        >
          {completed.items.map((f) => (
            <div key={f.row.id} data-print-keep>
              <FollowUpRow item={f} today={today} />
            </div>
          ))}
        </PreviewList>
      </Disclosure>
    </PrepSection>
  );
}

// --- Meetings ------------------------------------------------------------------------------

const MEETING_FIELDS = [
  ["topics", "Topics discussed"],
  ["recommendations", "Recommendations"],
  ["takeaways", "Key takeaways"],
  ["next_steps", "Next steps"],
  ["body", "Other notes"],
] as const;

function MeetingContent({ meeting, personId }: { meeting: NoteRow; personId: string }) {
  const fields = MEETING_FIELDS.filter(([field]) => meeting[field]?.trim());
  return (
    <div className="grid gap-2">
      {fields.length === 0 ? (
        <Muted>No details were recorded in this meeting.</Muted>
      ) : (
        <dl className="grid gap-2">
          {fields.map(([field, label]) => (
            <div key={field} className="grid gap-0.5">
              <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
              <dd className="text-sm whitespace-pre-line">{meeting[field]}</dd>
            </div>
          ))}
        </dl>
      )}
      <Link href={noteHref(personId, meeting.id)} className={`justify-self-start text-xs text-muted-foreground print:hidden ${link}`}>
        Open meeting {meetingLabel(meeting)}
      </Link>
    </div>
  );
}

function LastMeeting({ records, derived }: { records: PrepRecords; derived: DerivedPreparation | null }) {
  const { person } = records;
  const last = derived?.lastPast;
  return (
    <PrepSection id="prep-last-meeting" title="Most recent meeting">
      {!derived ? (
        <Muted>Loading…</Muted>
      ) : last ? (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">
            {formatCalendarDate(last.note_date)} <span className="font-normal text-muted-foreground">({ago(derived.summary.kind === "past" ? derived.summary.daysSince : 0)})</span>
          </h3>
          <MeetingContent meeting={last} personId={person.id} />
        </div>
      ) : (
        <Muted>
          {derived.summary.kind === "future-only" ? "No past meeting recorded." : "No meeting recorded."} Meeting details appear here
          after a meeting is recorded in{" "}
          <Link href={personHref(person.id)} className={link}>{person.name}’s Notes tab</Link>.
        </Muted>
      )}
    </PrepSection>
  );
}

function MeetingList({ meetings, personId }: { meetings: NoteRow[]; personId: string }) {
  return (
    <ul className="grid gap-2">
      {meetings.map((m) => (
        <li key={m.id}>
          <Disclosure summary={meetingLabel(m)} label={`Meeting ${meetingLabel(m)}`}>
            <MeetingContent meeting={m} personId={personId} />
          </Disclosure>
        </li>
      ))}
    </ul>
  );
}

// --- Relationships --------------------------------------------------------------------------

function referralText(relation: PrepRelation, self: string, other: string): string {
  const incoming = relation.direction === "in";
  if (relation.referral === "recommended") return incoming ? `${other} recommended ${self}` : `${self} recommended ${other}`;
  return incoming ? `${other} introduced you to ${self}` : `${self} introduced you to ${other}`;
}

function directionText(relation: PrepRelation, self: string, other: string): string | null {
  if (relation.direction === "out") return `${self} → ${other}`;
  if (relation.direction === "in") return `${other} → ${self}`;
  return null;
}

function RelationLine({ relation, self, other }: { relation: PrepRelation; self: string; other: string }) {
  const direction = relation.referral ? null : directionText(relation, self, other);
  return (
    <div className="grid gap-0.5 text-sm" data-print-keep>
      <p>
        <span className="font-medium">{relation.referral ? referralText(relation, self, other) : relation.label}</span>
        {direction && (
          <span className="text-muted-foreground">
            {" "}· <span className="sr-only">Direction: </span>{direction}
          </span>
        )}
        <span className="text-muted-foreground"> · Confidence: {CONFIDENCE_LABEL[relation.confidence]}</span>
      </p>
      {relation.description && <p className="text-sm whitespace-pre-line text-muted-foreground">{relation.description}</p>}
      {relation.meeting && (
        <p className="text-xs text-muted-foreground">
          <MeetingLink meeting={relation.meeting} prefix="Recorded from meeting" />
        </p>
      )}
    </div>
  );
}

function CounterpartBlock({ group, selfName }: { group: CounterpartGroup; selfName: string }) {
  const { counterpart, path, relations } = group;
  const ancestors = path && path.length > 1 ? path.slice(0, -1) : [];
  return (
    <div className="grid gap-1">
      <p className="text-sm">
        {ancestors.length > 0 && <span className="text-muted-foreground">{ancestors.join(" › ")} › </span>}
        <Link href={entryHref(counterpart)} className={`font-semibold ${link}`}>{counterpart.name}</Link>
      </p>
      <div className="grid gap-1.5 pl-3">
        {relations.map((r) => (
          <RelationLine key={r.id} relation={r} self={selfName} other={counterpart.name} />
        ))}
      </div>
    </div>
  );
}

function GroupList({ groups, label, selfName }: { groups: CounterpartGroup[]; label: string; selfName: string }) {
  return (
    <ul aria-label={label} className="grid gap-3">
      {groups.map((g) => (
        <li key={g.counterpart.id}>
          <CounterpartBlock group={g} selfName={selfName} />
        </li>
      ))}
    </ul>
  );
}

function Referrals({ records }: { records: PrepRecords }) {
  const { incoming, outgoing } = records.referrals;
  const name = records.person.name;
  if (incoming.length + outgoing.length === 0) return null;
  return (
    <PrepSection
      id="prep-referrals"
      title="Recommendations and introductions"
      intro="As recorded. A recommendation does not mean that an introduction or contact took place."
    >
      {incoming.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium text-muted-foreground">Who recommended or introduced {name}</h3>
          <GroupList groups={incoming} label={`Who recommended or introduced ${name}`} selfName={name} />
        </div>
      )}
      {outgoing.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium text-muted-foreground">Whom {name} recommended or introduced</h3>
          <GroupList groups={outgoing} label={`Whom ${name} recommended or introduced`} selfName={name} />
        </div>
      )}
    </PrepSection>
  );
}

function EntryRelations({ records }: { records: PrepRecords }) {
  const { companies, capabilities, person } = records;
  if (companies.length + capabilities.length === 0) return null;
  const both = companies.length > 0 && capabilities.length > 0;
  return (
    <div className={both ? "grid gap-5 md:grid-cols-2 md:gap-6" : "grid"}>
      {companies.length > 0 && (
        <PrepSection id="prep-companies" title="Companies" count={companies.length} intro="Recorded relationships only; the label says what each one means.">
          <GroupList groups={companies} label="Companies" selfName={person.name} />
        </PrepSection>
      )}
      {capabilities.length > 0 && (
        <PrepSection id="prep-capabilities" title="Capabilities" count={capabilities.length} intro="Tasks: professional capabilities and their applications, as recorded.">
          <GroupList groups={capabilities} label="Capabilities" selfName={person.name} />
        </PrepSection>
      )}
    </div>
  );
}

// --- Notes ------------------------------------------------------------------------------------

function Notes({ records }: { records: PrepRecords }) {
  const { notes, person } = records;
  return (
    <PrepSection id="prep-notes" title="Notes" count={notes.length} intro="Ordinary dated notes (not meetings), newest first.">
      <PreviewList limit={NOTES_PREVIEW} label="Notes" showAllLabel={(n) => `Show all ${n} notes`}>
        {notes.map((n) => (
          <div key={n.id} className="grid gap-0.5">
            <h3 className="text-xs font-medium text-muted-foreground">{formatCalendarDate(n.note_date)}</h3>
            {n.body?.trim() ? <p className="text-sm whitespace-pre-line">{n.body}</p> : <Muted>Empty note.</Muted>}
            <Link href={noteHref(person.id, n.id)} className={`justify-self-start text-xs text-muted-foreground print:hidden ${link}`}>
              Open note from {formatCalendarDate(n.note_date)}
            </Link>
          </div>
        ))}
      </PreviewList>
    </PrepSection>
  );
}
