"use client";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** Asks before throwing away typed input of a form that is not saved until submitted. */
export function DiscardChangesDialog({
  open, what, onKeep, onDiscard, description,
}: {
  open: boolean;
  /** e.g. "the new connection" */
  what: string;
  onKeep: () => void;
  onDiscard: () => void;
  /** Replaces the default explanation (e.g. when the input may already have been saved). */
  description?: string;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) onKeep(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard {what}?</AlertDialogTitle>
          <AlertDialogDescription>{description ?? "What you entered has not been saved yet. Discarding cannot be undone."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
