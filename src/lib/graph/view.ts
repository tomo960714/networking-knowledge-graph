/**
 * Turns the complete graph plus view options into what is displayed.
 * Pure and deterministic; positions are handled separately (layout.ts).
 *
 * Order:
 * 1. Focused Network: distance from the focused entry, measured on the
 *    complete graph (relationships + parent–subtask links), before filters
 *    and collapsing. Display filters never change distances.
 * 2. Filters (strict: matches only; contextual: matches + directly linked).
 * 3. Collapsed tasks hide their descendants (counts shown on the parent).
 * 4. Relationships between the same pair are grouped into one edge.
 *
 * No edge is ever invented: every displayed edge is a real relationship or a
 * real parent–subtask link between two displayed entries.
 */

import type { RelationshipRow } from "@/lib/db/database.types";
import {
  entryMatches, hasEntryFilters, hasRelationshipFilters, relationshipMatches, type GraphFilters,
} from "./filters";
import { ancestorsOf, descendantsOf, pairKey, type Graph, type GraphEntry } from "./model";

export const FOCUS_DEPTHS = [1, 2, 3] as const;
export type FocusDepth = (typeof FOCUS_DEPTHS)[number];

export type ViewOptions = {
  mode: "full" | "focused";
  focusId: string | null;
  depth: FocusDepth;
  filters: GraphFilters;
  collapsed: ReadonlySet<string>;
};

export type CollapseInfo = {
  collapsed: boolean;
  /** Descendants hidden while collapsed (from the underlying data). */
  hiddenSubtasks: number;
  /** Relationships of hidden descendants (from the underlying data). */
  hiddenConnections: number;
};

export type VisibleNode = {
  id: string;
  entry: GraphEntry;
  /** "context": shown only because it is linked to a match, or it is the focus. */
  role: "match" | "context";
  isFocus: boolean;
  /** Distance from the focused entry (Focused Network only). */
  distance: number | null;
  /** Present for tasks that have subtasks. */
  collapse: CollapseInfo | null;
};

export type RelationshipEdge = {
  kind: "relationships";
  /** pairKey of the two entries. */
  id: string;
  /** Endpoints in pairKey order (a < b). */
  a: string;
  b: string;
  /** Every displayed relationship between a and b (oldest first). */
  relationships: RelationshipRow[];
};

export type HierarchyEdge = { kind: "hierarchy"; id: string; parentId: string; childId: string };

export type VisibleEdge = RelationshipEdge | HierarchyEdge;

export type HiddenReason = "focus" | "filter" | "collapsed";

export type GraphView = {
  nodes: VisibleNode[];
  edges: VisibleEdge[];
  /** Why each non-displayed entry is hidden (used by search). */
  hidden: ReadonlyMap<string, HiddenReason>;
};

/** Breadth-first distances on the complete graph, up to `depth` steps. */
export function focusDistances(graph: Graph, focusId: string, depth: number): Map<string, number> {
  const distances = new Map<string, number>();
  if (!graph.entries.has(focusId)) return distances;
  distances.set(focusId, 0);
  let frontier = [focusId];
  for (let step = 1; step <= depth && frontier.length > 0; step++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbour of graph.adjacency.get(id) ?? []) {
        if (distances.has(neighbour)) continue;
        distances.set(neighbour, step);
        next.push(neighbour);
      }
    }
    frontier = next;
  }
  return distances;
}

export function computeView(graph: Graph, options: ViewOptions): GraphView {
  const { filters } = options;
  const focusId = options.mode === "focused" && options.focusId && graph.entries.has(options.focusId)
    ? options.focusId
    : null;

  // 1. Candidates (Focused Network: within depth on the complete graph).
  let distances: Map<string, number> | null = null;
  let candidates: Set<string>;
  if (options.mode === "focused") {
    distances = focusId ? focusDistances(graph, focusId, options.depth) : new Map();
    candidates = new Set(distances.keys());
  } else {
    candidates = new Set(graph.entries.keys());
  }

  // 2. Filters.
  const entryFiltering = hasEntryFilters(filters);
  const relationshipOk = (r: RelationshipRow) => relationshipMatches(r, filters);
  const matches = new Set<string>();
  for (const id of candidates) {
    if (!entryFiltering || entryMatches(graph.entries.get(id)!, filters)) matches.add(id);
  }
  const shown = new Set(matches);
  if (entryFiltering && filters.mode === "contextual") {
    for (const r of graph.relationships) {
      if (!relationshipOk(r)) continue;
      if (matches.has(r.source_id) && candidates.has(r.target_id)) shown.add(r.target_id);
      if (matches.has(r.target_id) && candidates.has(r.source_id)) shown.add(r.source_id);
    }
    for (const id of matches) {
      const entry = graph.entries.get(id)!;
      if (entry.parentId && candidates.has(entry.parentId)) shown.add(entry.parentId);
      for (const child of graph.children.get(id) ?? []) if (candidates.has(child)) shown.add(child);
    }
  }
  if (focusId) shown.add(focusId);

  // 3. Collapsing (never hides the focused entry: its ancestors stay open).
  const keepOpen = new Set(focusId ? ancestorsOf(graph, focusId) : []);
  const hiddenByCollapse = new Set<string>();
  const collapseInfo = new Map<string, CollapseInfo>();
  for (const [taskId, kids] of graph.children) {
    if (kids.length === 0) continue;
    const collapsed = options.collapsed.has(taskId) && !keepOpen.has(taskId);
    const descendants = collapsed ? descendantsOf(graph, taskId) : [];
    const set = new Set(descendants);
    for (const id of descendants) hiddenByCollapse.add(id);
    collapseInfo.set(taskId, {
      collapsed,
      hiddenSubtasks: descendants.length,
      hiddenConnections: collapsed
        ? graph.relationships.filter((r) => set.has(r.source_id) || set.has(r.target_id)).length
        : 0,
    });
  }

  const hidden = new Map<string, HiddenReason>();
  for (const id of graph.entries.keys()) {
    if (!candidates.has(id)) hidden.set(id, "focus");
    else if (!shown.has(id)) hidden.set(id, "filter");
    else if (hiddenByCollapse.has(id)) hidden.set(id, "collapsed");
  }
  const visible = (id: string) => !hidden.has(id);

  const nodes: VisibleNode[] = [];
  for (const entry of graph.entries.values()) {
    if (!visible(entry.id)) continue;
    nodes.push({
      id: entry.id,
      entry,
      role: matches.has(entry.id) ? "match" : "context",
      isFocus: entry.id === focusId,
      distance: distances?.get(entry.id) ?? null,
      collapse: collapseInfo.get(entry.id) ?? null,
    });
  }

  // 4. Edges between displayed entries. With contextual entry filters, only
  // links that touch a match are drawn (context entries are not linked to
  // each other, which would suggest they matched).
  const touchesMatch = (a: string, b: string) =>
    !(entryFiltering && filters.mode === "contextual") || matches.has(a) || matches.has(b);

  const groups = new Map<string, RelationshipEdge>();
  for (const r of graph.relationships) {
    if (!visible(r.source_id) || !visible(r.target_id) || !touchesMatch(r.source_id, r.target_id)) continue;
    if (hasRelationshipFilters(filters) && !relationshipOk(r)) continue;
    const key = pairKey(r.source_id, r.target_id);
    let group = groups.get(key);
    if (!group) {
      const [a, b] = r.source_id < r.target_id ? [r.source_id, r.target_id] : [r.target_id, r.source_id];
      group = { kind: "relationships", id: key, a, b, relationships: [] };
      groups.set(key, group);
    }
    group.relationships.push(r);
  }
  for (const group of groups.values()) {
    group.relationships.sort((x, y) => (x.created_at < y.created_at ? -1 : x.created_at > y.created_at ? 1 : x.id < y.id ? -1 : 1));
  }

  const edges: VisibleEdge[] = [];
  for (const entry of graph.entries.values()) {
    if (entry.parentId && visible(entry.id) && visible(entry.parentId) && touchesMatch(entry.parentId, entry.id)) {
      edges.push({ kind: "hierarchy", id: `sub:${entry.id}`, parentId: entry.parentId, childId: entry.id });
    }
  }
  edges.push(...groups.values());

  return { nodes, edges, hidden };
}
