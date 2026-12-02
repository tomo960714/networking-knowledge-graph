/**
 * Saving node positions with the existing autosave controller: one record
 * whose "fields" are entity ids and whose values are positions.
 *
 * This inherits the autosave guarantees: local positions win until saved
 * (a stale response never moves a node back), one save in flight, drags made
 * during a save are sent right after it, network failures keep every
 * position and retry (Retry button or when back online).
 */

import type { ActionResult } from "@/lib/actions/result";
import { SAVE_UNAVAILABLE_MESSAGE, type AutosaveOptions, type SaveOutcome } from "@/lib/autosave/controller";
import type { EntityKind } from "@/lib/db/constants";
import type { NodePositionRow } from "@/lib/db/database.types";
import { validateNodePosition } from "@/lib/validation/entities";

export type StoredPosition = { kind: EntityKind; x: number; y: number };
export type PositionRecord = Record<string, StoredPosition>;

export const POSITIONS_KEY = "graph:positions";
export const MAX_POSITIONS_PER_SAVE = 500;
/** Drags within this window are saved together. */
export const POSITION_SAVE_DELAY_MS = 600;

export function toPositionRecord(rows: readonly NodePositionRow[]): PositionRecord {
  return Object.fromEntries(rows.map((r) => [r.entity_id, { kind: r.entity_kind, x: r.x, y: r.y }]));
}

export const toPositionInput = (entityId: string, p: StoredPosition) => ({
  entity_id: entityId,
  entity_kind: p.kind,
  x: p.x,
  y: p.y,
});

export type SendPositions = (positions: ReturnType<typeof toPositionInput>[]) => Promise<ActionResult<null>>;

export function positionAutosaveOptions(
  initial: PositionRecord,
  send: SendPositions,
): AutosaveOptions<PositionRecord> {
  return {
    initial,
    debounceMs: POSITION_SAVE_DELAY_MS,
    validate: (field, value) => {
      const p = value as StoredPosition | null;
      if (!p || typeof p !== "object") return "Invalid position";
      const result = validateNodePosition(toPositionInput(field, p));
      return result.ok ? null : "Invalid position";
    },
    save: async (patch): Promise<SaveOutcome<PositionRecord>> => {
      const items = Object.entries(patch).map(([id, p]) => toPositionInput(id, p as StoredPosition));
      for (let i = 0; i < items.length; i += MAX_POSITIONS_PER_SAVE) {
        const result = await send(items.slice(i, i + MAX_POSITIONS_PER_SAVE));
        if (!result.ok) {
          const kind = result.kind === "unauthorized" ? "unauthorized" : result.kind === "validation" || result.kind === "invalid" ? "validation" : "server";
          return { ok: false, kind, message: result.kind === "unavailable" ? SAVE_UNAVAILABLE_MESSAGE : result.message };
        }
      }
      // The saved values are exactly what was sent (same objects), so drafts
      // changed during the save are kept and sent next.
      return { ok: true, row: patch as PositionRecord };
    },
  };
}
