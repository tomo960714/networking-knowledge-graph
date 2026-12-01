"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { createEntry } from "@/app/actions/entries";
import { useUnfinishedForm } from "@/components/autosave/autosave-provider";
import { DiscardChangesDialog } from "@/components/forms/discard-changes-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import { useDuplicateWarnings } from "./duplicates";
import { KIND_LABEL, type EntryRow } from "@/lib/workspace/types";
import { cn } from "@/lib/utils";
import { onRadioGroupKeyDown, radioTabIndex } from "@/components/ui/radio-group-keys";

/**
 * Name-only creation. For companies and people, possible duplicates are shown
 * as an advisory warning; "Create anyway" always works.
 */
export function CreateEntryDialog({
  kind: initialKind, open, onOpenChange, onCreated, parentId = null, initialName = "", kindOptions,
}: {
  kind: EntityKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (row: EntryRow) => void;
  parentId?: string | null;
  initialName?: string;
  /** Lets the user choose between these kinds (e.g. quick-create in the graph). */
  kindOptions?: readonly EntityKind[];
}) {
  const { dispatch, entries } = useWorkspace();
  const [chosenKind, setKind] = useState<EntityKind>(initialKind);
  const kind = kindOptions && !kindOptions.includes(chosenKind) ? kindOptions[0] : chosenKind;
  const [name, setName] = useState(initialName);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const duplicates = useDuplicateWarnings(kind, { name });
  const label = KIND_LABEL[kind].one.toLowerCase();
  const parentName = parentId ? entries.get(parentId)?.name : null;
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // Only typed text counts as meaningful input (an untouched dialog closes at once).
  const dirty = open && name.trim() !== "" && name.trim() !== initialName.trim();
  useUnfinishedForm(`create-entry:${useId()}`, dirty);
  const requestClose = () => (dirty ? setConfirmingDiscard(true) : onOpenChange(false));

  const reset = () => {
    setName(initialName);
    setError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("Enter a name.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const input: Record<string, unknown> = { name };
      if (kind === "task" && parentId) input.parent_id = parentId;
      const result = await createEntry(kind, input);
      if (!result.ok) {
        setError(result.fieldErrors?.name ?? result.message);
        return;
      }
      dispatch({ type: "upsertEntry", kind, row: result.data });
      onCreated(result.data);
      onOpenChange(false);
      reset();
    } catch {
      setError("Could not reach the server. Your text is kept — try again.");
    } finally {
      setPending(false);
    }
  };

  const title = useMemo(
    () => (parentName ? `New subtask of “${parentName}”` : `New ${label}`),
    [label, parentName],
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (pending) return; if (o) onOpenChange(true); else requestClose(); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Only the name is needed. Add details later in the panel.</DialogDescription>
          </DialogHeader>
          {kindOptions && kindOptions.length > 1 && (
            <div role="radiogroup" aria-label="Kind of entry" onKeyDown={onRadioGroupKeyDown} className="flex gap-1 rounded-lg bg-muted p-1">
              {kindOptions.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={k === kind}
                  tabIndex={radioTabIndex(k === kind)}
                  onClick={() => setKind(k)}
                  className={cn(
                    "flex-1 rounded-md px-2 py-1 text-sm",
                    k === kind ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {KIND_LABEL[k].one}
                </button>
              ))}
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="create-entry-name">Name</Label>
            <Input
              id="create-entry-name"
              value={name}
              autoFocus
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={error ? true : undefined}
            />
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          </div>
          {duplicates.length > 0 && (
            <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
              <p className="mb-1 flex items-center gap-1.5 font-medium">
                <AlertTriangle className="size-3.5" aria-hidden /> Possible duplicate
              </p>
              <ul className="list-inside list-disc">
                {duplicates.map((d) => (
                  <li key={d.id}>{d.name} <span className="text-amber-700 dark:text-amber-400">({d.reasons})</span></li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={requestClose} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {duplicates.length > 0 ? "Create anyway" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <DiscardChangesDialog
        open={confirmingDiscard}
        what={`the new ${label}`}
        onKeep={() => setConfirmingDiscard(false)}
        onDiscard={() => { setConfirmingDiscard(false); reset(); onOpenChange(false); }}
      />
    </Dialog>
  );
}
