"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { completeFollowUp, reopenFollowUp } from "@/app/actions/follow-ups";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { Button } from "@/components/ui/button";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { ActionResult } from "@/lib/actions/result";
import type { FollowUpRow } from "@/lib/db/database.types";
import {
  DEFAULT_EXPANDED, GROUP_LABEL, GROUP_ORDER, groupFollowUps, groupOf, type FollowUpGroupKey, type GroupedFollowUps,
} from "@/lib/follow-ups/grouping";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";
import { DeleteFollowUpDialog } from "./delete-follow-up-dialog";
import { FollowUpDialog } from "./follow-up-dialog";
import { FollowUpItem } from "./follow-up-item";
import { MoveFollowUpDialog } from "./move-follow-up-dialog";
import { useLocalToday } from "./use-local-today";

/** Where keyboard focus goes after a row moved, disappeared or a dialog closed. */
type FocusTarget = { kind: "toggle" | "menu"; id: string } | { kind: "add" };

type Dialog =
  | { type: "edit"; row: FollowUpRow }
  | { type: "move"; row: FollowUpRow }
  | { type: "delete"; row: FollowUpRow }
  | null;

/**
 * Follow-ups of one task, company or person, at the top of its Overview:
 * Overdue, Upcoming, No due date and Completed (empty groups hidden), with
 * create, edit, complete / reopen, move and delete. Every change is shown
 * only after the server confirmed it, using the row the server returned.
 */
export function FollowUpsSection({ entity }: { entity: EntryRef }) {
  const router = useRouter();
  const { data, dispatch } = useWorkspace();
  const { openMeeting } = useEntryNavigation();
  const today = useLocalToday();
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);

  const rows = data.followUps.filter((f) => f.entity_id === entity.id);
  const openCount = rows.filter((f) => !f.is_completed).length;
  const groups = today ? groupFollowUps(rows, today) : null;

  const [expanded, setExpanded] = useState(DEFAULT_EXPANDED);
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const [announcement, setAnnouncement] = useState("");
  const [focusRequest, setFocusRequest] = useState<FocusTarget | null>(null);
  const focusAfterDialog = useRef<FocusTarget | null>(null);

  // Runs after the list re-rendered with the server's row, so the target exists.
  useEffect(() => {
    if (focusRequest && focusIn(sectionRef.current, focusRequest)) setFocusRequest(null);
  }, [focusRequest, data.followUps, expanded]);

  /** Dialogs return focus here (instead of the menu item that opened them, which is gone). */
  const onDialogCloseAutoFocus = (event: Event) => {
    const target = focusAfterDialog.current;
    focusAfterDialog.current = null;
    if (!target) return;
    event.preventDefault();
    setFocusRequest(target);
  };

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

  const failure = (result: ActionResult<unknown> | null, what: string, retry: () => void) => {
    const retryAction = { label: "Retry", onClick: retry };
    if (result === null) {
      toast.error(`No answer from the server, so it is not certain whether “${what}” was changed.`, { action: retryAction });
    } else if (!result.ok && result.kind === "unauthorized") {
      toast.error(result.message, { description: <SignInAgainLink />, action: retryAction });
    } else if (!result.ok && (result.kind === "validation" || result.kind === "invalid")) {
      toast.error(result.message);
    } else if (!result.ok) {
      toast.error(result.message, { action: retryAction });
    }
  };

  const toggle = async (row: FollowUpRow) => {
    if (inFlight.current.has(row.id)) return;
    inFlight.current.add(row.id);
    setPendingIds(new Set(inFlight.current));
    const completing = !row.is_completed;
    let result: ActionResult<FollowUpRow> | null;
    try {
      result = completing ? await completeFollowUp(row.id) : await reopenFollowUp(row.id);
    } catch {
      result = null;
    }
    inFlight.current.delete(row.id);
    setPendingIds(new Set(inFlight.current));

    if (result?.ok) {
      const saved = result.data;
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
      dispatch({ type: "upsertFollowUp", followUp: saved });
      return;
    }
    if (result && !result.ok && result.kind === "not_found") {
      setFocusRequest(neighbourOf(row, groups));
      dispatch({ type: "removeFollowUp", id: row.id });
      toast.error(result.message);
      router.refresh();
      return;
    }
    // Nothing changes on screen: the checkbox keeps the server's state.
    failure(result, row.title, () => void toggle(row));
  };

  const openDialog = (next: NonNullable<Dialog>) => {
    focusAfterDialog.current = { kind: "menu", id: next.row.id };
    setDialog(next);
  };

  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };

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
                  pending={pendingIds.has(row.id)}
                  onToggle={() => void toggle(row)}
                  onEdit={() => openDialog({ type: "edit", row })}
                  onMove={() => openDialog({ type: "move", row })}
                  onDelete={() => openDialog({ type: "delete", row })}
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
        onEditExisting={(row) => {
          focusAfterDialog.current = { kind: "add" };
          setDialog({ type: "edit", row });
        }}
      />

      {dialog?.type === "edit" && (
        <FollowUpDialog
          key={dialog.row.id}
          mode="edit"
          row={data.followUps.find((f) => f.id === dialog.row.id) ?? dialog.row}
          open
          onOpenChange={closeDialog}
          onCloseAutoFocus={onDialogCloseAutoFocus}
          onSaved={(row) => {
            if (row.entity_id !== entity.id) return;
            const key = today ? groupOf(row, today) : "undated";
            const before = today ? groupOf(dialog.row, today) : key;
            if (key !== before) reveal(key);
            focusAfterDialog.current = { kind: "toggle", id: row.id };
            announce(key !== before ? `“${row.title}” saved and moved to ${GROUP_LABEL[key]}.` : `“${row.title}” saved.`);
          }}
        />
      )}
      {dialog?.type === "move" && (
        <MoveFollowUpDialog
          key={dialog.row.id}
          row={dialog.row}
          open
          onOpenChange={closeDialog}
          onCloseAutoFocus={onDialogCloseAutoFocus}
          onMoved={(row, target) => {
            focusAfterDialog.current = neighbourOf(dialog.row, groups);
            announce(`“${row.title}” moved to ${KIND_LABEL[target.kind].one.toLowerCase()} “${target.name}”.`);
          }}
        />
      )}
      {dialog?.type === "delete" && (
        <DeleteFollowUpDialog
          key={dialog.row.id}
          row={dialog.row}
          open
          onOpenChange={closeDialog}
          onCloseAutoFocus={onDialogCloseAutoFocus}
          onDeleted={(row) => {
            focusAfterDialog.current = neighbourOf(dialog.row, groups);
            announce(`“${row.title}” deleted.`);
          }}
        />
      )}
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
