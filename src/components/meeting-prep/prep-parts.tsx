"use client";

/**
 * Building blocks of the meeting preparation page. Collapsed content is
 * rendered but hidden (the `hidden` attribute: invisible, not focusable, not
 * read), and marked `data-print-expand` so the print stylesheet prints it in
 * full — printing never depends on what is expanded on screen.
 */

import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function PrepSection({ id, title, count, intro, children, className }: {
  id: string;
  title: string;
  count?: number;
  intro?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const headingId = `${id}-heading`;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("grid gap-2 border-t pt-4", className)}>
      <h2 id={headingId} className="text-base font-semibold">
        {title}
        {count !== undefined && <>{" "}<span className="font-normal text-muted-foreground">({count})</span></>}
      </h2>
      {intro && <div className="text-xs text-muted-foreground">{intro}</div>}
      {children}
    </section>
  );
}

/** A compact line of muted text (empty states, hints). */
export function Muted({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-sm text-muted-foreground", className)}>{children}</p>;
}

/**
 * A disclosure row: the button shows `summary`; the content stays in the
 * document (hidden while collapsed) for printing. In print, the summary is
 * shown as plain text above the content.
 */
export function Disclosure({ summary, label, children, defaultOpen = false }: {
  summary: ReactNode;
  /** Accessible name of the button, e.g. "Meeting 3 May 2026 — Intro call". */
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();
  return (
    <div className="grid gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 justify-self-start rounded-sm text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 print:hidden"
      >
        {open ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}
        {summary}
      </button>
      <p className="hidden text-sm font-medium print:block">{summary}</p>
      <div id={contentId} hidden={!open} data-print-expand className="pl-5 print:pl-0">
        {children}
      </div>
    </div>
  );
}

/**
 * A list showing the first `limit` items, then "Show all N". Items beyond the
 * limit are rendered hidden (printed in full). After "Show all", focus moves
 * to the first newly shown item.
 */
export function PreviewList({ limit, label, showAllLabel, className, children }: {
  limit: number;
  /** The list's accessible name. */
  label: string;
  /** e.g. (n) => `Show all ${n} notes` */
  showAllLabel: (total: number) => string;
  className?: string;
  children: ReactNode;
}) {
  const items = Children.toArray(children);
  const [showAll, setShowAll] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const focusFirstNew = useRef(false);
  useEffect(() => {
    if (!showAll || !focusFirstNew.current) return;
    focusFirstNew.current = false;
    const item = listRef.current?.children.item(limit) as HTMLElement | null;
    item?.focus();
  }, [showAll, limit]);
  const hiddenCount = showAll ? 0 : Math.max(0, items.length - limit);
  return (
    <>
      <ul ref={listRef} aria-label={label} className={cn("grid gap-3", className)}>
        {items.map((item, i) => {
          const beyond = i >= limit;
          return (
            <li
              key={i}
              hidden={beyond && !showAll}
              data-print-expand={beyond || undefined}
              tabIndex={beyond ? -1 : undefined}
              className="outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
            >
              {item}
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="justify-self-start print:hidden"
          onClick={() => {
            focusFirstNew.current = true;
            setShowAll(true);
          }}
        >
          {showAllLabel(items.length)}
        </Button>
      )}
    </>
  );
}

/**
 * Long text shortened on screen with "Show full description"; the full text
 * is always in the document (screen readers read it; print shows it).
 */
export function ClampedText({ text, what = "description" }: { text: string; what?: string }) {
  const long = text.length > 240 || text.split(/\r?\n/).length > 3;
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="grid gap-0.5">
      <p id={id} className={cn("whitespace-pre-line text-sm", long && !expanded && "line-clamp-3 print:line-clamp-none")}>
        {text}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((e) => !e)}
          className="justify-self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline print:hidden"
        >
          {expanded ? `Show less` : `Show full ${what}`}
        </button>
      )}
    </div>
  );
}
