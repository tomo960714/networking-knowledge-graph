"use client";

import { useId, useState } from "react";
import { AlertTriangle, CalendarClock, CalendarDays, CheckCircle2, Loader2, MoreHorizontal, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { FollowUpRow, NoteRow } from "@/lib/db/database.types";
import type { IsoDate } from "@/lib/dates/local-date";
import { completedLabel, dueLabel } from "@/lib/follow-ups/grouping";
import { meetingLabel } from "@/lib/meetings/meetings";
import { cn } from "@/lib/utils";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";

/** Descriptions longer than this (or with line breaks) start clamped to two lines. */
const LONG_DESCRIPTION = 140;

/** One follow-up row: completion checkbox, title, dates, meeting link, description, actions. */
export function FollowUpItem({
  row, today, meeting, pending, onToggle, onEdit, onMove, onDelete, onOpenMeeting, entry,
}: {
  row: FollowUpRow;
  today: IsoDate;
  /** The originating meeting note, if it is loaded. */
  meeting: NoteRow | undefined;
  pending: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onMove: () => void;
  onDelete: () => void;
  onOpenMeeting: () => void;
  /**
   * Lists spanning several entries (the dashboard) show the linked entry as a
   * link; undefined `ref` means the entry is not loaded. Omitted in an entry's
   * own Overview.
   */
  entry?: { ref: EntryRef | undefined; onOpen: () => void };
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const completed = row.is_completed;
  const description = row.description;
  const long = !!description && (description.length > LONG_DESCRIPTION || description.includes("\n"));

  return (
    <li data-follow-up-id={row.id} aria-busy={pending || undefined} className="flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-muted/40">
      <div className="flex h-5 items-center">
        <Checkbox
          checked={completed}
          disabled={pending}
          onCheckedChange={onToggle}
          aria-label={completed ? `Reopen “${row.title}”` : `Mark “${row.title}” complete`}
          data-follow-up-toggle
        />
      </div>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className={cn("text-sm break-words", completed && "text-muted-foreground line-through")}>
          {row.title}
          {pending && (
            <span className="ml-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground no-underline">
              <Loader2 className="size-3 animate-spin" aria-hidden /> Saving…
            </span>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {entry &&
            (entry.ref ? (
              <button
                type="button"
                onClick={entry.onOpen}
                aria-label={`Open ${KIND_LABEL[entry.ref.kind].one.toLowerCase()} ${entry.ref.name}`}
                className="inline-flex min-w-0 items-center gap-1 text-left underline-offset-2 hover:text-foreground hover:underline"
                data-follow-up-entry
              >
                <span className="truncate">{KIND_LABEL[entry.ref.kind].one} · <span className="font-medium text-foreground">{entry.ref.name}</span></span>
              </button>
            ) : (
              <span>Unknown entry</span>
            ))}
          <DateInfo row={row} today={today} />
          {row.meeting_note_id &&
            (meeting ? (
              <button type="button" onClick={onOpenMeeting} className="inline-flex min-w-0 items-center gap-1 text-left underline-offset-2 hover:text-foreground hover:underline">
                <Users className="size-3 shrink-0" aria-hidden />
                <span className="truncate">From meeting: {meetingLabel(meeting)}</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1"><Users className="size-3" aria-hidden /> From a meeting</span>
            ))}
        </div>
        {description && (
          <>
            <p id={`${id}-description`} className={cn("text-xs whitespace-pre-line break-words text-muted-foreground", long && !expanded && "line-clamp-2")}>
              {description}
            </p>
            {long && (
              <button
                type="button"
                className="justify-self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                aria-expanded={expanded}
                aria-controls={`${id}-description`}
                onClick={() => setExpanded((e) => !e)}
              >
                {expanded ? "Show less" : "Show more"}
                <span className="sr-only"> of the description of “{row.title}”</span>
              </button>
            )}
          </>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label={`More actions for “${row.title}”`} disabled={pending} data-follow-up-menu>
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onEdit}>Edit…</DropdownMenuItem>
          <DropdownMenuItem onSelect={onMove}>Move to another entry…</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>Delete…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/** Due date (relative) for open follow-ups; completion date for completed ones. Never colour alone. */
function DateInfo({ row, today }: { row: FollowUpRow; today: IsoDate }) {
  if (row.is_completed) {
    return (
      <span className="inline-flex items-center gap-1">
        <CheckCircle2 className="size-3" aria-hidden /> {completedLabel(row.completed_at)}
      </span>
    );
  }
  if (!row.due_date) return null;
  const label = dueLabel(row.due_date, today);
  if (label.kind === "later") {
    return (
      <span className="inline-flex items-center gap-1">
        <CalendarDays className="size-3" aria-hidden /> Due {label.date}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      {label.kind === "overdue" ? (
        <AlertTriangle className="size-3 text-destructive" aria-hidden />
      ) : (
        <CalendarClock className="size-3" aria-hidden />
      )}
      <span className={cn("font-medium", label.kind === "overdue" ? "text-destructive" : "text-foreground")}>
        <span className="sr-only">Due: </span>
        {label.text}
      </span>
      <span>· {label.kind === "overdue" ? "due " : ""}{label.date}</span>
    </span>
  );
}
