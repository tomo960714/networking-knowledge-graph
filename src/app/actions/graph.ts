"use server";

/**
 * Server Action for graph presentation state (node positions).
 * Verifies the signed-in user first (runAction); RLS is the final boundary.
 * Each position is validated by the data-access layer, which rejects unknown
 * fields such as owner_id.
 */

import { runAction } from "@/lib/actions/run";
import type { ActionResult } from "@/lib/actions/result";
import * as positions from "@/lib/db/positions";
import { DataError } from "@/lib/db/errors";
import { MAX_POSITIONS_PER_SAVE } from "@/lib/graph/positions";

export async function saveNodePositions(input: unknown): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    if (!Array.isArray(input) || input.length > MAX_POSITIONS_PER_SAVE) {
      throw new DataError("validation", "Invalid list of positions.");
    }
    if (!input.every((p) => typeof p === "object" && p !== null && !Array.isArray(p))) {
      throw new DataError("validation", "Invalid list of positions.");
    }
    await positions.saveNodePositions(db, input as Record<string, unknown>[]);
    return null;
  });
}
