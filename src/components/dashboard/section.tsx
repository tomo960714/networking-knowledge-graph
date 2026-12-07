"use client";

/**
 * Building blocks of the dashboard's sections: a labelled section with an h2
 * heading (focusable, so summary links and focus fallbacks can land on it),
 * an optional disclosure toggle, and "Show all" for long lists.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LIST_PREVIEW } from "@/lib/dashboard/derive";
import { cn } from "@/lib/utils";

/** Stable ids: the summary links and focus fallbacks point at `<id>-heading`. */
export const SECTION_ID = {
  overdue: "dashboard-overdue",
  upcoming: "dashboard-upcoming",
  undated: "dashboard-undated",
  completed: "dashboard-completed",
  reconnect: "dashboard-reconnect",
  recommended: "dashboard-recommended",
  meetings: "dashboard-meetings",
  status: "dashboard-status",
} as const;

export type SectionKey = keyof typeof SECTION_ID;

export const headingId = (key: SectionKey) => `${SECTION_ID[key]}-heading`;

/** Moves focus to a section's heading and scrolls it into view (summary links, fallbacks). */
export function focusSectionHeading(key: SectionKey): boolean {
  const el = document.getElementById(headingId(key));
  if (!el) return false;
  el.scrollIntoView?.({ block: "start" });
  el.focus();
  return true;
}

export function DashboardSection({
  sectionKey, title, count, collapsible = false, expanded = true, onToggleExpanded, intro, children, className,
}: {
  sectionKey: SectionKey;
  title: string;
  /** Shown after the title, e.g. "(12)". */
  count?: number;
  collapsible?: boolean;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  /** A short line under the heading. */
  intro?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const bodyId = useId();
  const label = count === undefined ? title : `${title} (${count})`;
  return (
    <section id={SECTION_ID[sectionKey]} aria-labelledby={headingId(sectionKey)} className={cn("grid gap-2 rounded-lg border p-3", className)}>
      <h2 id={headingId(sectionKey)} tabIndex={-1} className="text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={onToggleExpanded}
            className="inline-flex items-center gap-1 rounded-sm text-left hover:text-foreground/80"
          >
            {expanded ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
            {label}
          </button>
        ) : (
          label
        )}
      </h2>
      {intro && <div className="text-xs text-muted-foreground">{intro}</div>}
      <div id={bodyId} hidden={!expanded} className="grid gap-2">
        {children}
      </div>
    </section>
  );
}

/** A compact empty state inside a section. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/**
 * The first LIST_PREVIEW items, or all after "Show all". Rows that leave the
 * list are replaced by the next ones automatically (the list is derived).
 * After "Show all", focus moves to the first newly shown item.
 */
export function usePreview<T>(items: readonly T[]) {
  const [showAll, setShowAll] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const focusFirstNew = useRef(false);
  useEffect(() => {
    if (!showAll || !focusFirstNew.current) return;
    focusFirstNew.current = false;
    const item = listRef.current?.children.item(LIST_PREVIEW);
    item?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus();
  }, [showAll]);
  const visible = showAll ? items : items.slice(0, LIST_PREVIEW);
  const hidden = items.length - visible.length;
  const more =
    hidden > 0 ? (
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="justify-self-start"
        onClick={() => {
          focusFirstNew.current = true;
          setShowAll(true);
        }}
      >
        Show all {items.length}
      </Button>
    ) : null;
  return { visible, listRef, more, showAll };
}
