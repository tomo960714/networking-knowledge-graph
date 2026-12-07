"use client";

/**
 * The dashboard's follow-up sections — Overdue and Next 7 days (prominent),
 * No due date and Recently completed (collapsed) — for follow-ups of every
 * task, company and person. Mutations are the shared, server-confirmed ones
 * (useFollowUpActions); this view only decides grouping, visibility, focus
 * and announcements. The sections are recomputed from the workspace after
 * every confirmed change, so a row moves, leaves or is replaced by the next
 * one automatically.
 */

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { FollowUpItem } from "@/components/follow-ups/follow-up-item";
import { useFollowUpActions } from "@/components/follow-ups/use-follow-up-actions";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { dashboardPlacement, type DashboardFollowUpSection, type DatedDashboard } from "@/lib/dashboard/derive";
import { formatCalendarDate } from "@/lib/dates/local-date";
import type { FollowUpRow } from "@/lib/db/database.types";
import { KIND_LABEL } from "@/lib/workspace/types";
import { DashboardSection, Empty, focusSectionHeading, usePreview } from "./section";

export const FOLLOW_UP_SECTION_LABEL: Record<DashboardFollowUpSection, string> = {
  overdue: "Overdue",
  upcoming: "Next 7 days",
  undated: "No due date",
  completed: "Recently completed",
};

/** Focus candidates, tried in order after the view re-rendered (a row may have left). */
type Candidate = { kind: "toggle" | "menu"; id: string } | { kind: "heading"; section: DashboardFollowUpSection };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function useDashboardFollowUps({ dated, rootRef, announce }: {
  dated: DatedDashboard | null;
  /** Element containing every follow-up section (for focus). */
  rootRef: RefObject<HTMLElement | null>;
  announce: (message: string) => void;
}) {
  const { data, entries } = useWorkspace();
  const { openEntry, openMeeting } = useEntryNavigation();
  const [expanded, setExpanded] = useState({ undated: false, completed: false });
  const [focusRequest, setFocusRequest] = useState<Candidate[] | null>(null);

  const sections = dated?.followUps ?? { overdue: [], upcoming: [], undated: [], completed: [] };
  const overdue = usePreview(sections.overdue);
  const upcoming = usePreview(sections.upcoming);

  // Rows that are actually on screen now (collapsed sections show none).
  const visible: Record<DashboardFollowUpSection, readonly FollowUpRow[]> = {
    overdue: overdue.visible,
    upcoming: upcoming.visible,
    undated: expanded.undated ? sections.undated : [],
    completed: expanded.completed ? sections.completed : [],
  };

  useEffect(() => {
    if (focusRequest && focusFirst(rootRef.current, focusRequest)) setFocusRequest(null);
  }, [focusRequest, data.followUps, expanded, overdue.showAll, upcoming.showAll, rootRef]);

  const placementOf = (row: FollowUpRow) => (dated ? dashboardPlacement(row, dated.today) : "hidden");

  /** Where focus goes when `row` leaves its place: the next visible row, the previous one, the heading. */
  const neighbour = (row: FollowUpRow): Candidate[] => {
    const key = placementOf(row);
    if (key === "later" || key === "hidden") return [];
    const list = visible[key];
    const index = list.findIndex((f) => f.id === row.id);
    const around = index < 0 ? [] : [list[index + 1], list[index - 1]].filter(Boolean);
    return [...around.map((f) => ({ kind: "toggle" as const, id: f!.id })), { kind: "heading", section: key }];
  };

  /** "moved to Next 7 days", or why it is no longer listed. */
  const whereNow = (row: FollowUpRow): string => {
    const key = placementOf(row);
    if (key === "later") return `is due after ${formatCalendarDate(dated!.window.to)}, so it is no longer listed on the dashboard (it stays in its entry's Overview)`;
    if (key === "hidden") return "is no longer listed on the dashboard (it stays in its entry's Overview)";
    return `moved to ${FOLLOW_UP_SECTION_LABEL[key]}`;
  };

  const actions = useFollowUpActions<Candidate[]>({
    menuTarget: (row) => [{ kind: "menu", id: row.id }, ...neighbour(row)],
    requestFocus: setFocusRequest,
    onToggled: (row, saved, completing) => {
      // Never expands a collapsed section: focus the row if it is visible, else stay in the list it left.
      setFocusRequest(completing ? neighbour(row) : [{ kind: "toggle", id: saved.id }, ...neighbour(row)]);
      announce(`“${saved.title}” ${completing ? "marked complete" : "reopened"} and ${whereNow(saved)}.`);
    },
    onToggleGone: (row) => setFocusRequest(neighbour(row)),
    onSaved: (before, saved) => {
      const moved = placementOf(before) !== placementOf(saved);
      announce(moved ? `“${saved.title}” saved and ${whereNow(saved)}.` : `“${saved.title}” saved.`);
      return [{ kind: "toggle", id: saved.id }, ...neighbour(before)];
    },
    onMoved: (before, saved, target) => {
      announce(`“${saved.title}” is now linked to ${KIND_LABEL[target.kind].one.toLowerCase()} “${target.name}”.`);
      return [{ kind: "toggle", id: saved.id }, ...neighbour(before)];
    },
    onDeleted: (before) => {
      announce(`“${before.title}” deleted.`);
      return neighbour(before);
    },
  });

  const item = (row: FollowUpRow) => (
    <FollowUpItem
      key={row.id}
      row={row}
      today={dated!.today}
      meeting={row.meeting_note_id ? data.notes.find((n) => n.id === row.meeting_note_id) : undefined}
      pending={actions.pendingIds.has(row.id)}
      onToggle={() => void actions.toggle(row)}
      onEdit={() => actions.openDialog("edit", row)}
      onMove={() => actions.openDialog("move", row)}
      onDelete={() => actions.openDialog("delete", row)}
      onOpenMeeting={() => {
        if (row.meeting_person_id && row.meeting_note_id) openMeeting(row.meeting_person_id, row.meeting_note_id);
      }}
      entry={{ ref: entries.get(row.entity_id), onOpen: () => openEntry(row.entity_id) }}
    />
  );

  const list = (key: DashboardFollowUpSection, rows: readonly FollowUpRow[], ref?: RefObject<HTMLUListElement | null>) => (
    <ul ref={ref} aria-label={`${FOLLOW_UP_SECTION_LABEL[key]} follow-ups`} className="grid gap-0.5">
      {rows.map(item)}
    </ul>
  );

  const loading = <Empty>Loading…</Empty>;

  const primary: ReactNode = (
    <>
      <DashboardSection sectionKey="overdue" title="Overdue" count={dated ? sections.overdue.length : undefined}>
        {!dated ? loading : sections.overdue.length === 0 ? (
          <Empty>Nothing overdue.</Empty>
        ) : (
          <>
            {list("overdue", overdue.visible, overdue.listRef)}
            {overdue.more}
          </>
        )}
      </DashboardSection>
      <DashboardSection
        sectionKey="upcoming"
        title="Next 7 days"
        count={dated ? sections.upcoming.length : undefined}
        intro={dated && `Today through ${formatCalendarDate(dated.window.to)}`}
      >
        {!dated ? loading : (
          <>
            {sections.upcoming.length === 0 ? (
              <Empty>Nothing due in the next 7 days.</Empty>
            ) : (
              <>
                {list("upcoming", upcoming.visible, upcoming.listRef)}
                {upcoming.more}
              </>
            )}
            {dated.later > 0 && (
              <p className="text-xs text-muted-foreground">
                {plural(dated.later, "more follow-up")} {dated.later === 1 ? "is" : "are"} due after{" "}
                {formatCalendarDate(dated.window.to)} (shown in their entries’ Overviews).
              </p>
            )}
          </>
        )}
      </DashboardSection>
    </>
  );

  // Optional sections: hidden while empty.
  const secondary: ReactNode = dated && (sections.undated.length > 0 || sections.completed.length > 0) && (
    <>
      {sections.undated.length > 0 && (
        <DashboardSection
          sectionKey="undated"
          title="No due date"
          count={sections.undated.length}
          collapsible
          expanded={expanded.undated}
          onToggleExpanded={() => setExpanded((e) => ({ ...e, undated: !e.undated }))}
        >
          {expanded.undated && list("undated", sections.undated)}
        </DashboardSection>
      )}
      {sections.completed.length > 0 && (
        <DashboardSection
          sectionKey="completed"
          title="Recently completed"
          count={sections.completed.length}
          collapsible
          expanded={expanded.completed}
          onToggleExpanded={() => setExpanded((e) => ({ ...e, completed: !e.completed }))}
          intro={`Completed from ${formatCalendarDate(dated.completedFrom)} through today`}
        >
          {expanded.completed && list("completed", sections.completed)}
        </DashboardSection>
      )}
    </>
  );

  return { primary, secondary, dialogs: actions.dialogs };
}

/** Focuses the first candidate that is on screen; a section heading always is (or falls back to the next). */
function focusFirst(root: HTMLElement | null, candidates: readonly Candidate[]): boolean {
  if (!root) return false;
  for (const c of candidates) {
    if (c.kind === "heading") {
      if (focusSectionHeading(c.section)) return true;
      continue;
    }
    const el = root.querySelector<HTMLElement>(`[data-follow-up-id="${c.id}"] [data-follow-up-${c.kind}]`);
    if (el && !el.closest("[hidden]")) {
      el.focus();
      return true;
    }
  }
  // Nothing suitable left (e.g. an optional section disappeared): the Overdue heading.
  return focusSectionHeading("overdue");
}
