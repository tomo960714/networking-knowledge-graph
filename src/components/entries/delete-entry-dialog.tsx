"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { deleteEntry, deleteTaskKeepChildren, deleteTaskSubtree } from "@/app/actions/entries";
import { useAutosaveRegistry } from "@/components/autosave/autosave-provider";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import { entryRemovalCascade } from "@/lib/follow-ups/cascade";
import { descendantIds } from "@/lib/tasks/tree";
import { KIND_LABEL } from "@/lib/workspace/types";
import { entryKey } from "./use-entry-autosave";

type Choice = "plain" | "keep" | "subtree";

/**
 * Confirms deletion. A task with subtasks offers: keep the subtasks (moved
 * up one level), delete the whole subtree, or cancel.
 */
export function DeleteEntryDialog({
  kind, id, open, onOpenChange, onDeleted,
}: {
  kind: EntityKind;
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const router = useRouter();
  const registry = useAutosaveRegistry();
  const { data, dispatch, entries } = useWorkspace();
  const [pending, setPending] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);

  const name = entries.get(id)?.name ?? "this entry";
  const task = kind === "task" ? data.tasks.find((t) => t.id === id) : undefined;
  const descendants = kind === "task" ? descendantIds(data.tasks, id) : new Set<string>();
  const childCount = data.tasks.filter((t) => t.parent_id === id).length;
  const connectionCount = data.relationships.filter((r) => r.source_id === id || r.target_id === id).length;
  const subtreeIds = [id, ...descendants];
  const subtreeConnections = data.relationships.filter(
    (r) => subtreeIds.includes(r.source_id) || subtreeIds.includes(r.target_id),
  ).length;
  // Same rules as the workspace reducer (src/lib/follow-ups/cascade.ts).
  const own = entryRemovalCascade(data.followUps, data.notes, [id]);
  const subtree = childCount > 0 ? entryRemovalCascade(data.followUps, data.notes, subtreeIds) : own;
  const showsFollowUps =
    own.deleted.size + own.clearedMeeting.size + (childCount > 0 ? subtree.deleted.size + subtree.clearedMeeting.size : 0) > 0;

  const run = async (choice: Choice) => {
    setPending(choice);
    setError(null);
    try {
      const result =
        choice === "keep" ? await deleteTaskKeepChildren(id)
        : choice === "subtree" ? await deleteTaskSubtree(id)
        : await deleteEntry(kind, id);
      if (!result.ok) {
        // Data changed elsewhere (e.g. a subtask was added): reload and re-ask.
        if (result.kind === "has_children") router.refresh();
        setError(result.message);
        return;
      }
      const removed = choice === "subtree" ? subtreeIds : [id];
      if (choice === "keep") dispatch({ type: "reparentChildren", fromParentId: id, toParentId: task?.parent_id ?? null });
      dispatch({ type: "removeEntries", ids: removed });
      for (const removedId of removed) registry.remove(entryKey(removedId));
      toast.success(choice === "subtree" ? `Deleted “${name}” and ${removed.length - 1} subtask(s)` : `Deleted “${name}”`);
      onDeleted();
      onOpenChange(false);
      router.refresh(); // reload related data (relationships, notes) from the server
    } catch {
      setError("Could not reach the server. Nothing was deleted — try again.");
    } finally {
      setPending(null);
    }
  };

  const busy = pending !== null;
  const spinner = (choice: Choice) => pending === choice && <Loader2 className="size-4 animate-spin" aria-hidden />;

  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{name}”?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              {childCount > 0 ? (
                <>
                  <p>
                    This task has {childCount} direct subtask{childCount === 1 ? "" : "s"} ({descendants.size} in
                    total). Choose what happens to them.
                  </p>
                  <ul className="list-inside list-disc text-muted-foreground">
                    <li>
                      <strong>Keep subtasks:</strong> they move up to {task?.parent_id ? `“${entries.get(task.parent_id)?.name}”` : "the top level"}.
                      {own.deleted.size > 0 && ` Its own ${count(own.deleted.size, "follow-up")} ${own.deleted.size === 1 ? "is" : "are"} deleted; the subtasks keep theirs.`}
                    </li>
                    <li>
                      <strong>Delete subtree:</strong> removes all {subtreeIds.length} tasks and their {subtreeConnections} connection(s) and notes
                      {subtree.deleted.size > 0 ? `, and ${count(subtree.deleted.size, "follow-up")} linked to them.` : "."}
                    </li>
                  </ul>
                </>
              ) : (
                <>
                  <p>
                    This also removes its {connectionCount} connection{connectionCount === 1 ? "" : "s"}, notes and tag
                    assignments. Other {KIND_LABEL.task.many.toLowerCase()}, companies and people are not affected.
                  </p>
                  {own.deleted.size > 0 && <p>Its {count(own.deleted.size, "follow-up")} {own.deleted.size === 1 ? "is" : "are"} deleted too.</p>}
                  {own.clearedMeeting.size > 0 && (
                    <p>
                      {count(own.clearedMeeting.size, "follow-up")} on other entries {own.clearedMeeting.size === 1 ? "is" : "are"} kept;
                      only {own.clearedMeeting.size === 1 ? "its" : "their"} link to this person&apos;s meetings is removed.
                    </p>
                  )}
                </>
              )}
              {showsFollowUps && (
                <p className="text-xs text-muted-foreground">
                  Follow-up counts are based on the data loaded in this tab; the database removes whatever exists when you confirm.
                </p>
              )}
              {error && <p role="alert" className="text-destructive">{error}</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          {childCount > 0 ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => void run("keep")}>{spinner("keep")} Keep subtasks</Button>
              <Button variant="destructive" disabled={busy} onClick={() => void run("subtree")}>{spinner("subtree")} Delete subtree</Button>
            </>
          ) : (
            <Button variant="destructive" disabled={busy} onClick={() => void run("plain")}>{spinner("plain")} Delete</Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
