"use client";

import { useState } from "react";
import { AlertTriangle, Building2, ChevronsUpDown, ListTree, Loader2, Plus, User } from "lucide-react";
import { toast } from "sonner";
import { createEntry } from "@/app/actions/entries";
import { useDuplicateWarnings } from "@/components/entries/duplicates";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";

export const KIND_ICON = { task: ListTree, company: Building2, person: User } as const;

/**
 * Search tasks, companies and people of the allowed kinds — or create a new
 * one from the typed name without leaving the form. With `onCreateRequest`,
 * nothing is created here: the caller receives the kind and name and creates
 * the entry later (e.g. together with a relationship).
 */
export function EntryPicker({
  id, kinds, excludeId, value, onChange, allowCreate = true, placeholder = "Choose or create an entry…", onCreateRequest,
}: {
  id?: string;
  kinds: EntityKind[];
  excludeId: string;
  value: EntryRef | null;
  onChange: (entry: EntryRef) => void;
  allowCreate?: boolean;
  placeholder?: string;
  onCreateRequest?: (kind: EntityKind, name: string) => void;
}) {
  const { entries, dispatch } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<EntityKind | null>(null);
  const trimmed = query.trim();

  const candidates = [...entries.values()]
    .filter((e) => kinds.includes(e.kind) && e.id !== excludeId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const create = async (kind: EntityKind) => {
    if (onCreateRequest) {
      onCreateRequest(kind, trimmed);
      setOpen(false);
      setQuery("");
      return;
    }
    setCreating(kind);
    try {
      const result = await createEntry(kind, { name: trimmed });
      if (!result.ok) return toast.error(result.fieldErrors?.name ?? result.message);
      dispatch({ type: "upsertEntry", kind, row: result.data });
      onChange({ id: result.data.id, kind, name: result.data.name });
      toast.success(`Created ${KIND_LABEL[kind].one.toLowerCase()} “${result.data.name}”`);
      setOpen(false);
      setQuery("");
    } catch {
      toast.error("Could not reach the server. Nothing was created.");
    } finally {
      setCreating(null);
    }
  };

  const SelectedIcon = value ? KIND_ICON[value.kind] : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-normal">
          <span className="flex min-w-0 items-center gap-2 truncate">
            {SelectedIcon && <SelectedIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            {value ? value.name : <span className="text-muted-foreground">{placeholder}</span>}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search by name…" value={query} onValueChange={setQuery} maxLength={200} />
          <CommandList>
            <CommandEmpty>{trimmed ? (allowCreate ? "No match — create it below." : "No match.") : "No entries yet."}</CommandEmpty>
            {kinds.map((kind) => {
              const items = candidates.filter((c) => c.kind === kind);
              if (items.length === 0) return null;
              const Icon = KIND_ICON[kind];
              return (
                <CommandGroup key={kind} heading={KIND_LABEL[kind].many}>
                  {items.map((entry) => (
                    <CommandItem
                      key={entry.id}
                      value={`${entry.name} ${entry.id}`}
                      onSelect={() => { onChange(entry); setOpen(false); setQuery(""); }}
                    >
                      <Icon className="size-4 text-muted-foreground" aria-hidden /> {entry.name}
                    </CommandItem>
                  ))}
                </CommandGroup>
              );
            })}
            {trimmed && allowCreate && (
              <CommandGroup heading="Create new">
                {kinds.map((kind) => (
                  <CreateOption key={kind} kind={kind} name={trimmed} busy={creating} onCreate={() => void create(kind)} />
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function CreateOption({
  kind, name, busy, onCreate,
}: { kind: EntityKind; name: string; busy: EntityKind | null; onCreate: () => void }) {
  const duplicates = useDuplicateWarnings(kind, { name });
  return (
    <CommandItem value={`__create__${kind}__${name}`} onSelect={onCreate} disabled={busy !== null}>
      {busy === kind ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
      <span>New {KIND_LABEL[kind].one.toLowerCase()} “{name}”</span>
      {duplicates.length > 0 && (
        <span className="ml-auto flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
          <AlertTriangle className="size-3" aria-hidden /> similar: {duplicates[0].name}
        </span>
      )}
    </CommandItem>
  );
}
