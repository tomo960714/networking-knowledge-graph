"use client";

import "@xyflow/react/dist/style.css";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import {
  Background, ConnectionMode, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection, type NodeChange, type OnConnectEnd, type XYPosition,
} from "@xyflow/react";
import { ChevronsDownUp, ChevronsUpDown, Crosshair, Maximize, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { KIND_ICON, EntryPicker } from "@/components/connections/entry-picker";
import { SaveStatus } from "@/components/autosave/save-status";
import { CreateEntryDialog } from "@/components/entries/create-entry-dialog";
import { DetailsPanel } from "@/components/entries/details-panel";
import { useIsDesktop } from "@/components/entries/entry-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EntryNavigationProvider, type EntryNavigation } from "@/components/workspace/entry-navigation";
import { useSelection } from "@/components/workspace/use-selection";
import { rowsOf, useWorkspace } from "@/components/workspace/workspace-provider";
import { ENTITY_KINDS, type EntityKind } from "@/lib/db/constants";
import type { NodePositionRow } from "@/lib/db/database.types";
import { activeFilterCount, NO_FILTERS } from "@/lib/graph/filters";
import { NODE_HEIGHT, NODE_WIDTH, placeNewNodes, type Point } from "@/lib/graph/layout";
import { ancestorsOf, buildGraph, pairKey } from "@/lib/graph/model";
import { searchEntries } from "@/lib/graph/search";
import { computeView, FOCUS_DEPTHS, type HiddenReason } from "@/lib/graph/view";
import { connectableKinds } from "@/lib/relationships/describe";
import { isAllowedPair } from "@/lib/validation/entities";
import { KIND_LABEL } from "@/lib/workspace/types";
import { cn } from "@/lib/utils";
import { ConnectDialog } from "./connect-dialog";
import { EntryNode, GraphActionsContext, type EntryFlowNode, type GraphActions } from "./entry-node";
import { FiltersPopover } from "./filters-popover";
import { toFlowEdges, toFlowNodes, type FlowEdge } from "./flow-elements";
import { RelationshipPanel } from "./relationship-panel";
import { HierarchyEdge, RelationshipEdge } from "./relationship-edge";
import { useGraphPositions } from "./use-graph-positions";
import { useViewState } from "./use-view-state";
import { onRadioGroupKeyDown, radioTabIndex } from "@/components/ui/radio-group-keys";

const NODE_TYPES = { entry: EntryNode };
const EDGE_TYPES = { relationship: RelationshipEdge, hierarchy: HierarchyEdge };
const MINIMAP_COLOR: Record<EntityKind, string> = { task: "#f59e0b", company: "#0284c7", person: "#059669" };
const HIDDEN_LABEL: Record<HiddenReason, string> = {
  focus: "outside focus",
  filter: "hidden by filters",
  collapsed: "in a collapsed task",
};

const noSubscribe = () => () => {};

/** The network page. Renders in the browser only (layout depends on the viewport and local view settings). */
export function NetworkScreen({ positions }: { positions: NodePositionRow[] }) {
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  if (!mounted) return <div className="flex-1" aria-busy="true" />;
  return (
    <ReactFlowProvider>
      <NetworkView positionRows={positions} />
    </ReactFlowProvider>
  );
}

type LocalNodeState = { measured?: { width: number; height: number }; selected?: boolean; dragging?: boolean; dragPosition?: XYPosition };

function NetworkView({ positionRows }: { positionRows: NodePositionRow[] }) {
  const { data, entries, typesById, tagsById } = useWorkspace();
  const [selectedId, select] = useSelection();
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const [view, update] = useViewState();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [connect, setConnect] = useState<{ sourceId: string; targetId: string } | null>(null);
  const [quickCreate, setQuickCreate] = useState<{ fromId: string | null; at: Point } | null>(null);
  const [local, setLocal] = useState<Record<string, LocalNodeState>>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const isDesktop = useIsDesktop();
  const rf = useReactFlow<EntryFlowNode, FlowEdge>();
  const { controller: positionsController, snapshot: positionsSnapshot, positions } = useGraphPositions(positionRows);

  // --- business data → graph → view ------------------------------------------
  const graph = useMemo(() => buildGraph(data), [data]);
  const saved = useMemo(() => {
    const map = new Map<string, Point>();
    for (const [id, p] of Object.entries(positions)) if (graph.entries.has(id)) map.set(id, { x: p.x, y: p.y });
    return map;
  }, [positions, graph]);
  const placed = useMemo(() => placeNewNodes(graph, saved), [graph, saved]);

  // Generated positions are saved once, so every view shows the same layout.
  useEffect(() => {
    for (const [id, p] of placed) {
      const entry = graph.entries.get(id);
      if (entry && positionsController.getValue(id) === undefined) positionsController.set(id, { kind: entry.kind, ...p });
    }
  }, [placed, graph, positionsController]);

  // Unsaved positions of deleted entries are dropped (their rows are gone).
  useEffect(() => {
    const gone = Object.keys(positionsController.getSnapshot().values).filter((id) => !graph.entries.has(id));
    if (gone.length > 0) positionsController.discard(gone);
  }, [graph, positionsController]);

  const focusId = view.focusId && graph.entries.has(view.focusId) ? view.focusId : null;
  const graphView = useMemo(() => computeView(graph, { ...view, focusId }), [graph, view, focusId]);
  const tagNames = useMemo(() => new Map([...tagsById].map(([id, t]) => [id, t.name])), [tagsById]);
  const searchResults = useMemo(() => searchEntries(graph, query, tagNames), [graph, query, tagNames]);
  const searchMatches = useMemo(() => (query.trim() ? new Set(searchResults) : null), [query, searchResults]);

  const positionOf = useCallback((id: string): Point => saved.get(id) ?? placed.get(id) ?? { x: 0, y: 0 }, [saved, placed]);
  const desiredNodes = useMemo(
    () => toFlowNodes(graphView, positionOf, { selectedId: edgeId ? null : selectedId, searchMatches }),
    [graphView, positionOf, selectedId, edgeId, searchMatches],
  );
  const nodes = useMemo(
    () =>
      desiredNodes.map((n) => {
        const l = local[n.id];
        if (!l) return n;
        return { ...n, measured: l.measured, selected: l.selected, dragging: l.dragging, position: l.dragPosition ?? n.position };
      }),
    [desiredNodes, local],
  );
  // Routed from the displayed positions, so curves and labels follow a drag.
  const edges = useMemo(() => {
    const shown = new Map(nodes.map((n) => [n.id, n.position]));
    return toFlowEdges(graphView, typesById, edgeId, (id) => shown.get(id) ?? positionOf(id));
  }, [nodes, graphView, typesById, edgeId, positionOf]);

  // --- React Flow callbacks ----------------------------------------------------
  /** Stores final positions in the global layout (saved in batches by the autosave controller). */
  const commitPositions = useCallback(
    (moved: { id: string; position: XYPosition }[]) => {
      for (const { id, position } of moved) {
        const entry = graph.entries.get(id);
        if (!entry) continue;
        const p = { x: Math.round(position.x), y: Math.round(position.y) };
        const current = positionsController.getValue(id) as Point | undefined;
        if (current && current.x === p.x && current.y === p.y) continue;
        positionsController.set(id, { kind: entry.kind, ...p });
      }
    },
    [graph, positionsController],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<EntryFlowNode>[]) => {
      // Final positions: the end of a drag, or a keyboard move (arrow keys).
      const finalMoves = changes.flatMap((c) =>
        c.type === "position" && !c.dragging && c.position ? [{ id: c.id, position: c.position }] : [],
      );
      setLocal((prev) => {
        const next = { ...prev };
        for (const c of changes) {
          if (c.type === "dimensions" && c.dimensions) next[c.id] = { ...next[c.id], measured: c.dimensions };
          else if (c.type === "position") {
            // While dragging, the node follows the pointer locally; the stored
            // position is updated once when the drag ends (no writes mid-drag).
            next[c.id] = { ...next[c.id], dragging: c.dragging, dragPosition: c.dragging ? (c.position ?? next[c.id]?.dragPosition) : undefined };
          } else if (c.type === "select") next[c.id] = { ...next[c.id], selected: c.selected };
        }
        return next;
      });
      if (finalMoves.length > 0) commitPositions(finalMoves);
    },
    [commitPositions],
  );

  const commitDrag = useCallback(
    (_event: unknown, _node: EntryFlowNode, dragged: EntryFlowNode[]) => {
      commitPositions(dragged.map((n) => ({ id: n.id, position: n.position })));
      setLocal((prev) => {
        const next = { ...prev };
        for (const n of dragged) next[n.id] = { ...next[n.id], dragging: false, dragPosition: undefined };
        return next;
      });
    },
    [commitPositions],
  );

  const kindOf = useCallback((id: string) => graph.entries.get(id)?.kind, [graph]);
  const isValidConnection = useCallback(
    (c: Connection | FlowEdge) => {
      const a = kindOf(c.source);
      const b = kindOf(c.target);
      return c.source !== c.target && a !== undefined && b !== undefined && isAllowedPair(a, b);
    },
    [kindOf],
  );

  const onConnect = useCallback((c: Connection) => setConnect({ sourceId: c.source, targetId: c.target }), []);
  const onConnectEnd: OnConnectEnd = useCallback(
    (event, state) => {
      if (state.isValid || !state.fromNode) return;
      if (state.toNode) {
        if (state.toNode.id !== state.fromNode.id) {
          toast.info("Tasks cannot be connected to other tasks. Use the parent task field for subtasks.");
        }
        return;
      }
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      const at = rf.screenToFlowPosition({ x: point.clientX, y: point.clientY });
      setQuickCreate({ fromId: state.fromNode.id, at: { x: Math.round(at.x - NODE_WIDTH / 2), y: Math.round(at.y - NODE_HEIGHT / 2) } });
    },
    [rf],
  );

  // --- view actions --------------------------------------------------------------
  const centerAt = useCallback(
    (id: string) => {
      const p = positionOf(id);
      void rf.setCenter(p.x + NODE_WIDTH / 2, p.y + NODE_HEIGHT / 2, { zoom: Math.max(rf.getZoom(), 1), duration: 400 });
    },
    [positionOf, rf],
  );

  const openEntry = useCallback(
    (id: string) => {
      setEdgeId(null);
      select(id);
      if (!graphView.hidden.has(id)) centerAt(id);
    },
    [select, centerAt, graphView],
  );

  // Links in the panels (connections, meetings) open entries in place.
  const navigation = useMemo<EntryNavigation>(
    () => ({
      openEntry,
      openMeeting: (personId, noteId) => {
        setEdgeId(null);
        select(personId, { note: noteId });
        if (!graphView.hidden.has(personId)) centerAt(personId);
      },
    }),
    [openEntry, select, graphView, centerAt],
  );

  const focusOn = useCallback(
    (id: string) => {
      update({ mode: "focused", focusId: id });
      setEdgeId(null);
      select(id);
    },
    [update, select],
  );

  // Fit the view when the set of entries changes because of mode/focus/depth.
  useEffect(() => {
    const timer = setTimeout(() => void rf.fitView({ padding: 0.25, maxZoom: 1.2, duration: 300 }), 60);
    return () => clearTimeout(timer);
  }, [rf, view.mode, focusId, view.depth]);

  const actions = useMemo<GraphActions>(
    () => ({
      toggleCollapse: (taskId) => {
        const next = new Set(view.collapsed);
        if (next.has(taskId)) next.delete(taskId);
        else next.add(taskId);
        update({ collapsed: next });
      },
      selectEdge: (id) => {
        select(null);
        setEdgeId(id);
      },
    }),
    [view.collapsed, update, select],
  );

  const chooseSearchResult = (id: string) => {
    const reason = graphView.hidden.get(id);
    if (reason === "collapsed") {
      const next = new Set(view.collapsed);
      for (const ancestor of ancestorsOf(graph, id)) next.delete(ancestor);
      update({ collapsed: next });
    } else if (reason === "focus") {
      update({ focusId: id });
    } else if (reason === "filter") {
      toast.info(`“${graph.entries.get(id)?.name}” is hidden by the current filters.`);
    }
    setSearchOpen(false);
    setEdgeId(null);
    select(id);
    if (reason !== "filter") centerAt(id);
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && searchResults[0]) {
      event.preventDefault();
      chooseSearchResult(searchResults[0]);
    } else if (event.key === "Escape") {
      setQuery("");
      setSearchOpen(false);
    }
  };

  const viewportCentre = (): Point => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const at = rect ? rf.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
    return { x: Math.round(at.x - NODE_WIDTH / 2), y: Math.round(at.y - NODE_HEIGHT / 2) };
  };

  const parentTasks = useMemo(() => [...graph.children.keys()], [graph]);
  const allCollapsed = parentTasks.length > 0 && parentTasks.every((id) => view.collapsed.has(id));

  // --- panel ---------------------------------------------------------------------
  const selectedKind = selectedId ? entries.get(selectedId)?.kind : undefined;
  const selectedRow = selectedKind ? rowsOf(data, selectedKind).find((r) => r.id === selectedId) : undefined;
  const selectedGroup = edgeId ? graphView.edges.find((e) => e.id === edgeId && e.kind === "relationships") : undefined;
  const [edgeA, edgeB] = edgeId ? edgeId.split("|") : [];

  let panel = null;
  if (edgeId && edgeA && edgeB) {
    panel = (
      <RelationshipPanel
        key={edgeId}
        a={edgeA}
        b={edgeB}
        displayedIds={new Set(selectedGroup?.kind === "relationships" ? selectedGroup.relationships.map((r) => r.id) : [])}
        onClose={() => setEdgeId(null)}
        onOpenEntry={openEntry}
      />
    );
  } else if (selectedRow && selectedKind) {
    panel = (
      <DetailsPanel
        key={selectedRow.id}
        kind={selectedKind}
        row={selectedRow}
        onClose={() => select(null)}
        onSelect={openEntry}
        onOpenEntry={openEntry}
        actions={
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label="Focus the network on this entry" onClick={() => focusOn(selectedRow.id)}>
                <Crosshair className="size-4" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Focus here</TooltipContent>
          </Tooltip>
        }
      />
    );
  }

  const filtering = activeFilterCount(view.filters) > 0;
  const focusRef = focusId ? (entries.get(focusId) ?? null) : null;
  let emptyMessage: ReactNode = null;
  if (graph.entries.size === 0) {
    emptyMessage = (
      <>
        <p className="font-medium">Your network is empty.</p>
        <p className="text-muted-foreground">Create a task, company or person to start.</p>
        <Button size="sm" className="mt-2" onClick={() => setQuickCreate({ fromId: null, at: { x: 0, y: 0 } })}>
          <Plus className="size-4" aria-hidden /> New entry
        </Button>
      </>
    );
  } else if (view.mode === "focused" && !focusId) {
    emptyMessage = (
      <>
        <p className="font-medium">Choose an entry to focus on.</p>
        <p className="text-muted-foreground">Use the picker above, or double-click an entry in the full network.</p>
      </>
    );
  } else if (graphView.nodes.length === 0) {
    emptyMessage = (
      <>
        <p className="font-medium">Nothing matches the current filters.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => update({ filters: { ...NO_FILTERS, mode: view.filters.mode } })}>
          Clear filters
        </Button>
      </>
    );
  }

  return (
    <EntryNavigationProvider value={navigation}>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
            <h1 className="sr-only">Network</h1>
            <div role="radiogroup" aria-label="Network view" onKeyDown={onRadioGroupKeyDown} className="flex gap-1 rounded-lg bg-muted p-1">
              {(["full", "focused"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={view.mode === mode}
                  tabIndex={radioTabIndex(view.mode === mode)}
                  onClick={() => update({ mode, ...(mode === "focused" && !focusId && selectedId ? { focusId: selectedId } : {}) })}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-sm",
                    view.mode === mode ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {mode === "full" ? "Full network" : "Focused"}
                </button>
              ))}
            </div>
            {view.mode === "focused" && (
              <>
                <div className="w-52">
                  <EntryPicker
                    id="focus-picker"
                    kinds={[...ENTITY_KINDS]}
                    excludeId=""
                    value={focusRef}
                    onChange={(entry) => focusOn(entry.id)}
                    allowCreate={false}
                    placeholder="Choose focus…"
                  />
                </div>
                <div role="radiogroup" aria-label="Depth" onKeyDown={onRadioGroupKeyDown} className="flex items-center gap-1 rounded-lg bg-muted p-1">
                  <span className="px-1 text-xs text-muted-foreground">Depth</span>
                  {FOCUS_DEPTHS.map((depth) => (
                    <button
                      key={depth}
                      type="button"
                      role="radio"
                      aria-checked={view.depth === depth}
                      tabIndex={radioTabIndex(view.depth === depth)}
                      aria-label={`Depth ${depth}`}
                      onClick={() => update({ depth })}
                      className={cn(
                        "min-w-7 rounded-md px-2 py-1 text-sm",
                        view.depth === depth ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {depth}
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="relative min-w-40 flex-1 sm:max-w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                type="search"
                role="combobox"
                aria-expanded={searchOpen && query.trim() !== ""}
                aria-controls="graph-search-results"
                aria-label="Search the network"
                placeholder="Search the network…"
                className="pl-8"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setSearchOpen(true); }}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => setSearchOpen(false)}
                onKeyDown={onSearchKey}
              />
              {searchOpen && query.trim() !== "" && (
                <ul
                  id="graph-search-results"
                  role="listbox"
                  className="absolute top-full right-0 left-0 z-20 mt-1 max-h-80 overflow-y-auto rounded-md border bg-popover p-1 text-sm shadow-md"
                >
                  {searchResults.length === 0 && <li className="px-2 py-1.5 text-muted-foreground">No matches.</li>}
                  {searchResults.slice(0, 20).map((id) => {
                    const entry = graph.entries.get(id)!;
                    const Icon = KIND_ICON[entry.kind];
                    const reason = graphView.hidden.get(id);
                    return (
                      <li key={id} role="option" aria-selected={false}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => chooseSearchResult(id)}
                        >
                          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                          {reason && <span className="shrink-0 text-xs text-muted-foreground">{HIDDEN_LABEL[reason]}</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <FiltersPopover filters={view.filters} onChange={(filters) => update({ filters })} />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  disabled={parentTasks.length === 0}
                  aria-label={allCollapsed ? "Expand all tasks" : "Collapse all tasks"}
                  onClick={() => update({ collapsed: allCollapsed ? new Set() : new Set(parentTasks) })}
                >
                  {allCollapsed ? <ChevronsUpDown className="size-4" aria-hidden /> : <ChevronsDownUp className="size-4" aria-hidden />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{allCollapsed ? "Expand all tasks" : "Collapse all tasks"}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon-sm" variant="outline" aria-label="Fit to screen" onClick={() => void rf.fitView({ padding: 0.2, duration: 300 })}>
                  <Maximize className="size-4" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Fit to screen</TooltipContent>
            </Tooltip>
            <span className="flex items-center gap-1 text-xs text-muted-foreground" aria-label="Layout save state">
              {positionsSnapshot.status !== "idle" && "Layout:"}
              <SaveStatus snapshot={positionsSnapshot} onRetry={() => void positionsController.retry()} />
            </span>
            <Button size="sm" className="ml-auto" onClick={() => setQuickCreate({ fromId: null, at: viewportCentre() })}>
              <Plus className="size-4" aria-hidden /> New entry
            </Button>
          </header>

          <div
            ref={canvasRef}
            className="relative min-h-0 flex-1"
            aria-label="Network graph"
            onKeyDown={(event) => {
              // React Flow selects a focused node on Enter/Space but does not report it
              // as a click; open its details here so the graph works from the keyboard.
              if (event.key !== "Enter" && event.key !== " ") return;
              const target = event.target as HTMLElement;
              if (target.closest?.("button, a, input, textarea, select")) return; // e.g. the collapse button
              const node = target.closest?.(".react-flow__node");
              const id = node?.getAttribute("data-id");
              if (id && graph.entries.has(id)) {
                setEdgeId(null);
                select(id);
              }
            }}
          >
            <GraphActionsContext.Provider value={actions}>
              <ReactFlow<EntryFlowNode, FlowEdge>
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                edgeTypes={EDGE_TYPES}
                onNodesChange={onNodesChange}
                onNodeClick={(_, n) => { setEdgeId(null); select(n.id); }}
                onNodeDoubleClick={(_, n) => focusOn(n.id)}
                onEdgeClick={(_, e) => { if (e.type === "relationship") actions.selectEdge(e.id); }}
                onPaneClick={() => { setEdgeId(null); select(null); }}
                onNodeDragStop={commitDrag}
                onConnect={onConnect}
                onConnectEnd={onConnectEnd}
                isValidConnection={isValidConnection}
                connectionMode={ConnectionMode.Strict}
                connectOnClick={false}
                deleteKeyCode={null}
                zoomOnDoubleClick={false}
                minZoom={0.1}
                maxZoom={2}
                fitView
                fitViewOptions={{ padding: 0.25, maxZoom: 1.2 }}
                onlyRenderVisibleElements={nodes.length > 300}
                colorMode="light"
              >
                <Background gap={24} />
                <Controls showInteractive={false} position="bottom-left" />
                <MiniMap pannable zoomable position="bottom-right" nodeColor={(n) => MINIMAP_COLOR[(n as EntryFlowNode).data.node.entry.kind]} />
              </ReactFlow>
            </GraphActionsContext.Provider>
            <Legend />
            {emptyMessage && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="pointer-events-auto grid justify-items-center gap-1 rounded-lg border bg-background/95 px-6 py-5 text-center text-sm shadow-sm">
                  {emptyMessage}
                </div>
              </div>
            )}
            {filtering && graphView.nodes.length > 0 && (
              <p className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full border bg-background/95 px-3 py-1 text-xs text-muted-foreground shadow-sm">
                Filtered ({view.filters.mode === "strict" ? "strict" : "contextual"}) · {graphView.nodes.length} of {graph.entries.size} entries shown
              </p>
            )}
          </div>
        </div>

        {isDesktop ? (
          panel && <aside className="hidden w-[28rem] shrink-0 border-l lg:block">{panel}</aside>
        ) : (
          <Sheet open={panel !== null} onOpenChange={(open) => { if (!open) { setEdgeId(null); select(null); } }}>
            <SheetContent side="right" className="w-full p-0 sm:max-w-md" showCloseButton={false}>
              <SheetTitle className="sr-only">Details</SheetTitle>
              {panel}
            </SheetContent>
          </Sheet>
        )}

        {connect && (
          <ConnectDialog
            sourceId={connect.sourceId}
            targetId={connect.targetId}
            onClose={() => setConnect(null)}
            onCreated={() => {
              select(null);
              setEdgeId(pairKey(connect.sourceId, connect.targetId));
            }}
          />
        )}
        {quickCreate && (
          <CreateEntryDialog
            key={`${quickCreate.fromId}:${quickCreate.at.x}:${quickCreate.at.y}`}
            kind={quickCreate.fromId ? connectableKinds(kindOf(quickCreate.fromId) ?? "person")[0] : "person"}
            kindOptions={quickCreate.fromId ? connectableKinds(kindOf(quickCreate.fromId) ?? "person") : ENTITY_KINDS}
            open
            onOpenChange={(open) => { if (!open) setQuickCreate(null); }}
            onCreated={(row) => {
              positionsController.set(row.id, { kind: row.kind, ...quickCreate.at });
              const fromId = quickCreate.fromId;
              setQuickCreate(null);
              if (fromId) setConnect({ sourceId: fromId, targetId: row.id });
              else openEntry(row.id);
            }}
          />
        )}
      </div>
    </EntryNavigationProvider>
  );
}

function Legend() {
  return (
    <div className="pointer-events-none absolute top-2 left-2 hidden gap-1 rounded-md border bg-background/90 px-2.5 py-2 text-[11px] text-muted-foreground shadow-sm sm:grid">
      {(["task", "company", "person"] as const).map((kind) => {
        const Icon = KIND_ICON[kind];
        return (
          <span key={kind} className="flex items-center gap-1.5">
            <Icon className="size-3.5" style={{ color: MINIMAP_COLOR[kind] }} aria-hidden /> {KIND_LABEL[kind].many}
          </span>
        );
      })}
      <span className="mt-1 flex items-center gap-1.5"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 4" /></svg> Hypothesis</span>
      <span className="flex items-center gap-1.5"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="1.75" /></svg> Indicated</span>
      <span className="flex items-center gap-1.5"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="3" /></svg> Confirmed</span>
      <span className="flex items-center gap-1.5"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="#f59e0b" strokeWidth="1.25" /></svg> Subtask</span>
      <span className="mt-1 flex items-center gap-1.5">
        <span className="ml-2 size-2 rounded-full bg-muted-foreground" aria-hidden />
        <span className="ml-2">Drag a node’s side dot to connect</span>
      </span>
    </div>
  );
}
