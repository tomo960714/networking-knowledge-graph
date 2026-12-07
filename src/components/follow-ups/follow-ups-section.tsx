"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { FollowUpRow } from "@/lib/db/database.types";
import {
  DEFAULT_EXPANDED, GROUP_LABEL, GROUP_ORDER, groupFollowUps, groupOf, type FollowUpGroupKey, type GroupedFollowUps,
} from "@/lib/follow-ups/grouping";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";
import { FollowUpDialog } from "./follow-up-dialog";
import { FollowUpItem } from "./follow-up-item";
import { useFollowUpActions } from "./use-follow-up-actions";
import { useLocalToday } from "./use-local-today";

/** Where keyboard focus goes after a row moved, disappeared or a dialog closed. */
type FocusTarget = { kind: "toggle" | "menu"; id: string } | { kind: "add" };

/**
 * Follow-ups of one task, company or person, at the top of its Overview:
 * Overdue, Upcoming, No due date and Completed (empty groups hidden), with
 * create, edit, complete / reopen, move and delete. Every change is shown
 * only after the server confirmed it, using the row the server returned
 * (the mutations are shared with the dashboard: useFollowUpActions).
 */
export function FollowUpsSection({ entity }: { entity: EntryRef }) {
  const { data } = useWorkspace();
  const { openMeeting } = useEntryNavigation();
  const today = useLocalToday();
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);

  const rows = data.followUps.filter((f) => f.entity_id === entity.id);
  const openCount = rows.filter((f) => !f.is_completed).length;
  const groups = today ? groupFollowUps(rows, today) : null;

  const [expanded, setExpanded] = useState(DEFAULT_EXPANDED);
  const [creating, setCreating] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [focusRequest, setFocusRequest] = useState<FocusTarget | null>(null);

  // Runs after the list re-rendered with the server's row, so the target exists.
  useEffect(() => {
    if (focusRequest && focusIn(sectionRef.current, focusRequest)) setFocusRequest(null);
  }, [focusRequest, data.followUps, expanded]);

  /** The row to focus when `row` leaves its place: the next one in its group, else the previous one. */
  const neighbourOf = (row: FollowUpRow, current: GroupedFollowUps | null): FocusTarget => {
    if (!current || !today) return { kind: "add" };
    const list = current[groupOf(row, today)];
    const index = list.findIndex((f) => f.id === row.id);
    const next = list[index + 1] ?? list[index - 1];
    return next ? { kind: "toggle", id: next.id } : { kind: "add" };
  };

  /** Shows the group a follow-up landed in (when it is related to what the user just did). */
  const reveal = (key: FollowUpGroupKey) => setExpanded((e) => (e[key] ? e : { ...e, [key]: true }));

  const announce = (message: string) => setAnnouncement(message);

  const actions = useFollowUpActions<FocusTarget>({
    menuTarget: (row) => ({ kind: "menu", id: row.id }),
    requestFocus: setFocusRequest,
    onToggled: (row, saved, completing) => {
      if (completing) {
        // It goes into Completed (usually collapsed): keep focus in the list it left.
        setFocusRequest(neighbourOf(row, groups));
        announce(`“${saved.title}” marked complete and moved to Completed.`);
      } else {
        const key = today ? groupOf(saved, today) : "undated";
        reveal(key);
        setFocusRequest({ kind: "toggle", id: saved.id });
        announce(`“${saved.title}” reopened and moved to ${GROUP_LABEL[key]}.`);
      }
    },
    onToggleGone: (row) => setFocusRequest(neighbourOf(row, groups)),
    onSaved: (before, row) => {
      if (row.entity_id !== entity.id) return undefined;
      const key = today ? groupOf(row, today) : "undated";
      const was = today ? groupOf(before, today) : key;
      if (key !== was) reveal(key);
      announce(key !== was ? `“${row.title}” saved and moved to ${GROUP_LABEL[key]}.` : `“${row.title}” saved.`);
      return { kind: "toggle", id: row.id };
    },
    onMoved: (before, row, target) => {
      announce(`“${row.title}” moved to ${KIND_LABEL[target.kind].one.toLowerCase()} “${target.name}”.`);
      return neighbourOf(before, groups);
    },
    onDeleted: (before) => {
      announce(`“${before.title}” deleted.`);
      return neighbourOf(before, groups);
    },
  });

  const section = (children: ReactNode) => (
    <section ref={sectionRef} aria-labelledby={headingId} className="grid gap-2 border-b pb-4">
      <div className="flex items-center gap-2">
        <h3 id={headingId} className="text-sm font-semibold">Follow-ups</h3>
        <span className="text-xs text-muted-foreground">
          {rows.length === 0 ? "none yet" : openCount === 0 ? "none open" : `${openCount} open`}
        </span>
        <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setCreating(true)} aria-label="Add follow-up" data-follow-up-add>
          <Plus className="size-3.5" aria-hidden /> Add
        </Button>
      </div>
      {children}
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
    </section>
  );

  return (
    <>
      {section(
        groups &&
          GROUP_ORDER.filter((key) => groups[key].length > 0).map((key) => (
            <FollowUpGroup
              key={key}
              groupKey={key}
              rows={groups[key]}
              expanded={expanded[key]}
              onToggleExpanded={() => setExpanded((e) => ({ ...e, [key]: !e[key] }))}
            >
              {groups[key].map((row) => (
                <FollowUpItem
                  key={row.id}
                  row={row}
                  today={today!}
                  meeting={row.meeting_note_id ? data.notes.find((n) => n.id === row.meeting_note_id) : undefined}
                  pending={actions.pendingIds.has(row.id)}
                  onToggle={() => void actions.toggle(row)}
                  onEdit={() => actions.openDialog("edit", row)}
                  onMove={() => actions.openDialog("move", row)}
                  onDelete={() => actions.openDialog("delete", row)}
                  onOpenMeeting={() => {
                    if (row.meeting_person_id && row.meeting_note_id) openMeeting(row.meeting_person_id, row.meeting_note_id);
                  }}
                />
              ))}
            </FollowUpGroup>
          )),
      )}

      <FollowUpDialog
        mode="create"
        entity={entity}
        open={creating}
        onOpenChange={setCreating}
        onCreated={(row) => {
          const key = today ? groupOf(row, today) : "undated";
          if (row.entity_id === entity.id) reveal(key);
          announce(`Follow-up “${row.title}” added to ${GROUP_LABEL[key]}.`);
        }}
        onEditExisting={(row) => actions.openDialog("edit", row, { kind: "add" })}
      />

      {actions.dialogs}
    </>
  );
}

/** Focuses the target inside the section, falling back to the Add button. */
function focusIn(root: HTMLElement | null, target: FocusTarget): boolean {
  if (!root) return false;
  const selector =
    target.kind === "add" ? "[data-follow-up-add]" : `[data-follow-up-id="${target.id}"] [data-follow-up-${target.kind}]`;
  const el = root.querySelector<HTMLElement>(selector) ?? root.querySelector<HTMLElement>("[data-follow-up-add]");
  el?.focus();
  return !!el;
}

function FollowUpGroup({
  groupKey, rows, expanded, onToggleExpanded, children,
}: {
  groupKey: FollowUpGroupKey;
  rows: FollowUpRow[];
  expanded: boolean;
  onToggleExpanded: () => void;
  children: ReactNode;
}) {
  const listId = useId();
  const label = GROUP_LABEL[groupKey];
  return (
    <div className="grid gap-0.5">
      <h4 className="text-xs font-medium text-muted-foreground">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={onToggleExpanded}
          className="inline-flex items-center gap-1 rounded px-0.5 hover:text-foreground"
        >
          {expanded ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
          {label} ({rows.length})
        </button>
      </h4>
      <ul id={listId} hidden={!expanded} aria-label={`${label} follow-ups`} className="grid gap-0.5">
        {children}
      </ul>
    </div>
  );
}
