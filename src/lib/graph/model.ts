/**
 * The complete underlying graph, built from business data only.
 * Nothing here knows about visibility, filters or positions.
 *
 * Links between entries are relationships plus parent–subtask links
 * (a hierarchy link counts as one step for Focused Network distance).
 */

import type { ContactStatus, EntityKind, InterestLevel } from "@/lib/db/constants";
import type { RelationshipRow } from "@/lib/db/database.types";
import type { WorkspaceData } from "@/lib/workspace/types";

export type GraphEntry = {
  id: string;
  kind: EntityKind;
  name: string;
  /** Job title (people) or industry (companies). */
  subtitle: string | null;
  /** Tasks only; null when top level or when the parent is missing. */
  parentId: string | null;
  tagIds: readonly string[];
  interest: InterestLevel | null;
  contactStatus: ContactStatus | null;
  isCareerInspiration: boolean;
  isNetworkingContact: boolean;
  createdAt: string;
};

export type Graph = {
  /** Every entry, in a stable order (created_at, then id). */
  entries: ReadonlyMap<string, GraphEntry>;
  /** Relationships whose two endpoints both exist. */
  relationships: readonly RelationshipRow[];
  /** Direct subtasks per task. */
  children: ReadonlyMap<string, readonly string[]>;
  /** Neighbours over relationships and parent–subtask links (undirected). */
  adjacency: ReadonlyMap<string, ReadonlySet<string>>;
};

export type GraphSource = Pick<WorkspaceData, "tasks" | "companies" | "people" | "relationships" | "entityTags">;

const stableOrder = (a: GraphEntry, b: GraphEntry) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function buildGraph(source: GraphSource): Graph {
  const tags = new Map<string, string[]>();
  for (const link of source.entityTags) {
    const list = tags.get(link.entity_id) ?? [];
    list.push(link.tag_id);
    tags.set(link.entity_id, list);
  }
  const base = { tagIds: [], interest: null, contactStatus: null, isCareerInspiration: false, isNetworkingContact: false };
  const list: GraphEntry[] = [
    ...source.tasks.map((t): GraphEntry => ({
      ...base, id: t.id, kind: "task", name: t.name, subtitle: null, parentId: t.parent_id, createdAt: t.created_at,
    })),
    ...source.companies.map((c): GraphEntry => ({
      ...base, id: c.id, kind: "company", name: c.name, subtitle: c.industry, parentId: null,
      tagIds: tags.get(c.id) ?? [], interest: c.interest_level, createdAt: c.created_at,
    })),
    ...source.people.map((p): GraphEntry => ({
      ...base, id: p.id, kind: "person", name: p.name, subtitle: p.job_title, parentId: null,
      tagIds: tags.get(p.id) ?? [], contactStatus: p.contact_status,
      isCareerInspiration: p.is_career_inspiration, isNetworkingContact: p.is_networking_contact,
      createdAt: p.created_at,
    })),
  ].sort(stableOrder);

  const entries = new Map(list.map((e) => [e.id, e]));
  for (const entry of entries.values()) {
    if (entry.parentId && !entries.has(entry.parentId)) entries.set(entry.id, { ...entry, parentId: null });
  }

  const adjacency = new Map<string, Set<string>>([...entries.keys()].map((id) => [id, new Set<string>()]));
  const link = (a: string, b: string) => {
    adjacency.get(a)?.add(b);
    adjacency.get(b)?.add(a);
  };

  const children = new Map<string, string[]>();
  for (const entry of entries.values()) {
    if (!entry.parentId) continue;
    const siblings = children.get(entry.parentId) ?? [];
    siblings.push(entry.id);
    children.set(entry.parentId, siblings);
    link(entry.parentId, entry.id);
  }

  const relationships = source.relationships.filter((r) => entries.has(r.source_id) && entries.has(r.target_id));
  for (const r of relationships) link(r.source_id, r.target_id);

  return { entries, relationships, children, adjacency };
}

/** All descendants of a task (not including itself). Safe against cycles. */
export function descendantsOf(graph: Graph, id: string): string[] {
  const result: string[] = [];
  const seen = new Set([id]);
  const stack = [...(graph.children.get(id) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    result.push(next);
    stack.push(...(graph.children.get(next) ?? []));
  }
  return result;
}

/** Ancestors of a task, nearest first. Safe against cycles. */
export function ancestorsOf(graph: Graph, id: string): string[] {
  const result: string[] = [];
  const seen = new Set([id]);
  let current = graph.entries.get(id)?.parentId ?? null;
  while (current && !seen.has(current)) {
    seen.add(current);
    result.push(current);
    current = graph.entries.get(current)?.parentId ?? null;
  }
  return result;
}

/** Order-independent key for a pair of entries. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
