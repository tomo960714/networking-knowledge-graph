/**
 * Deterministic initial placement for entries without a saved position.
 *
 * - Saved positions are never changed.
 * - Placement uses the complete graph, so the result does not depend on
 *   filters, collapsing or the current view.
 * - An entry linked to already placed entries goes on the nearest free grid
 *   spot around them, ring by ring. Within a ring, spots continuing the
 *   direction of the branch come first, so branches fan outward instead of
 *   folding back; without a direction: sides first, then corners.
 * - A group with no placed entry starts from its most-connected entry, to the
 *   right of everything placed (wrapping into a new row); entries without any
 *   link go into a grid below.
 * - Grid spacing leaves room for a relationship label between neighbours.
 * - Spots are checked against every placed entry, so nodes do not overlap.
 */

import type { Graph } from "./model";

export type Point = { x: number; y: number };

/** Node box used for placement and edge geometry (matches the node component). */
export const NODE_WIDTH = 200;
export const NODE_HEIGHT = 56;
const GAP = 40;
const ROW_WIDTH = 3200;
const GRID_COLUMNS = 6;

/** Grid-bucketed occupancy for fast overlap checks. */
class Occupancy {
  private readonly cells = new Map<string, Point[]>();
  private readonly cw = NODE_WIDTH + GAP;
  private readonly ch = NODE_HEIGHT + GAP;
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;

  get empty(): boolean {
    return this.minX === Infinity;
  }

  add(p: Point): void {
    const key = `${Math.floor(p.x / this.cw)},${Math.floor(p.y / this.ch)}`;
    const list = this.cells.get(key) ?? [];
    list.push(p);
    this.cells.set(key, list);
    this.minX = Math.min(this.minX, p.x);
    this.minY = Math.min(this.minY, p.y);
    this.maxX = Math.max(this.maxX, p.x + NODE_WIDTH);
    this.maxY = Math.max(this.maxY, p.y + NODE_HEIGHT);
  }

  isFree(p: Point): boolean {
    const cx = Math.floor(p.x / this.cw);
    const cy = Math.floor(p.y / this.ch);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const q of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (Math.abs(q.x - p.x) < this.cw && Math.abs(q.y - p.y) < this.ch) return false;
        }
      }
    }
    return true;
  }
}

const round = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });

const CELL_X = NODE_WIDTH + 180;
const CELL_Y = NODE_HEIGHT + 84;

/**
 * Grid offsets around an anchor, ring by ring (ring k = cells at Chebyshev
 * distance k). Within a ring: nearest first (sides before corners), then
 * clockwise from the right.
 */
const RING_OFFSETS: { dx: number; dy: number }[][] = (() => {
  const rings: { dx: number; dy: number }[][] = [];
  for (let k = 1; k <= 60; k++) {
    const cells: { dx: number; dy: number }[] = [];
    for (let dx = -k; dx <= k; dx++) {
      for (let dy = -k; dy <= k; dy++) if (Math.max(Math.abs(dx), Math.abs(dy)) === k) cells.push({ dx, dy });
    }
    const angle = (c: { dx: number; dy: number }) => (Math.atan2(c.dy, c.dx) + 2 * Math.PI) % (2 * Math.PI);
    cells.sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy) || angle(a) - angle(b));
    rings.push(cells);
  }
  return rings;
})();

/** Angle between two directions, 0..π. */
function angleBetween(a: number, b: number): number {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}

/**
 * First free grid spot around `anchor` (the anchor itself first if free).
 * With a `direction` (radians), spots closest to it are tried first in each ring.
 */
function nearestFree(occupancy: Occupancy, anchor: Point, direction: number | null = null): Point {
  const start = round(anchor);
  if (occupancy.isFree(start)) return start;
  for (const baseRing of RING_OFFSETS) {
    let ring = baseRing;
    if (direction !== null) {
      const turn = (c: { dx: number; dy: number }) => angleBetween(Math.atan2(c.dy * CELL_Y, c.dx * CELL_X), direction);
      // Stable sort: equal angles keep the default (clockwise) order.
      ring = [...baseRing].sort((a, b) => turn(a) - turn(b));
    }
    for (const { dx, dy } of ring) {
      const p = round({ x: anchor.x + dx * CELL_X, y: anchor.y + dy * CELL_Y });
      if (occupancy.isFree(p)) return p;
    }
  }
  return round({ x: occupancy.maxX + GAP, y: anchor.y }); // only with thousands of entries in one spot
}

/** Positions for every entry that has no saved position. Saved ones are not returned. */
export function placeNewNodes(graph: Graph, saved: ReadonlyMap<string, Point>): Map<string, Point> {
  const placed = new Map<string, Point>();
  const occupancy = new Occupancy();
  for (const [id, p] of saved) if (graph.entries.has(id)) occupancy.add(p);

  const position = (id: string) => saved.get(id) ?? placed.get(id);
  const order = [...graph.entries.keys()];
  const pending = order.filter((id) => !saved.has(id));
  if (pending.length === 0) return placed;

  const isolated = pending.filter((id) => (graph.adjacency.get(id)?.size ?? 0) === 0);
  const linked = pending.filter((id) => (graph.adjacency.get(id)?.size ?? 0) > 0);
  const rank = new Map(order.map((id, i) => [id, i]));
  const byRank = (a: string, b: string) => rank.get(a)! - rank.get(b)!;
  const neighboursOf = (id: string) => [...(graph.adjacency.get(id) ?? [])].sort(byRank);

  const place = (id: string, p: Point) => {
    placed.set(id, p);
    occupancy.add(p);
  };

  // Breadth-first from already placed entries; new groups start on a "shelf".
  // `via` is the placed entry an entry was reached from; the branch direction
  // is from that entry's own `via` to it.
  const queue: string[] = [];
  const queued = new Set<string>();
  const via = new Map<string, string>();
  const enqueueNeighbours = (id: string) => {
    for (const n of neighboursOf(id)) {
      if (!position(n) && !queued.has(n)) {
        queued.add(n);
        queue.push(n);
        via.set(n, id);
      }
    }
  };
  const branchDirection = (id: string): number | null => {
    const parent = via.get(id);
    const grandparent = parent ? via.get(parent) : undefined;
    const p = parent ? position(parent) : undefined;
    const g = grandparent ? position(grandparent) : undefined;
    if (!p || !g || (p.x === g.x && p.y === g.y)) return null;
    return Math.atan2(p.y - g.y, p.x - g.x);
  };
  /** Places everything reachable from what is already placed. */
  const drain = () => {
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (position(id)) continue;
      const anchors = neighboursOf(id).map(position).filter((p): p is Point => p !== undefined);
      const centre = anchors.reduce((s, p) => ({ x: s.x + p.x / anchors.length, y: s.y + p.y / anchors.length }), { x: 0, y: 0 });
      place(id, nearestFree(occupancy, centre, branchDirection(id)));
      enqueueNeighbours(id);
    }
  };
  for (const id of order) if (saved.has(id)) enqueueNeighbours(id);

  /** The most-connected unplaced entry of `start`'s group (earliest on ties). */
  const hubOf = (start: string): string => {
    let best = start;
    const seen = new Set([start]);
    const todo = [start];
    while (todo.length > 0) {
      const id = todo.shift()!;
      const degree = graph.adjacency.get(id)?.size ?? 0;
      const bestDegree = graph.adjacency.get(best)?.size ?? 0;
      if (degree > bestDegree || (degree === bestDegree && rank.get(id)! < rank.get(best)!)) best = id;
      for (const n of neighboursOf(id)) {
        if (!seen.has(n) && !position(n)) {
          seen.add(n);
          todo.push(n);
        }
      }
    }
    return best;
  };

  let rowTop: number | null = null;
  let shelfX: number | null = null;
  for (const first of linked) {
    drain();
    if (position(first)) continue;
    const root = hubOf(first);

    // A group with nothing placed yet.
    let start: Point;
    if (occupancy.empty) {
      start = { x: 0, y: 0 };
      rowTop = 0;
      shelfX = 0;
    } else {
      rowTop ??= occupancy.minY;
      shelfX = Math.max(shelfX ?? -Infinity, occupancy.maxX) + CELL_X;
      if (shelfX - occupancy.minX > ROW_WIDTH) {
        rowTop = occupancy.maxY + CELL_Y;
        shelfX = occupancy.minX + CELL_X;
      }
      start = { x: shelfX, y: rowTop };
    }
    place(root, nearestFree(occupancy, start));
    enqueueNeighbours(root);
    drain();
    shelfX = occupancy.maxX;
  }

  // Entries without any link: a grid below everything.
  if (isolated.length > 0) {
    const left = occupancy.empty ? 0 : occupancy.minX;
    const top = occupancy.empty ? 0 : occupancy.maxY + GAP * 3;
    let slot = 0;
    for (const id of isolated) {
      for (;;) {
        const p = {
          x: left + (slot % GRID_COLUMNS) * (NODE_WIDTH + GAP),
          y: top + Math.floor(slot / GRID_COLUMNS) * (NODE_HEIGHT + GAP),
        };
        slot++;
        if (occupancy.isFree(p)) {
          place(id, p);
          break;
        }
      }
    }
  }
  return placed;
}
