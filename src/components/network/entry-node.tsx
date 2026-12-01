"use client";

import { createContext, memo, useContext } from "react";
import { Handle, Position, useConnection, type Node, type NodeProps } from "@xyflow/react";
import { ChevronDown, ChevronRight, Crosshair } from "lucide-react";
import { KIND_ICON } from "@/components/connections/entry-picker";
import type { EntityKind } from "@/lib/db/constants";
import { NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/layout";
import type { VisibleNode } from "@/lib/graph/view";
import { KIND_LABEL } from "@/lib/workspace/types";
import { cn } from "@/lib/utils";
import { collapseBadgeText } from "./flow-elements";

export type EntryNodeData = {
  node: VisibleNode;
  /** Matches the search query. */
  highlighted: boolean;
  /** A search is active and this entry does not match. */
  dimmed: boolean;
  /** Selected in the details panel. */
  active: boolean;
};
export type EntryFlowNode = Node<EntryNodeData, "entry">;

/** Callbacks the node and edge components need (avoids putting functions in node data). */
export type GraphActions = {
  toggleCollapse: (taskId: string) => void;
  selectEdge: (edgeId: string) => void;
};
export const GraphActionsContext = createContext<GraphActions>({ toggleCollapse: () => {}, selectEdge: () => {} });

/** Colour, icon and shape per kind (shape keeps kinds distinguishable without colour). */
export const KIND_STYLE: Record<EntityKind, { box: string; icon: string; swatch: string }> = {
  task: {
    box: "rounded-md border-amber-500 bg-amber-50 dark:bg-amber-950",
    icon: "text-amber-600 dark:text-amber-400",
    swatch: "rounded-sm border-amber-500 bg-amber-100",
  },
  company: {
    box: "rounded-none border-sky-600 bg-sky-50 dark:bg-sky-950",
    icon: "text-sky-700 dark:text-sky-400",
    swatch: "rounded-none border-sky-600 bg-sky-100",
  },
  person: {
    box: "rounded-full border-emerald-600 bg-emerald-50 dark:bg-emerald-950",
    icon: "text-emerald-700 dark:text-emerald-400",
    swatch: "rounded-full border-emerald-600 bg-emerald-100",
  },
};

// The whole node becomes a drop target while a connection is being dragged.
const TARGET_ACTIVE = {
  position: "absolute", inset: 0, width: "100%", height: "100%", transform: "none",
  borderRadius: 0, border: 0, opacity: 0, top: 0, left: 0,
} as const;
const TARGET_IDLE = {
  width: 1, height: 1, minWidth: 0, minHeight: 0, border: 0, opacity: 0, pointerEvents: "none", top: "50%", left: "50%",
} as const;

function EntryNodeView({ data }: NodeProps<EntryFlowNode>) {
  const { node, highlighted, dimmed, active } = data;
  const { entry, collapse } = node;
  const actions = useContext(GraphActionsContext);
  const connecting = useConnection((c) => c.inProgress);
  const Icon = KIND_ICON[entry.kind];
  const style = KIND_STYLE[entry.kind];

  return (
    <div
      className={cn(
        "group relative flex items-center gap-2 border-2 px-3 text-left shadow-sm transition-[opacity,box-shadow]",
        style.box,
        node.role === "context" && "border-dashed opacity-70",
        dimmed && "opacity-35",
        node.isFocus && "ring-2 ring-foreground/60 ring-offset-2",
        highlighted && "ring-4 ring-yellow-400",
        active && "shadow-lg outline-2 outline-offset-2 outline-primary",
      )}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      title={`${KIND_LABEL[entry.kind].one}: ${entry.name}`}
    >
      <Handle type="target" position={Position.Left} isConnectableStart={false} style={connecting ? TARGET_ACTIVE : TARGET_IDLE} />
      {node.isFocus ? (
        <Crosshair className={cn("size-4 shrink-0", style.icon)} aria-label="Focused entry" />
      ) : (
        <Icon className={cn("size-4 shrink-0", style.icon)} aria-hidden />
      )}
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-sm font-medium">{entry.name}</p>
        {entry.subtitle && <p className="truncate text-xs text-muted-foreground">{entry.subtitle}</p>}
      </div>
      {collapse && (
        <button
          type="button"
          className="nodrag nopan -mr-1 rounded p-0.5 hover:bg-black/10"
          aria-label={collapse.collapsed ? `Expand ${entry.name}` : `Collapse ${entry.name}`}
          aria-expanded={!collapse.collapsed}
          onClick={(e) => {
            e.stopPropagation();
            actions.toggleCollapse(entry.id);
          }}
        >
          {collapse.collapsed ? <ChevronRight className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
        </button>
      )}
      {collapse?.collapsed && (
        <span className="absolute top-full left-1/2 mt-1 -translate-x-1/2 rounded-full border bg-background px-2 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground shadow-sm">
          {collapseBadgeText(collapse)}
        </span>
      )}
      {/* Small and hidden until the node is hovered, selected or focused (always
          faintly visible on touch screens); the grab area is larger than the dot. */}
      <Handle
        type="source"
        position={Position.Right}
        // Pointer-only affordance (a plain div): a tooltip, no aria-label (prohibited on a role-less
        // div). Keyboard and screen-reader users connect via "Add connection" in the details panel.
        title="Drag to connect"
        className={cn(
          "size-2! min-h-0! min-w-0! border! border-background! bg-muted-foreground! opacity-0 transition-[opacity,width,height]",
          "after:absolute after:-inset-2 after:rounded-full after:content-['']",
          "group-hover:opacity-100 hover:size-3! hover:bg-primary!",
          "[.react-flow__node.selected_&]:opacity-100 [.react-flow__node:focus-visible_&]:opacity-100",
          "[@media(hover:none)]:opacity-60",
          connecting && "opacity-0!",
        )}
      />
    </div>
  );
}

export const EntryNode = memo(EntryNodeView);
