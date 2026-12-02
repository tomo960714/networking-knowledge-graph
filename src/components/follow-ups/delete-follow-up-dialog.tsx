"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { deleteFollowUp } from "@/app/actions/follow-ups";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { FollowUpRow } from "@/lib/db/database.types";

const NETWORK_MESSAGE =
  "No answer from the server, so it is not certain whether the follow-up was deleted. Delete again to make sure.";

/**
 * Confirms and deletes one follow-up. It disappears only after the server
 * confirmed the deletion — or reported that it no longer exists (deleted
 * elsewhere): then it is removed here too. Sign-in, network and other
 * failures never count as deleted.
 */
export function DeleteFollowUpDialog({
  row, open, onOpenChange, onDeleted, onCloseAutoFocus,
}: {
  row: FollowUpRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onDeleted: (row: FollowUpRow) => void;
}) {
  const router = useRouter();
  const { dispatch } = useWorkspace();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; signIn: boolean } | null>(null);
  const inFlight = useRef(false);

  const remove = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await deleteFollowUp(row.id);
      if (result.ok || result.kind === "not_found") {
        dispatch({ type: "removeFollowUp", id: row.id });
        onDeleted(row);
        onOpenChange(false);
        if (!result.ok) toast.info("This follow-up had already been deleted.");
        router.refresh();
        return;
      }
      setError({ message: result.message, signIn: result.kind === "unauthorized" });
    } catch {
      setError({ message: NETWORK_MESSAGE, signIn: false });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!pending) onOpenChange(o); }}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete follow-up “{row.title}”?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>This permanently deletes the follow-up. It cannot be undone.</p>
              {error && (
                <p role="alert" className="grid gap-1 text-destructive">
                  <span>{error.message}</span>
                  {error.signIn && <SignInAgainLink className="text-foreground" />}
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={() => void remove()}>
            {pending && <Loader2 className="size-4 animate-spin" aria-hidden />} Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
