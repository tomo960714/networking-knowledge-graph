"use client";

/**
 * Graph view state (mode, focus, depth, collapsed tasks, filters). Purely
 * presentational: never written to the database. Mode, focus, depth and
 * collapsed tasks are remembered in this browser; filters reset per visit.
 */

import { useCallback, useEffect, useState } from "react";
import { NO_FILTERS, type GraphFilters } from "@/lib/graph/filters";
import { FOCUS_DEPTHS, type FocusDepth } from "@/lib/graph/view";

export type ViewState = {
  mode: "full" | "focused";
  focusId: string | null;
  depth: FocusDepth;
  collapsed: ReadonlySet<string>;
  filters: GraphFilters;
};

const STORAGE_KEY = "network-view:v1";

export const DEFAULT_VIEW: ViewState = {
  mode: "full",
  focusId: null,
  depth: 1,
  collapsed: new Set(),
  filters: NO_FILTERS,
};

/** Reads remembered view settings; ignores anything malformed. */
export function readStoredView(raw: string | null): ViewState {
  if (!raw) return DEFAULT_VIEW;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      ...DEFAULT_VIEW,
      mode: value.mode === "focused" ? "focused" : "full",
      focusId: typeof value.focusId === "string" ? value.focusId : null,
      depth: (FOCUS_DEPTHS as readonly unknown[]).includes(value.depth) ? (value.depth as FocusDepth) : 1,
      collapsed: new Set(
        Array.isArray(value.collapsed) ? value.collapsed.filter((id): id is string => typeof id === "string") : [],
      ),
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

function load(): ViewState {
  try {
    return readStoredView(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_VIEW;
  }
}

/** Must only run in the browser (the network view renders client-side only). */
export function useViewState() {
  const [view, setView] = useState<ViewState>(load);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ mode: view.mode, focusId: view.focusId, depth: view.depth, collapsed: [...view.collapsed] }),
      );
    } catch {
      // Storage unavailable (private mode etc.): settings just are not remembered.
    }
  }, [view.mode, view.focusId, view.depth, view.collapsed]);

  const update = useCallback((patch: Partial<ViewState>) => setView((v) => ({ ...v, ...patch })), []);
  return [view, update] as const;
}
