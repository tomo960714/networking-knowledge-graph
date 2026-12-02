"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { relinkFollowUp } from "@/app/actions/follow-ups";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { EntryPicker } from "@/components/connections/entry-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { ENTITY_KINDS } from "@/lib/db/constants";
import type { FollowUpRow } from "@/lib/db/database.types";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";

const NETWORK_MESSAGE =
  "No answer from the server, so it is not certain whether the follow-up was moved. Move again to make sure (it is safe).";

/**
 * Links a follow-up to another task, company or person. Server-confirmed:
 * the follow-up leaves the current Overview only after the database stored
 * the new link. Title, description, due date, completion and the originating
 * meeting stay as they are (only the linked entry changes).
 */
export function MoveFollowUpDialog({
  row, open, onOpenChange, onMoved, onCloseAutoFocus,
}: {
  row: FollowUpRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onMoved: (row: FollowUpRow, target: EntryRef) => void;
}) {
  const router = useRouter();
  const { dispatch } = useWorkspace();
  const { openEntry } = useEntryNavigation();
  const pickerId = useId();
  const [target, setTarget] = useState<EntryRef | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; signIn: boolean } | null>(null);
  const inFlight = useRef(false);

  const move = async () => {
    if (!target || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await relinkFollowUp(row.id, { entity_id: target.id, entity_kind: target.kind });
      if (result.ok) {
        dispatch({ type: "upsertFollowUp", followUp: result.data });
        onMoved(result.data, target);
        onOpenChange(false);
        const destination = target;
        toast.success(`Moved to ${KIND_LABEL[destination.kind].one.toLowerCase()} “${destination.name}”`, {
          action: { label: "Open", onClick: () => openEntry(destination.id) },
        });
        return;
      }
      if (result.kind === "not_found") {
        dispatch({ type: "removeFollowUp", id: row.id });
        toast.error(result.message);
        onOpenChange(false);
        router.refresh();
        return;
      }
      setError({
        message: result.fieldErrors?.entity_id
          ? `“${target.name}” no longer exists or is not accessible. Choose another entry.`
          : result.message,
        signIn: result.kind === "unauthorized",
      });
    } catch {
      setError({ message: NETWORK_MESSAGE, signIn: false });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!pending) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-md" onCloseAutoFocus={onCloseAutoFocus}>
        <div className="grid gap-4" aria-busy={pending || undefined}>
          <DialogHeader>
            <DialogTitle>Move follow-up</DialogTitle>
            <DialogDescription>“{row.title}” — choose the task, company or person it belongs to.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={pickerId}>Move to</Label>
            <EntryPicker
              id={pickerId}
              kinds={[...ENTITY_KINDS]}
              excludeId={row.entity_id}
              value={target}
              onChange={(entry) => { setTarget(entry); setError(null); }}
              allowCreate={false}
              placeholder="Choose a task, company or person…"
            />
          </div>
          {target && (
            <p role="status" className="text-sm">
              New entry: <span className="font-medium">{KIND_LABEL[target.kind].one} · {target.name}</span>
            </p>
          )}
          {row.meeting_note_id && (
            <p className="text-xs text-muted-foreground">The link to the meeting it came from is kept.</p>
          )}
          {error && (
            <p role="alert" className="grid gap-1 text-xs text-destructive">
              <span>{error.message}</span>
              {error.signIn && <SignInAgainLink className="text-foreground" />}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={() => void move()} disabled={!target || pending}>
              {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {target ? `Move to ${KIND_LABEL[target.kind].one.toLowerCase()}` : "Move"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
