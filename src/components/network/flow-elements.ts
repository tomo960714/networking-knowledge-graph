/**
 * Converts the computed graph view into React Flow nodes and edges.
 * Pure: visual state only; no business data is changed.
 */

import { MarkerType } from "@xyflow/react";
import type { RelationshipTypeRow } from "@/lib/db/database.types";
import { NODE_HEIGHT, NODE_WIDTH, type Point } from "@/lib/graph/layout";
import {
  COMPACT_LABEL_MAX_WIDTH, LABEL_HEIGHT, labelWidth, routeEdges, type Box, type RouteRequest,
} from "@/lib/graph/routing";
import type { CollapseInfo, GraphView } from "@/lib/graph/view";
import { describeRelationship } from "@/lib/relationships/describe";
import type { EntryFlowNode } from "./entry-node";
import type { HierarchyFlowEdge, RelationshipFlowEdge } from "./relationship-edge";

export type FlowEdge = RelationshipFlowEdge | HierarchyFlowEdge;

export function toFlowNodes(
  view: GraphView,
  positionOf: (id: string) => Point,
  options: { selectedId: string | null; searchMatches: ReadonlySet<string> | null },
): EntryFlowNode[] {
  return view.nodes.map((node) => ({
    id: node.id,
    type: "entry",
    position: positionOf(node.id),
    data: {
      node,
      highlighted: options.searchMatches?.has(node.id) ?? false,
      dimmed: options.searchMatches !== null && !options.searchMatches.has(node.id),
      active: node.id === options.selectedId,
    },
  }));
}

/** Text of the badge under a collapsed task (also used to keep labels off it). */
export function collapseBadgeText(c: CollapseInfo): string {
  return `${c.hiddenSubtasks} hidden subtask${c.hiddenSubtasks === 1 ? "" : "s"} · ${c.hiddenConnections} hidden connection${c.hiddenConnections === 1 ? "" : "s"}`;
}

/** Text of a group label, full and compact. */
export const groupLabel = (count: number) => `${count} relationships`;
export const compactGroupLabel = (count: number) => `×${count}`;

/**
 * React Flow edges with their routes (curves and label spots) computed from
 * the current node positions, including positions while dragging.
 */
export function toFlowEdges(
  view: GraphView,
  typesById: ReadonlyMap<string, RelationshipTypeRow>,
  selectedEdgeId: string | null,
  positionOf: (id: string) => Point,
): FlowEdge[] {
  const boxes = new Map<string, Box>();
  const obstacles: Box[] = [];
  for (const node of view.nodes) {
    const p = positionOf(node.id);
    boxes.set(node.id, { x: p.x, y: p.y, width: NODE_WIDTH, height: NODE_HEIGHT });
    if (node.collapse?.collapsed) {
      const width = labelWidth(collapseBadgeText(node.collapse), 400);
      obstacles.push({ x: p.x + NODE_WIDTH / 2 - width / 2, y: p.y + NODE_HEIGHT + 2, width, height: LABEL_HEIGHT + 2 });
    }
  }

  const requests: RouteRequest[] = [];
  const prepared = view.edges.map((edge) => {
    if (edge.kind === "hierarchy") {
      const base = { id: edge.id, source: edge.parentId, target: edge.childId };
      requests.push({ ...base, label: null });
      return { edge, ...base, text: null };
    }
    const [single] = edge.relationships;
    const grouped = edge.relationships.length > 1;
    // A single relationship keeps its real direction; a group shows no
    // aggregate direction or confidence (see the relationship panel).
    const base = { id: edge.id, source: grouped ? edge.a : single.source_id, target: grouped ? edge.b : single.target_id };
    const text = grouped ? groupLabel(edge.relationships.length) : describeRelationship(single, single.source_id, typesById).label;
    const compact = grouped ? compactGroupLabel(edge.relationships.length) : text;
    requests.push({
      ...base,
      label: { width: labelWidth(text), height: LABEL_HEIGHT },
      compactLabel: { width: labelWidth(compact, COMPACT_LABEL_MAX_WIDTH), height: LABEL_HEIGHT },
    });
    return { edge, ...base, text };
  });
  const routes = routeEdges(requests, boxes, obstacles);

  return prepared.map(({ edge, id, source, target, text }): FlowEdge => {
    const route = routes.get(id) ?? null;
    if (edge.kind === "hierarchy") {
      return { id, type: "hierarchy", source, target, selectable: false, focusable: false, data: { route } };
    }
    const [single] = edge.relationships;
    const grouped = edge.relationships.length > 1;
    const active = id === selectedEdgeId;
    return {
      id,
      type: "relationship",
      source,
      target,
      selected: active,
      markerEnd: !grouped && single.is_directed
        ? { type: MarkerType.ArrowClosed, width: 18, height: 18, color: active ? "var(--primary)" : "var(--muted-foreground)" }
        : undefined,
      data: {
        count: edge.relationships.length,
        label: grouped ? null : text,
        confidence: grouped ? null : single.confidence,
        active,
        route,
      },
    };
  });
}
