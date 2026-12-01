"use client";

import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { AddConnection } from "@/components/connections/add-connection";
import { RelationshipItem } from "@/components/connections/connections-tab";
import { KIND_ICON } from "@/components/connections/entry-picker";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { pairKey } from "@/lib/graph/model";
import { describeRelationship } from "@/lib/relationships/describe";

/**
 * Every relationship between the two entries of a selected edge, listed
 * individually with type, direction, confidence and description, each
 * editable and deletable. Relationships hidden by the current filters are
 * counted, not silently dropped.
 */
export function RelationshipPanel({
  a, b, displayedIds, onClose, onOpenEntry,
}: {
  a: string;
  b: string;
  /** Relationship ids drawn by the selected edge (after filters). */
  displayedIds: ReadonlySet<string>;
  onClose: () => void;
  onOpenEntry: (id: string) => void;
}) {
  const { data, entries, typesById } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const self = entries.get(a);
  const other = entries.get(b);

  const all = useMemo(
    () =>
      data.relationships
        .filter((r) => pairKey(r.source_id, r.target_id) === pairKey(a, b))
        .sort((x, y) => (x.created_at < y.created_at ? -1 : x.created_at > y.created_at ? 1 : x.id < y.id ? -1 : 1)),
    [data.relationships, a, b],
  );
  if (!self || !other) return null;
  const shown = all.filter((r) => displayedIds.has(r.id));
  const hiddenCount = all.length - shown.length;
  const SelfIcon = KIND_ICON[self.kind];
  const OtherIcon = KIND_ICON[other.kind];

  return (
    <section aria-label="Relationships" className="flex h-full min-h-0 flex-col">
      <header className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">
            {all.length} relationship{all.length === 1 ? "" : "s"}
          </h2>
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            <button type="button" className="inline-flex items-center gap-1 hover:text-foreground hover:underline" onClick={() => onOpenEntry(self.id)}>
              <SelfIcon className="size-3.5" aria-hidden /> {self.name}
            </button>
            <span aria-hidden>and</span>
            <button type="button" className="inline-flex items-center gap-1 hover:text-foreground hover:underline" onClick={() => onOpenEntry(other.id)}>
              <OtherIcon className="size-3.5" aria-hidden /> {other.name}
            </button>
          </p>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close relationships" onClick={onClose}>
          <X className="size-4" aria-hidden />
        </Button>
      </header>
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-4 py-4">
        {all.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No relationships remain between them.</p>}
        {shown.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {shown.map((r) => (
              <RelationshipItem
                key={r.id}
                view={describeRelationship(r, self.id, typesById)}
                self={self}
                counterpart={other}
                defaultOpen={all.length === 1}
                showDirection
              />
            ))}
          </ul>
        )}
        {hiddenCount > 0 && (
          <p className="text-xs text-muted-foreground">
            {hiddenCount} more relationship{hiddenCount === 1 ? " is" : "s are"} hidden by the current filters.
          </p>
        )}
        {adding ? (
          <AddConnection self={self} initialOther={other} onDone={() => setAdding(false)} />
        ) : (
          <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setAdding(true)}>
            <Plus className="size-4" aria-hidden /> Add another relationship
          </Button>
        )}
      </div>
    </section>
  );
}
