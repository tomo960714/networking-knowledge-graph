"use client";

import type { ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { CONFIDENCE_LABEL } from "@/components/connections/add-connection";
import { INTEREST_LABEL, STATUS_LABEL } from "@/components/entries/overviews";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import {
  CONFIDENCE_LEVELS, CONTACT_STATUSES, ENTITY_KINDS, INTEREST_LEVELS,
} from "@/lib/db/constants";
import {
  activeFilterCount, LABEL_ONLY, NO_FILTERS, type Classification, type FilterMode, type GraphFilters,
} from "@/lib/graph/filters";
import { KIND_LABEL } from "@/lib/workspace/types";
import { cn } from "@/lib/utils";
import { onRadioGroupKeyDown, radioTabIndex } from "@/components/ui/radio-group-keys";

const CLASSIFICATION_LABEL: Record<Classification, string> = {
  career_inspiration: "Career inspiration",
  networking_contact: "Networking contact",
};

function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function FiltersPopover({ filters, onChange }: { filters: GraphFilters; onChange: (f: GraphFilters) => void }) {
  const { data } = useWorkspace();
  const count = activeFilterCount(filters);
  const set = <K extends keyof GraphFilters>(key: K, value: GraphFilters[K]) => onChange({ ...filters, [key]: value });

  const group = <T extends string>(
    title: string,
    key: "kinds" | "tagIds" | "interest" | "contactStatus" | "classifications" | "typeIds" | "confidence",
    options: readonly { value: T; label: string }[],
    hint?: string,
  ): ReactNode => (
    <fieldset className="grid gap-1.5">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">
        {title}
        {hint && <span className="font-normal"> · {hint}</span>}
      </legend>
      {options.length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
      {options.map((o) => {
        const id = `filter-${key}-${o.value}`;
        const values = filters[key] as readonly string[];
        return (
          <label key={o.value} htmlFor={id} className="flex items-center gap-2 text-sm">
            <Checkbox
              id={id}
              checked={values.includes(o.value)}
              onCheckedChange={() => set(key, toggle(values, o.value) as never)}
            />
            {o.label}
          </label>
        );
      })}
    </fieldset>
  );

  const types = [...data.relationshipTypes]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({ value: t.id, label: t.name }));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" aria-label={`Filters${count ? ` (${count} active)` : ""}`}>
          <SlidersHorizontal className="size-4" aria-hidden /> Filters
          {count > 0 && <Badge className="ml-0.5 h-5 px-1.5">{count}</Badge>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-80 overflow-y-auto">
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <p className="text-xs font-medium text-muted-foreground">Show</p>
            <div role="radiogroup" aria-label="Filter mode" onKeyDown={onRadioGroupKeyDown} className="flex gap-1 rounded-lg bg-muted p-1">
              {(["strict", "contextual"] as FilterMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={filters.mode === mode}
                  tabIndex={radioTabIndex(filters.mode === mode)}
                  onClick={() => set("mode", mode)}
                  className={cn(
                    "flex-1 rounded-md px-2 py-1 text-sm",
                    filters.mode === mode ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {mode === "strict" ? "Matches only" : "Matches + linked"}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {filters.mode === "strict"
                ? "Strict: only matching entries and the connections between them."
                : "Contextual: matching entries plus entries directly linked to them (shown faded)."}
            </p>
          </div>
          {group("Entry type", "kinds", ENTITY_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k].many })))}
          {group("Tags", "tagIds", [...data.tags].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ value: t.id, label: t.name })), "companies & people")}
          {group("Interest", "interest", INTEREST_LEVELS.map((v) => ({ value: v, label: INTEREST_LABEL[v] })), "companies")}
          {group("Contact status", "contactStatus", CONTACT_STATUSES.map((v) => ({ value: v, label: STATUS_LABEL[v] })), "people")}
          {group("Classification", "classifications", (Object.keys(CLASSIFICATION_LABEL) as Classification[]).map((v) => ({ value: v, label: CLASSIFICATION_LABEL[v] })), "people")}
          {group("Relationship type", "typeIds", [...types, { value: LABEL_ONLY, label: "Custom label only" }])}
          {group("Confidence", "confidence", CONFIDENCE_LEVELS.map((v) => ({ value: v, label: CONFIDENCE_LABEL[v] })))}
          <p className="text-xs text-muted-foreground">
            Attribute filters apply to the kinds that have the attribute; use “Entry type” to hide other kinds.
          </p>
          <Button size="sm" variant="ghost" disabled={count === 0} onClick={() => onChange({ ...NO_FILTERS, mode: filters.mode })}>
            Clear filters
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
