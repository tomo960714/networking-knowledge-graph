"use client";

import { memo, useContext } from "react";
import { BaseEdge, EdgeLabelRenderer, type Edge, type EdgeProps } from "@xyflow/react";
import type { ConfidenceLevel } from "@/lib/db/constants";
import { COMPACT_LABEL_MAX_WIDTH, LABEL_HEIGHT, LABEL_MAX_WIDTH, type Route } from "@/lib/graph/routing";
import { cn } from "@/lib/utils";
import { GraphActionsContext } from "./entry-node";
import { compactGroupLabel, groupLabel } from "./flow-elements";

export type RelationshipEdgeData = {
  /** Number of relationships drawn by this edge (grouped when > 1). */
  count: number;
  /** Single relationship only: its label and confidence. Groups show neither. */
  label: string | null;
  confidence: ConfidenceLevel | null;
  active: boolean;
  /** Curve and label spot, computed for the whole graph (see lib/graph/routing). */
  route: Route | null;
};
export type RelationshipFlowEdge = Edge<RelationshipEdgeData, "relationship">;
export type HierarchyFlowEdge = Edge<{ route: Route | null }, "hierarchy">;

/** Line style per confidence (single relationships only). */
const CONFIDENCE_STROKE: Record<ConfidenceLevel, { width: number; dash?: string }> = {
  hypothesis: { width: 1.5, dash: "2 5" },
  indicated: { width: 1.75 },
  confirmed: { width: 3 },
};

function RelationshipEdgeView({ id, markerEnd, data }: EdgeProps<RelationshipFlowEdge>) {
  const actions = useContext(GraphActionsContext);
  if (!data?.route) return null;
  const { path, label: spot } = data.route;
  const grouped = data.count > 1;
  const stroke = data.confidence && !grouped ? CONFIDENCE_STROKE[data.confidence] : { width: 2.5 };
  const full = grouped ? groupLabel(data.count) : data.label;
  const shown = grouped && spot?.compact ? compactGroupLabel(data.count) : full;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={grouped ? undefined : markerEnd}
        interactionWidth={18}
        style={{
          stroke: data.active ? "var(--primary)" : grouped ? "var(--foreground)" : "var(--muted-foreground)",
          strokeOpacity: grouped && !data.active ? 0.55 : 1,
          strokeWidth: data.active ? stroke.width + 1 : stroke.width,
          strokeDasharray: stroke.dash,
        }}
      />
      {spot && !spot.hidden && full && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className={cn(
              "nodrag nopan pointer-events-auto absolute truncate rounded-full border bg-background px-2 text-[11px] leading-5 shadow-sm hover:bg-muted",
              data.active && "border-primary text-primary",
              grouped && "font-medium",
            )}
            style={{
              maxWidth: spot.compact ? COMPACT_LABEL_MAX_WIDTH : LABEL_MAX_WIDTH,
              height: LABEL_HEIGHT,
              transform: `translate(-50%, -50%) translate(${spot.x}px, ${spot.y}px)`,
            }}
            title={spot.compact ? full : undefined}
            onClick={(e) => {
              e.stopPropagation();
              actions.selectEdge(id);
            }}
            aria-label={grouped ? `${data.count} relationships – show all` : `Relationship: ${data.label}`}
          >
            {shown}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

function HierarchyEdgeView({ id, data }: EdgeProps<HierarchyFlowEdge>) {
  if (!data?.route) return null;
  return (
    <BaseEdge
      id={id}
      path={data.route.path}
      interactionWidth={0}
      style={{ stroke: "#f59e0b", strokeWidth: 1.25, strokeOpacity: 0.8 }}
    />
  );
}

export const RelationshipEdge = memo(RelationshipEdgeView);
export const HierarchyEdge = memo(HierarchyEdgeView);
