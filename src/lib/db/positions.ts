/**
 * Graph presentation state: one global set of node positions, shared by the
 * Full and Focused network views. Kept separate from business data.
 */

import { validateNodePosition, type NodePositionInput } from "@/lib/validation/entities";
import { check, fetchAll, validated, type DbClient } from "./client";
import type { NodePositionRow } from "./database.types";

export async function listNodePositions(db: DbClient): Promise<NodePositionRow[]> {
  return fetchAll((from, to) =>
    db.from("node_positions").select("*", { count: "exact" }).order("entity_id").range(from, to),
  );
}

/** Inserts or updates positions in one request. */
export async function saveNodePositions(
  db: DbClient,
  positions: Record<string, unknown>[],
): Promise<void> {
  if (positions.length === 0) return;
  const values: NodePositionInput[] = positions.map((p) => validated(validateNodePosition(p)));
  check(await db.from("node_positions").upsert(values, { onConflict: "entity_id" }));
}
