/**
 * Edge routing and label placement for the graph (visual only, pure).
 *
 * - Each edge is a cubic Bézier curve between the facing sides of its two
 *   nodes: left/right when the nodes are side by side, top/bottom when they
 *   are stacked. Edges sharing a side are spread along it, ordered by where
 *   the other end lies, so they do not converge on one point or cross there.
 * - Labels never overlap a node (padded for the connection handle), another
 *   obstacle (e.g. a collapsed-task badge) or another label. They are placed
 *   in passes, each in a stable order: first on the curve, then just beside
 *   it, then as a compact label (on, then beside the curve). A label with no
 *   free spot at all is hidden; its line stays clickable.
 */

import type { Point } from "./layout";

export type Box = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Side = "left" | "right" | "top" | "bottom";

export type RouteRequest = {
  id: string;
  source: string;
  target: string;
  /** Full label size, or null for an edge without a label. */
  label: Size | null;
  /** Smaller fallback label used when the full one does not fit anywhere. */
  compactLabel?: Size | null;
};

export type PlacedLabel = Point & { compact: boolean; hidden: boolean };
export type Route = {
  path: string;
  from: Point;
  to: Point;
  fromSide: Side;
  toSide: Side;
  /** Centre of the label, or null without a label. */
  label: PlacedLabel | null;
};

/** Space kept free around nodes for labels (covers the connection handle). */
export const NODE_PADDING = 6;
const LABEL_PADDING = 3;
/** Share of a side used to spread several edge ends. */
const SPREAD = { vertical: 0.45, horizontal: 0.6 };
const LABEL_T = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const NORMAL: Record<Side, Point> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

/** Which sides of `a` and `b` face each other. */
export function facingSides(a: Box, b: Box): [Side, Side] {
  const ca = centre(a);
  const cb = centre(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const gapX = Math.abs(dx) - (a.width + b.width) / 2;
  const gapY = Math.abs(dy) - (a.height + b.height) / 2;
  if (gapX >= gapY) return dx >= 0 ? ["right", "left"] : ["left", "right"];
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

function anchorOn(box: Box, side: Side, offset: number): Point {
  const c = centre(box);
  switch (side) {
    case "left": return { x: box.x, y: c.y + offset };
    case "right": return { x: box.x + box.width, y: c.y + offset };
    case "top": return { x: c.x + offset, y: box.y };
    case "bottom": return { x: c.x + offset, y: box.y + box.height };
  }
}

type Curve = [Point, Point, Point, Point];

function bezier([p0, p1, p2, p3]: Curve, t: number): { point: Point; tangent: Point } {
  const u = 1 - t;
  const point = {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
  const tangent = {
    x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
  return { point, tangent };
}

const r = (n: number) => Math.round(n * 10) / 10;

/** Grid-bucketed rectangles for overlap checks. */
class Rects {
  private readonly cells = new Map<string, Box[]>();
  private static readonly CELL = 160;

  private keys(b: Box): string[] {
    const keys: string[] = [];
    const c = Rects.CELL;
    for (let x = Math.floor(b.x / c); x <= Math.floor((b.x + b.width) / c); x++) {
      for (let y = Math.floor(b.y / c); y <= Math.floor((b.y + b.height) / c); y++) keys.push(`${x},${y}`);
    }
    return keys;
  }

  add(b: Box): void {
    for (const k of this.keys(b)) {
      const list = this.cells.get(k);
      if (list) list.push(b);
      else this.cells.set(k, [b]);
    }
  }

  hits(b: Box): boolean {
    for (const k of this.keys(b)) {
      for (const o of this.cells.get(k) ?? []) {
        if (b.x < o.x + o.width && o.x < b.x + b.width && b.y < o.y + o.height && o.y < b.y + b.height) return true;
      }
    }
    return false;
  }
}

const inflate = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, width: b.width + 2 * by, height: b.height + 2 * by });
const rectAt = (p: Point, s: Size): Box => ({ x: p.x - s.width / 2, y: p.y - s.height / 2, width: s.width, height: s.height });

function findLabelSpot(curve: Curve, size: Size, taken: Rects, beside: boolean): Point | null {
  for (const t of LABEL_T) {
    const { point, tangent } = bezier(curve, t);
    if (!beside) {
      if (!taken.hits(inflate(rectAt(point, size), LABEL_PADDING))) return point;
      continue;
    }
    const len = Math.hypot(tangent.x, tangent.y) || 1;
    const n = { x: -tangent.y / len, y: tangent.x / len };
    // Far enough that the label clears its own line.
    const shift = (Math.abs(n.x) * size.width) / 2 + (Math.abs(n.y) * size.height) / 2 + 4;
    for (const sign of [-1, 1]) {
      const p = { x: point.x + sign * n.x * shift, y: point.y + sign * n.y * shift };
      if (!taken.hits(inflate(rectAt(p, size), LABEL_PADDING))) return p;
    }
  }
  return null;
}

/**
 * Routes all edges between the given node boxes. Edges whose nodes are
 * missing are left out. `obstacles` are extra areas labels must avoid.
 */
export function routeEdges(
  edges: readonly RouteRequest[],
  boxes: ReadonlyMap<string, Box>,
  obstacles: readonly Box[] = [],
): Map<string, Route> {
  type End = { edge: number; which: "from" | "to"; other: Point };
  const sides: [Side, Side][] = [];
  const ends = new Map<string, End[]>(); // `${node}:${side}` → ends on that side

  edges.forEach((e, i) => {
    const a = boxes.get(e.source);
    const b = boxes.get(e.target);
    if (!a || !b) return;
    const [sa, sb] = facingSides(a, b);
    sides[i] = [sa, sb];
    for (const [node, side, which, other] of [[e.source, sa, "from", centre(b)], [e.target, sb, "to", centre(a)]] as const) {
      const key = `${node}:${side}`;
      const list = ends.get(key) ?? [];
      list.push({ edge: i, which, other });
      ends.set(key, list);
    }
  });

  // Spread the ends on each side, ordered along the side by the other end.
  const anchors = new Map<string, Point>(); // `${edge}:${which}`
  for (const [key, list] of ends) {
    const split = key.lastIndexOf(":");
    const node = key.slice(0, split);
    const side = key.slice(split + 1) as Side;
    const box = boxes.get(node)!;
    const vertical = side === "left" || side === "right";
    const span = vertical ? box.height * SPREAD.vertical : box.width * SPREAD.horizontal;
    list.sort((p, q) => (vertical ? p.other.y - q.other.y : p.other.x - q.other.x) || edges[p.edge].id.localeCompare(edges[q.edge].id));
    list.forEach((end, i) => {
      const offset = list.length === 1 ? 0 : -span / 2 + (span * i) / (list.length - 1);
      anchors.set(`${end.edge}:${end.which}`, anchorOn(box, side, offset));
    });
  }

  const taken = new Rects();
  for (const box of boxes.values()) taken.add(inflate(box, NODE_PADDING));
  for (const o of obstacles) taken.add(o);

  const routes = new Map<string, Route>();
  const curves = new Map<number, Curve>();
  // Stable order, independent of the order edges are given in.
  const order = edges.map((_, i) => i).filter((i) => sides[i]).sort((p, q) => edges[p].id.localeCompare(edges[q].id));
  for (const i of order) {
    const e = edges[i];
    const [fromSide, toSide] = sides[i];
    const from = anchors.get(`${i}:from`)!;
    const to = anchors.get(`${i}:to`)!;
    const reach = Math.min(Math.max(Math.hypot(to.x - from.x, to.y - from.y) * 0.4, 20), 120);
    const n1 = NORMAL[fromSide];
    const n2 = NORMAL[toSide];
    const curve: Curve = [from, { x: from.x + n1.x * reach, y: from.y + n1.y * reach }, { x: to.x + n2.x * reach, y: to.y + n2.y * reach }, to];
    const [, c1, c2] = curve;
    const path = `M ${r(from.x)} ${r(from.y)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(to.x)} ${r(to.y)}`;
    curves.set(i, curve);
    routes.set(e.id, { path, from, to, fromSide, toSide, label: null });
  }

  let unlabelled = order.filter((i) => edges[i].label);
  const passes: { compact: boolean; beside: boolean }[] = [
    { compact: false, beside: false },
    { compact: false, beside: true },
    { compact: true, beside: false },
    { compact: true, beside: true },
  ];
  for (const { compact, beside } of passes) {
    unlabelled = unlabelled.filter((i) => {
      const e = edges[i];
      const size = compact ? (e.compactLabel ?? e.label!) : e.label!;
      const spot = findLabelSpot(curves.get(i)!, size, taken, beside);
      if (!spot) return true;
      taken.add(inflate(rectAt(spot, size), LABEL_PADDING));
      routes.get(e.id)!.label = { x: r(spot.x), y: r(spot.y), compact, hidden: false };
      return false;
    });
  }
  for (const i of unlabelled) {
    const mid = bezier(curves.get(i)!, 0.5).point;
    routes.get(edges[i].id)!.label = { x: r(mid.x), y: r(mid.y), compact: true, hidden: true };
  }
  return routes;
}

/** Height of an edge label (11 px text, padding and border). */
export const LABEL_HEIGHT = 22;
/** Widest full label; longer text is truncated. */
export const LABEL_MAX_WIDTH = 160;
export const COMPACT_LABEL_MAX_WIDTH = 56;

/** Estimated rendered width of a label (slightly generous). */
export function labelWidth(text: string, max = LABEL_MAX_WIDTH): number {
  return Math.min(max, Math.ceil(text.length * 6.4) + 20);
}
