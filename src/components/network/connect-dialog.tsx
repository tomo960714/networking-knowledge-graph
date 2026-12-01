"use client";

import { useState } from "react";
import { AddConnection } from "@/components/connections/add-connection";
import { DiscardChangesDialog } from "@/components/forms/discard-changes-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { RelationshipRow } from "@/lib/db/database.types";

/** "New connection" after dragging from one node to another. */
export function ConnectDialog({
  sourceId, targetId, onClose, onCreated,
}: {
  sourceId: string;
  targetId: string;
  onClose: () => void;
  onCreated: (relationship: RelationshipRow) => void;
}) {
  const { entries } = useWorkspace();
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const self = entries.get(sourceId);
  const other = entries.get(targetId);
  if (!self || !other) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) { if (dirty) setConfirming(true); else onClose(); } }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New connection</DialogTitle>
          <DialogDescription>
            {self.name} and {other.name}
          </DialogDescription>
        </DialogHeader>
        <AddConnection self={self} initialOther={other} onDone={onClose} onCreated={onCreated} onDirtyChange={setDirty} />
      </DialogContent>
      <DiscardChangesDialog open={confirming} what="the new connection" onKeep={() => setConfirming(false)} onDiscard={onClose} />
    </Dialog>
  );
}
