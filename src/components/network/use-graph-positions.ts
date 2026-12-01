"use client";

import { useEffect } from "react";
import { saveNodePositions } from "@/app/actions/graph";
import { useAutosaveRecord } from "@/components/autosave/autosave-provider";
import type { NodePositionRow } from "@/lib/db/database.types";
import {
  POSITIONS_KEY, positionAutosaveOptions, toPositionRecord, type PositionRecord,
} from "@/lib/graph/positions";

/**
 * The one global set of node positions, kept in the tab's autosave registry
 * (so unsaved positions survive leaving the page and show in the global save
 * state). Fresh server data only adds positions this tab does not know yet:
 * a page refresh can never move a node back to an older position.
 */
export function useGraphPositions(rows: readonly NodePositionRow[]) {
  const [controller, snapshot] = useAutosaveRecord<PositionRecord>(POSITIONS_KEY, () =>
    positionAutosaveOptions(toPositionRecord(rows), saveNodePositions),
  );

  useEffect(() => {
    const known = controller.getSnapshot().values;
    const fresh = Object.fromEntries(Object.entries(toPositionRecord(rows)).filter(([id]) => !(id in known)));
    if (Object.keys(fresh).length > 0) controller.setBase(fresh);
  }, [controller, rows]);

  return { controller, snapshot, positions: snapshot.values as PositionRecord };
}
