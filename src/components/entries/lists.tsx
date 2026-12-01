"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Lightbulb, Link2, ListFilter, Rows3, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { pushSearchParams } from "@/components/workspace/url-params";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { CONTACT_STATUSES, type ContactStatus } from "@/lib/db/constants";
import type { CompanyRow, PersonRow } from "@/lib/db/database.types";
import {
  GROUP_BY_STATUS, GROUP_PARAM, STATUS_PARAM, groupByStatus, isGroupedByStatus, parseStatusFilter, type StatusFilter,
} from "@/lib/people/status-view";
import { buildTaskTree, parentIds, visibleRows } from "@/lib/tasks/tree";
import { cn } from "@/lib/utils";
import { EmptyList, EntrySection, type ListProps } from "./entry-section";
import { INTEREST_LABEL, STATUS_LABEL } from "./overviews";

function useConnectionCounts(): Map<string, number> {
  const { data } = useWorkspace();
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of data.relationships) {
      counts.set(r.source_id, (counts.get(r.source_id) ?? 0) + 1);
      counts.set(r.target_id, (counts.get(r.target_id) ?? 0) + 1);
    }
    return counts;
  }, [data.relationships]);
}

function useTagNames(): Map<string, string[]> {
  const { data, tagsById } = useWorkspace();
  return useMemo(() => {
    const names = new Map<string, string[]>();
    for (const et of data.entityTags) {
      const tag = tagsById.get(et.tag_id);
      if (!tag) continue;
      names.set(et.entity_id, [...(names.get(et.entity_id) ?? []), tag.name]);
    }
    return names;
  }, [data.entityTags, tagsById]);
}

const rowClass = (active: boolean) =>
  cn("flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-muted/60", active && "bg-muted");

function ConnectionCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={`${count} connection(s)`}>
      <Link2 className="size-3" aria-hidden /> {count}
    </span>
  );
}

// --- Tasks -------------------------------------------------------------------

export function TasksSection() {
  const { data } = useWorkspace();
  const [expanded, setExpanded] = useState<Set<string>>(() => parentIds(data.tasks));
  const allParents = useMemo(() => parentIds(data.tasks), [data.tasks]);

  return (
    <EntrySection
      kind="task"
      searchPlaceholder="Search tasks…"
      toolbar={
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set(allParents))}>Expand all</Button>
          <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set())}>Collapse all</Button>
        </div>
      }
      renderList={(props) => <TaskTreeList {...props} expanded={expanded} setExpanded={setExpanded} />}
    />
  );
}

function TaskTreeList({
  query, selectedId, onSelect, expanded, setExpanded,
}: ListProps & { expanded: Set<string>; setExpanded: (fn: (prev: Set<string>) => Set<string>) => void }) {
  const { data } = useWorkspace();
  const counts = useConnectionCounts();
  const forest = useMemo(() => buildTaskTree(data.tasks), [data.tasks]);
  const rows = visibleRows(forest, expanded, query);

  // Reveal the selected task by expanding its ancestors.
  useEffect(() => {
    if (!selectedId) return;
    const byId = new Map(data.tasks.map((t) => [t.id, t]));
    const ancestors: string[] = [];
    let parent = byId.get(selectedId)?.parent_id ?? null;
    while (parent && !ancestors.includes(parent)) {
      ancestors.push(parent);
      parent = byId.get(parent)?.parent_id ?? null;
    }
    if (ancestors.some((id) => !expanded.has(id))) {
      setExpanded((prev) => new Set([...prev, ...ancestors]));
    }
  }, [selectedId, data.tasks, expanded, setExpanded]);

  if (data.tasks.length === 0) return <EmptyList>No tasks yet. Create your first capability.</EmptyList>;
  if (rows.length === 0) return <EmptyList>No task matches “{query}”.</EmptyList>;

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <ul role="tree" aria-label="Tasks">
      {rows.map(({ node, isMatch }) => {
        const hasChildren = node.children.length > 0;
        const isOpen = query ? true : expanded.has(node.task.id);
        return (
          <li
            key={node.task.id}
            role="treeitem"
            aria-level={node.depth + 1}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-selected={selectedId === node.task.id}
            className={cn("flex items-center", selectedId === node.task.id && "bg-muted")}
            style={{ paddingLeft: `${node.depth * 1.25}rem` }}
          >
            {hasChildren && !query ? (
              <button
                type="button"
                onClick={() => toggle(node.task.id)}
                className="ml-2 rounded p-1 hover:bg-muted"
                aria-label={`${isOpen ? "Collapse" : "Expand"} ${node.task.name}`}
              >
                {isOpen ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
              </button>
            ) : (
              <span className="ml-2 w-6" aria-hidden />
            )}
            <button type="button" onClick={() => onSelect(node.task.id)} className={cn(rowClass(false), "pl-1", query && !isMatch && "text-muted-foreground")}>
              <span className="truncate">{node.task.name}</span>
              {hasChildren && (
                <Badge variant="outline" className="shrink-0 font-normal" title={`${node.children.length} subtask(s)`}>
                  {node.children.length}
                </Badge>
              )}
              <ConnectionCount count={counts.get(node.task.id) ?? 0} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// --- Companies ---------------------------------------------------------------

const matches = (query: string, values: (string | null | undefined)[]) => {
  const q = query.trim().toLocaleLowerCase();
  return !q || values.some((v) => v?.toLocaleLowerCase().includes(q));
};

export function CompaniesSection() {
  return (
    <EntrySection
      kind="company"
      searchPlaceholder="Search name, industry, location, tag…"
      renderList={(props) => <CompanyList {...props} />}
    />
  );
}

function CompanyList({ query, selectedId, onSelect }: ListProps) {
  const { data } = useWorkspace();
  const counts = useConnectionCounts();
  const tags = useTagNames();
  const rows = [...data.companies]
    .filter((c) => matches(query, [c.name, c.industry, c.location, ...(tags.get(c.id) ?? [])]))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (data.companies.length === 0) return <EmptyList>No companies yet.</EmptyList>;
  if (rows.length === 0) return <EmptyList>No company matches “{query}”.</EmptyList>;
  return (
    <ul aria-label="Companies" className="divide-y">
      {rows.map((c: CompanyRow) => (
        <li key={c.id}>
          <button type="button" onClick={() => onSelect(c.id)} className={rowClass(selectedId === c.id)} aria-current={selectedId === c.id || undefined}>
            <div className="min-w-0">
              <div className="truncate font-medium">{c.name}</div>
              <div className="truncate text-xs text-muted-foreground">
                {[c.industry, c.location].filter(Boolean).join(" · ")}
                {(tags.get(c.id) ?? []).map((t) => <span key={t} className="ml-1.5 rounded bg-muted px-1">{t}</span>)}
              </div>
            </div>
            {c.interest_level && <Badge variant="secondary" className="ml-auto shrink-0">{INTEREST_LABEL[c.interest_level]}</Badge>}
            <ConnectionCount count={counts.get(c.id) ?? 0} />
          </button>
        </li>
      ))}
    </ul>
  );
}

// --- People ------------------------------------------------------------------

/**
 * People, optionally filtered by contact status (`?status=met`) and grouped
 * by status (`?group=status`). Both live in the URL, so links (e.g. from the
 * dashboard), reloads and Back keep them, and selecting a person keeps them.
 */
export function PeopleSection() {
  const params = useSearchParams();
  const filter = parseStatusFilter(params.get(STATUS_PARAM));
  const grouped = isGroupedByStatus(params.get(GROUP_PARAM));
  return (
    <EntrySection
      kind="person"
      searchPlaceholder="Search name, job title, tag…"
      toolbar={<PeopleViewControls status={filter.status} grouped={grouped} />}
      renderList={(props) => <PeopleList {...props} filter={filter} grouped={grouped} />}
    />
  );
}

const ALL_STATUSES = "all";

function PeopleViewControls({ status, grouped }: { status: ContactStatus | null; grouped: boolean }) {
  return (
    <>
      <Select
        value={status ?? ALL_STATUSES}
        onValueChange={(v) => pushSearchParams({ [STATUS_PARAM]: v === ALL_STATUSES ? null : v })}
      >
        <SelectTrigger size="sm" aria-label="Filter by contact status" className="min-w-32">
          <ListFilter className="size-4 text-muted-foreground" aria-hidden />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_STATUSES}>All statuses</SelectItem>
          {CONTACT_STATUSES.map((s) => (
            <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        size="sm"
        variant={grouped ? "secondary" : "outline"}
        aria-pressed={grouped}
        onClick={() => pushSearchParams({ [GROUP_PARAM]: grouped ? null : GROUP_BY_STATUS })}
      >
        <Rows3 className="size-4" aria-hidden /> Group by status
      </Button>
    </>
  );
}

function PeopleList({
  query, selectedId, onSelect, filter, grouped,
}: ListProps & { filter: StatusFilter; grouped: boolean }) {
  const { data } = useWorkspace();
  const counts = useConnectionCounts();
  const tags = useTagNames();
  const rows = [...data.people]
    .filter((p) => filter.status === null || p.contact_status === filter.status)
    .filter((p) => matches(query, [p.name, p.job_title, STATUS_LABEL[p.contact_status], ...(tags.get(p.id) ?? [])]))
    .sort((a, b) => a.name.localeCompare(b.name));

  const clearFilter = () => pushSearchParams({ [STATUS_PARAM]: null });
  const notice = filter.invalid !== null && (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 text-sm">
      <span>Unknown status “{filter.invalid}” in the address — showing all people.</span>
      <Button type="button" size="sm" variant="ghost" onClick={clearFilter}>Remove from address</Button>
    </div>
  );

  if (data.people.length === 0) return <EmptyList>No people yet.</EmptyList>;
  if (rows.length === 0) {
    const label = filter.status && STATUS_LABEL[filter.status];
    return (
      <>
        {notice}
        <EmptyList>
          {label && query.trim() ? `No person with status ${label} matches “${query}”.`
            : label ? `No people with status ${label}.`
            : `No person matches “${query}”.`}
        </EmptyList>
        {label && (
          <div className="flex justify-center">
            <Button type="button" size="sm" variant="outline" onClick={clearFilter}>Show all statuses</Button>
          </div>
        )}
      </>
    );
  }

  const item = (p: PersonRow) => (
    <PersonListItem key={p.id} person={p} tags={tags.get(p.id) ?? []} connections={counts.get(p.id) ?? 0}
      active={selectedId === p.id} onSelect={onSelect} />
  );
  return (
    <>
      {notice}
      {grouped ? (
        groupByStatus(rows).map(({ status, rows: members }) => {
          const headingId = `people-group-${status}`;
          return (
            <section key={status} aria-labelledby={headingId}>
              <h2 id={headingId} className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-4 py-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {STATUS_LABEL[status]}{" "}
                <span className="font-normal tabular-nums">{members.length}</span>
                <span className="sr-only">{members.length === 1 ? " person" : " people"}</span>
              </h2>
              <ul aria-label={`${STATUS_LABEL[status]} people`} className="divide-y border-b">{members.map(item)}</ul>
            </section>
          );
        })
      ) : (
        <ul aria-label="People" className="divide-y">{rows.map(item)}</ul>
      )}
    </>
  );
}

function PersonListItem({
  person: p, tags, connections, active, onSelect,
}: { person: PersonRow; tags: string[]; connections: number; active: boolean; onSelect: (id: string) => void }) {
  return (
    <li>
      <button type="button" onClick={() => onSelect(p.id)} className={rowClass(active)} aria-current={active || undefined}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 truncate font-medium">
            {p.name}
            {p.is_networking_contact && <Users className="size-3.5 text-muted-foreground" aria-label="Networking contact" />}
            {p.is_career_inspiration && <Lightbulb className="size-3.5 text-muted-foreground" aria-label="Career inspiration" />}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {p.job_title}
            {tags.map((t) => <span key={t} className="ml-1.5 rounded bg-muted px-1">{t}</span>)}
          </div>
        </div>
        <Badge variant="outline" className="ml-auto shrink-0 font-normal">{STATUS_LABEL[p.contact_status]}</Badge>
        <ConnectionCount count={connections} />
      </button>
    </li>
  );
}
