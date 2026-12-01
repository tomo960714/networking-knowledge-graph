"use client";

import { useMemo, useState } from "react";
import { Plus, Settings2, X } from "lucide-react";
import { toast } from "sonner";
import { addTagToEntity, createTag, removeTagFromEntity } from "@/app/actions/details";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { LIMITS } from "@/lib/db/constants";
import { ManageTagsDialog } from "./manage-tags-dialog";

/** Tags on one company or person: remove, add existing, or create new. */
export function TagInput({ entity }: { entity: { id: string; kind: "company" | "person" } }) {
  const { data, dispatch, tagsById } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const assigned = useMemo(
    () => data.entityTags.filter((t) => t.entity_id === entity.id).map((t) => tagsById.get(t.tag_id)).filter((t) => t !== undefined),
    [data.entityTags, entity.id, tagsById],
  );
  const assignedIds = new Set(assigned.map((t) => t.id));
  const available = data.tags.filter((t) => !assignedIds.has(t.id));
  const trimmed = query.trim();
  const exists = data.tags.some((t) => t.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase());

  const add = async (tagId: string) => {
    setBusy(true);
    try {
      const result = await addTagToEntity(entity, tagId);
      if (!result.ok) return toast.error(result.message);
      dispatch({ type: "addEntityTag", row: { entity_id: entity.id, entity_kind: entity.kind, tag_id: tagId, owner_id: "", created_at: "" } });
      setQuery("");
      setOpen(false);
    } catch {
      toast.error("Could not reach the server. The tag was not added.");
    } finally {
      setBusy(false);
    }
  };

  const createAndAdd = async () => {
    if (!trimmed) return;
    setBusy(true);
    try {
      const created = await createTag(trimmed);
      if (!created.ok) return toast.error(created.fieldErrors?.name ?? created.message);
      dispatch({ type: "upsertTag", tag: created.data });
      await add(created.data.id);
    } catch {
      toast.error("Could not reach the server. The tag was not created.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (tagId: string) => {
    try {
      const result = await removeTagFromEntity(entity.id, tagId);
      if (!result.ok) return toast.error(result.message);
      dispatch({ type: "removeEntityTag", entityId: entity.id, tagId });
    } catch {
      toast.error("Could not reach the server. The tag was not removed.");
    }
  };

  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">Tags</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {assigned.map((tag) => (
          <Badge key={tag.id} variant="secondary" className="gap-1 pr-1">
            {tag.name}
            <button
              type="button"
              onClick={() => void remove(tag.id)}
              className="rounded-sm p-0.5 hover:bg-foreground/10"
              aria-label={`Remove tag ${tag.name}`}
            >
              <X className="size-3" aria-hidden />
            </button>
          </Badge>
        ))}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="xs" className="gap-1" disabled={busy}>
              <Plus className="size-3" aria-hidden /> Add tag
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-0" align="start">
            <Command>
              <CommandInput placeholder="Search or create…" value={query} onValueChange={setQuery} maxLength={LIMITS.tagName} />
              <CommandList>
                <CommandEmpty>{trimmed ? "No matching tag." : "No tags yet."}</CommandEmpty>
                {available.length > 0 && (
                  <CommandGroup heading="Tags">
                    {available.map((tag) => (
                      <CommandItem key={tag.id} value={tag.name} onSelect={() => void add(tag.id)}>{tag.name}</CommandItem>
                    ))}
                  </CommandGroup>
                )}
                {trimmed && !exists && (
                  <CommandGroup>
                    <CommandItem value={`__create__${trimmed}`} onSelect={() => void createAndAdd()}>
                      <Plus className="size-3.5" aria-hidden /> Create “{trimmed}”
                    </CommandItem>
                  </CommandGroup>
                )}
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value="__manage__" onSelect={() => { setOpen(false); setManageOpen(true); }}>
                    <Settings2 className="size-3.5" aria-hidden /> Manage tags…
                  </CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      <ManageTagsDialog open={manageOpen} onOpenChange={setManageOpen} />
    </div>
  );
}
