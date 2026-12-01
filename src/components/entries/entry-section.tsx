"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { MousePointerClick, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useSelection } from "@/components/workspace/use-selection";
import { rowsOf, useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import { KIND_LABEL } from "@/lib/workspace/types";
import { CreateEntryDialog } from "./create-entry-dialog";
import { DetailsPanel } from "./details-panel";

// Must match Tailwind's `lg` breakpoint: the desktop panel is also `hidden lg:block`,
// because server-rendered HTML assumes desktop until the browser takes over.
const DESKTOP = "(min-width: 1024px)";
export function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(DESKTOP);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

export type ListProps = { query: string; selectedId: string | null; onSelect: (id: string) => void };

/** Shared layout of the Tasks, Companies and People sections. */
export function EntrySection({
  kind, searchPlaceholder, renderList, toolbar,
}: {
  kind: EntityKind;
  searchPlaceholder: string;
  renderList: (props: ListProps) => ReactNode;
  toolbar?: ReactNode;
}) {
  const { data } = useWorkspace();
  const [selectedId, select] = useSelection();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const isDesktop = useIsDesktop();
  const rows = rowsOf(data, kind);
  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const label = KIND_LABEL[kind];

  const panel = selected ? (
    <DetailsPanel key={selected.id} kind={kind} row={selected} onClose={() => select(null)} onSelect={select} />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
      <MousePointerClick className="size-5" aria-hidden />
      {selectedId ? "This entry no longer exists." : `Select a ${label.one.toLowerCase()} to see its details.`}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <h1 className="mr-2 text-lg font-semibold tracking-tight">
            {label.many} <span className="text-sm font-normal text-muted-foreground">{rows.length}</span>
          </h1>
          <div className="relative min-w-40 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={`Search ${label.many.toLowerCase()}`}
              className="pl-8"
            />
          </div>
          {toolbar}
          <Button size="sm" onClick={() => setCreating(true)} className="ml-auto">
            <Plus className="size-4" aria-hidden /> New {label.one.toLowerCase()}
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{renderList({ query, selectedId, onSelect: select })}</div>
      </div>

      {isDesktop ? (
        <aside className="hidden w-[28rem] shrink-0 border-l lg:block">{panel}</aside>
      ) : (
        <Sheet open={selected !== null} onOpenChange={(open) => { if (!open) select(null); }}>
          <SheetContent side="right" className="w-full p-0 sm:max-w-md" showCloseButton={false}>
            <SheetTitle className="sr-only">{label.one} details</SheetTitle>
            {panel}
          </SheetContent>
        </Sheet>
      )}

      <CreateEntryDialog kind={kind} open={creating} onOpenChange={setCreating} onCreated={(row) => select(row.id)} />
    </div>
  );
}

export function EmptyList({ children }: { children: ReactNode }) {
  return <p className="p-8 text-center text-sm text-muted-foreground">{children}</p>;
}
