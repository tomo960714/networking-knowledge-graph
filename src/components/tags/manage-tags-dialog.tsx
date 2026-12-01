"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteTag, renameTag } from "@/app/actions/details";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { LIMITS } from "@/lib/db/constants";
import type { TagRow } from "@/lib/db/database.types";

/** Rename or delete tags. Renaming applies everywhere the tag is used. */
export function ManageTagsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { data } = useWorkspace();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Manage tags</DialogTitle>
          <DialogDescription>Tags are shared by companies and people.</DialogDescription>
        </DialogHeader>
        {data.tags.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tags yet.</p>
        ) : (
          <ul className="grid max-h-80 gap-2 overflow-y-auto">
            {data.tags.map((tag) => <TagRowEditor key={tag.id} tag={tag} />)}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TagRowEditor({ tag }: { tag: TagRow }) {
  const { data, dispatch } = useWorkspace();
  const [name, setName] = useState(tag.name);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const usage = data.entityTags.filter((t) => t.tag_id === tag.id).length;

  const save = async () => {
    if (name.trim() === tag.name) return;
    try {
      const result = await renameTag(tag.id, name);
      if (!result.ok) return setError(result.kind === "conflict" ? "A tag with this name already exists." : (result.fieldErrors?.name ?? result.message));
      setError(null);
      dispatch({ type: "upsertTag", tag: result.data });
      setName(result.data.name);
    } catch {
      setError("Could not reach the server. Not saved.");
    }
  };

  const remove = async () => {
    try {
      const result = await deleteTag(tag.id);
      if (!result.ok) return toast.error(result.message);
      dispatch({ type: "removeTag", id: tag.id });
    } catch {
      toast.error("Could not reach the server. The tag was not deleted.");
    }
  };

  return (
    <li className="grid gap-1">
      <div className="flex items-center gap-2">
        <Input
          aria-label={`Tag name: ${tag.name}`}
          value={name}
          maxLength={LIMITS.tagName}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => { if (e.key === "Enter") void save(); }}
        />
        <span className="w-14 shrink-0 text-right text-xs text-muted-foreground">{usage} use{usage === 1 ? "" : "s"}</span>
        {confirming ? (
          <Button size="sm" variant="destructive" onClick={() => void remove()}>Confirm</Button>
        ) : (
          <Button size="icon-sm" variant="ghost" aria-label={`Delete tag ${tag.name}`} onClick={() => setConfirming(true)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      {confirming && <p className="text-xs text-muted-foreground">Removes “{tag.name}” from {usage} entr{usage === 1 ? "y" : "ies"}. The entries stay.</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </li>
  );
}
