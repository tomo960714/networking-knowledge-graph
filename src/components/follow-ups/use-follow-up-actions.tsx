"use client";

/**
 * The follow-up mutations shared by every view that lists follow-ups (an
 * entry's Overview, the dashboard): complete / reopen with a per-row pending
 * guard, the edit, move and delete dialogs, failure toasts with manual Retry
 * and "Sign in again", and the "already deleted" (not_found) handling.
 *
 * Every change is server-confirmed: the workspace is updated only with the
 * row the server returned (no optimistic updates), and nothing is retried
 * automatically. What depends on the view — its groups, which rows are
 * visible, where focus goes, what is announced — stays with the view, which
 * provides it through the callbacks below.
 */

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { completeFollowUp, reopenFollowUp } from "@/app/actions/follow-ups";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { ActionResult } from "@/lib/actions/result";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { EntryRef } from "@/lib/workspace/types";
import { DeleteFollowUpDialog } from "./delete-follow-up-dialog";
import { FollowUpDialog } from "./follow-up-dialog";
import { MoveFollowUpDialog } from "./move-follow-up-dialog";

export type FollowUpDialogType = "edit" | "move" | "delete";

type OpenDialog = { type: FollowUpDialogType; row: FollowUpRow } | null;

/** What the view decides. `F` is the view's own description of a focus target. */
export type FollowUpActionsView<F> = {
  /** Where focus returns when a dialog closes without a more specific target (the row's menu button). */
  menuTarget: (row: FollowUpRow) => F;
  /** Moves focus once the view has re-rendered. */
  requestFocus: (target: F) => void;
  /** Completed (`completing`) or reopened, confirmed by the server; called before the workspace update. */
  onToggled: (before: FollowUpRow, saved: FollowUpRow, completing: boolean) => void;
  /** The server no longer has the follow-up; called before it is removed from the workspace. */
  onToggleGone: (row: FollowUpRow) => void;
  /** Edited. Returns where focus goes when the dialog closes (undefined: the menu button). */
  onSaved: (before: FollowUpRow, saved: FollowUpRow) => F | undefined;
  /** Linked to another entry. Returns the focus target after the dialog closes. */
  onMoved: (before: FollowUpRow, saved: FollowUpRow, target: EntryRef) => F | undefined;
  /** Deleted (or found already deleted). Returns the focus target after the dialog closes. */
  onDeleted: (before: FollowUpRow) => F | undefined;
};

export function useFollowUpActions<F>(view: FollowUpActionsView<F>) {
  const router = useRouter();
  const { data, dispatch } = useWorkspace();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  // Synchronous guard: one completion request per row at a time.
  const inFlight = useRef(new Set<string>());
  const focusAfterDialog = useRef<F | null>(null);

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

  /** Completes an open follow-up or reopens a completed one. */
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
      view.onToggled(row, result.data, completing);
      dispatch({ type: "upsertFollowUp", followUp: result.data });
      return;
    }
    if (result && !result.ok && result.kind === "not_found") {
      view.onToggleGone(row);
      dispatch({ type: "removeFollowUp", id: row.id });
      toast.error(result.message);
      router.refresh();
      return;
    }
    // Nothing changes on screen: the checkbox keeps the server's state.
    failure(result, row.title, () => void toggle(row));
  };

  /** Opens a dialog for the row; focus returns to `returnFocus` (default: the row's menu button). */
  const openDialog = (type: FollowUpDialogType, row: FollowUpRow, returnFocus?: F) => {
    focusAfterDialog.current = returnFocus ?? view.menuTarget(row);
    setDialog({ type, row });
  };

  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };

  /** Dialogs return focus here (instead of the menu item that opened them, which is gone). */
  const onDialogCloseAutoFocus = (event: Event) => {
    const target = focusAfterDialog.current;
    focusAfterDialog.current = null;
    if (target === null) return;
    event.preventDefault();
    view.requestFocus(target);
  };

  const keepFocus = (target: F | undefined) => {
    if (target !== undefined) focusAfterDialog.current = target;
  };

  const dialogs: ReactNode = (
    <>
      {dialog?.type === "edit" && (
        <FollowUpDialog
          key={dialog.row.id}
          mode="edit"
          row={data.followUps.find((f) => f.id === dialog.row.id) ?? dialog.row}
          open
          onOpenChange={closeDialog}
          onCloseAutoFocus={onDialogCloseAutoFocus}
          onSaved={(row) => keepFocus(view.onSaved(dialog.row, row))}
        />
      )}
      {dialog?.type === "move" && (
        <MoveFollowUpDialog
          key={dialog.row.id}
          row={dialog.row}
          open
          onOpenChange={closeDialog}
          onCloseAutoFocus={onDialogCloseAutoFocus}
          onMoved={(row, target) => keepFocus(view.onMoved(dialog.row, row, target))}
        />
      )}
      {dialog?.type === "delete" && (
        <DeleteFollowUpDialog
          key={dialog.row.id}
          row={dialog.row}
          open
          onOpenChange={closeDialog}
          onCloseAutoFocus={onDialogCloseAutoFocus}
          onDeleted={() => keepFocus(view.onDeleted(dialog.row))}
        />
      )}
    </>
  );

  return { pendingIds, toggle, openDialog, dialogs };
}
