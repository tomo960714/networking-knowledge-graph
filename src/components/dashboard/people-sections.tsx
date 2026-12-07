"use client";

/**
 * The dashboard's people sections: reconnect suggestions, recommended
 * contacts, recent meetings and the contact status overview. Informational
 * only: nothing here changes a status or creates anything by itself. The
 * one action, "Add follow-up…", opens the existing create dialog.
 */

import { useRef, useState } from "react";
import Link from "next/link";
import { ClipboardList, Plus } from "lucide-react";
import { STATUS_LABEL } from "@/components/entries/overviews";
import { FollowUpDialog } from "@/components/follow-ups/follow-up-dialog";
import { Button } from "@/components/ui/button";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { PeopleOverview, RecentMeeting, ReconnectSuggestion, RecommendedContact, ReferralContext } from "@/lib/dashboard/derive";
import { formatCalendarDate } from "@/lib/dates/local-date";
import { prepareHref } from "@/lib/meeting-prep/href";
import { meetingLabel } from "@/lib/meetings/meetings";
import { peopleStatusHref } from "@/lib/people/status-view";
import type { EntryRef } from "@/lib/workspace/types";
import { DashboardSection, Empty, focusSectionHeading, usePreview } from "./section";

const personHref = (id: string) => `/people?selected=${encodeURIComponent(id)}`;
const meetingHref = (personId: string, noteId: string) =>
  `/people?selected=${encodeURIComponent(personId)}&note=${encodeURIComponent(noteId)}`;
const linkClass = "font-medium underline-offset-2 hover:underline";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// --- Reconnect suggestions -----------------------------------------------------------

export function ReconnectSection({ suggestions, announce }: {
  /** null while the local date is not known yet (server rendering). */
  suggestions: ReconnectSuggestion[] | null;
  announce: (message: string) => void;
}) {
  const { openEntry } = useEntryNavigation();
  const { visible, listRef, more } = usePreview(suggestions ?? []);
  const [creatingFor, setCreatingFor] = useState<EntryRef | null>(null);
  // After a follow-up is created the person leaves the list: focus moves to the
  // suggestion that takes its place (the next one, else the previous one), else the heading.
  const nextAfter = useRef<string | null>(null);
  /** Set once a follow-up was created: the person id to focus ("" = the heading); null = cancelled. */
  const focusAfterCreate = useRef<string | null>(null);

  const startCreate = (s: ReconnectSuggestion) => {
    const list = visible;
    const index = list.findIndex((x) => x.person.id === s.person.id);
    const next = list[index + 1] ?? list[index - 1];
    nextAfter.current = next?.person.id ?? null;
    focusAfterCreate.current = null;
    setCreatingFor({ id: s.person.id, kind: "person", name: s.person.name });
  };

  return (
    <DashboardSection
      sectionKey="reconnect"
      title="Reconnect suggestions"
      count={suggestions?.length}
      intro="Based on recorded meetings only: Connected or Met people without an open follow-up whose last recorded meeting was 90 or more days ago, or who have no meeting recorded."
    >
      {suggestions === null ? (
        <Empty>Loading…</Empty>
      ) : suggestions.length === 0 ? (
        <Empty>No reconnect suggestions.</Empty>
      ) : (
        <>
          <ul ref={listRef} aria-label="Reconnect suggestions" className="grid gap-2">
            {visible.map((s) => (
              <li key={s.person.id} data-reconnect-id={s.person.id} className="grid gap-0.5 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-1.5">
                  <Link href={personHref(s.person.id)} className={linkClass}>{s.person.name}</Link>
                  <span className="text-xs text-muted-foreground">· {STATUS_LABEL[s.person.contact_status]}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {s.lastMeeting ? (
                    <>
                      Last recorded meeting:{" "}
                      <Link href={meetingHref(s.person.id, s.lastMeeting.id)} className="underline-offset-2 hover:text-foreground hover:underline">
                        {formatCalendarDate(s.lastMeeting.note_date)}
                      </Link>{" "}
                      ({plural(s.daysSince!, "day")} ago)
                    </>
                  ) : (
                    "No meeting recorded"
                  )}
                </p>
                {s.latestNote && (
                  <p className="text-xs text-muted-foreground">Latest note: {formatCalendarDate(s.latestNote.note_date)}</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => startCreate(s)}
                    aria-label={`Add follow-up for ${s.person.name}`}
                    data-reconnect-add
                  >
                    <Plus className="size-3" aria-hidden /> Add follow-up…
                  </Button>
                  <Link
                    href={prepareHref(s.person.id)}
                    aria-label={`Prepare for meeting with ${s.person.name}`}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    <ClipboardList className="size-3" aria-hidden /> Prepare
                  </Link>
                </div>
              </li>
            ))}
          </ul>
          {more}
        </>
      )}
      {creatingFor && (
        <FollowUpDialog
          mode="create"
          entity={creatingFor}
          open
          onOpenChange={(open) => {
            if (!open) setCreatingFor(null);
          }}
          onCreated={(row) => {
            focusAfterCreate.current = nextAfter.current ?? "";
            announce(
              `Follow-up “${row.title}” added for ${creatingFor.name}. ${creatingFor.name} is not suggested for reconnecting while it is open.`,
            );
          }}
          // Only after an id conflict: the existing follow-up is edited from the person's Overview.
          onEditExisting={() => openEntry(creatingFor.id)}
          onCloseAutoFocus={(event) => {
            const target = focusAfterCreate.current;
            focusAfterCreate.current = null;
            if (target === null) return; // cancelled: focus returns to the button that opened it
            event.preventDefault();
            const next = target ? document.querySelector<HTMLElement>(`[data-reconnect-id="${target}"] [data-reconnect-add]`) : null;
            if (next) next.focus();
            else focusSectionHeading("reconnect");
          }}
        />
      )}
    </DashboardSection>
  );
}

// --- Recommended contacts -------------------------------------------------------------

function ReferralLine({ referral }: { referral: ReferralContext }) {
  const { entries } = useWorkspace();
  const name = entries.get(referral.referrerId)?.name ?? "an entry that is not loaded";
  const verb = referral.kind === "recommended" ? "Recommended by" : "Introduced by";
  return (
    <span>
      {verb} {name}
      {referral.meeting && <> (meeting {formatCalendarDate(referral.meeting.note_date)})</>}
    </span>
  );
}

export function RecommendedSection({ recommended }: { recommended: RecommendedContact[] }) {
  const { visible, listRef, more } = usePreview(recommended);
  return (
    <DashboardSection
      sectionKey="recommended"
      title="Recommended contacts"
      count={recommended.length}
      intro="People whose contact status is Recommended."
    >
      {recommended.length === 0 ? (
        <Empty>No one is marked as Recommended.</Empty>
      ) : (
        <>
          <ul ref={listRef} aria-label="Recommended contacts" className="grid gap-1.5">
            {visible.map(({ person, referrals }) => (
              <li key={person.id} className="grid gap-0.5 text-sm">
                <Link href={personHref(person.id)} className={`${linkClass} justify-self-start`}>{person.name}</Link>
                <p className="text-xs text-muted-foreground">
                  {referrals.length === 0 ? (
                    "No recommender recorded"
                  ) : (
                    <>
                      {referrals.slice(0, 2).map((r, i) => (
                        <span key={r.relationship.id}>
                          {i > 0 && "; "}
                          <ReferralLine referral={r} />
                        </span>
                      ))}
                      {referrals.length > 2 && `; and ${referrals.length - 2} more`}
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
          {more}
        </>
      )}
    </DashboardSection>
  );
}

// --- Recent meetings ---------------------------------------------------------------------

export function RecentMeetingsSection({ meetings, futureCount }: { meetings: RecentMeeting[] | null; futureCount: number }) {
  return (
    <DashboardSection sectionKey="meetings" title="Recent meetings">
      {meetings === null ? (
        <Empty>Loading…</Empty>
      ) : meetings.length === 0 ? (
        <Empty>No meetings recorded yet. Record one in a person’s Notes tab.</Empty>
      ) : (
        <ul aria-label="Recent meetings" className="grid gap-1">
          {meetings.map(({ note, person }) => (
            <li key={note.id} className="text-sm">
              <Link href={meetingHref(person.id, note.id)} className="grid underline-offset-2 hover:underline">
                <span className="font-medium">{person.name}</span>
                <span className="text-xs text-muted-foreground">{meetingLabel(note)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {meetings !== null && futureCount > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(futureCount, "meeting")} {futureCount === 1 ? "is" : "are"} dated in the future and not listed here.
        </p>
      )}
    </DashboardSection>
  );
}

// --- Contact status overview ----------------------------------------------------------------

export function StatusOverviewSection({ overview }: { overview: Pick<PeopleOverview, "statusCounts" | "totalPeople"> }) {
  return (
    <DashboardSection sectionKey="status" title="Contact status">
      <ul aria-label="People by contact status" className="grid gap-0.5 text-sm">
        {overview.statusCounts.map(({ status, count }) => (
          <li key={status}>
            <Link
              href={peopleStatusHref(status)}
              className="flex items-center justify-between rounded-sm px-1 py-0.5 hover:bg-muted/60"
              aria-label={`${STATUS_LABEL[status]}: ${plural(count, "person", "people")}. Show them in People`}
            >
              <span>{STATUS_LABEL[status]}</span>
              <span className="tabular-nums text-muted-foreground">{count}</span>
            </Link>
          </li>
        ))}
      </ul>
      <Link href="/people" className="justify-self-start text-xs underline-offset-2 hover:underline">
        All people ({overview.totalPeople})
      </Link>
    </DashboardSection>
  );
}
