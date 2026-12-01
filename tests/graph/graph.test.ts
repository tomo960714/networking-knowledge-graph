/**
 * Pure graph logic: model, Focused Network distances, filters, collapsing,
 * edge grouping, placement, geometry and search.
 */
import { describe, expect, it } from "vitest";
import { NO_FILTERS, activeFilterCount, LABEL_ONLY, type GraphFilters } from "@/lib/graph/filters";
import { COMPACT_LABEL_MAX_WIDTH, facingSides, labelWidth, NODE_PADDING, routeEdges, type Box, type RouteRequest } from "@/lib/graph/routing";
import { NODE_HEIGHT, NODE_WIDTH, placeNewNodes, type Point } from "@/lib/graph/layout";
import { ancestorsOf, buildGraph, descendantsOf, pairKey } from "@/lib/graph/model";
import { searchEntries } from "@/lib/graph/search";
import { computeView, focusDistances, type RelationshipEdge, type ViewOptions } from "@/lib/graph/view";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, person, relationship, task, workspace } from "../ui/helpers";

const full = (p: Partial<ViewOptions> = {}): ViewOptions => ({
  mode: "full", focusId: null, depth: 1, filters: NO_FILTERS, collapsed: new Set(), ...p,
});
const filters = (p: Partial<GraphFilters>): GraphFilters => ({ ...NO_FILTERS, ...p });
const ids = (view: { nodes: { id: string }[] }) => view.nodes.map((n) => n.id).sort();
const rel = (source: { id: string; kind: string }, target: { id: string; kind: string }, p: Parameters<typeof relationship>[0] = {}) =>
  relationship({
    source_id: source.id, source_kind: source.kind as never, target_id: target.id, target_kind: target.kind as never, ...p,
  });

/**
 * root ── child ── grandchild       (task hierarchy)
 * anna ─ works at ─ acme
 * anna ─ has expertise in ─ grandchild
 * bob ─ knows ─ anna
 * carl ─ knows ─ bob
 * lone (company, unconnected)
 */
function fixture() {
  const root = task({ name: "Root", created_at: "2026-01-01T00:00:01Z" });
  const child = task({ name: "Child", parent_id: root.id, created_at: "2026-01-01T00:00:02Z" });
  const grandchild = task({ name: "Grandchild", parent_id: child.id, created_at: "2026-01-01T00:00:03Z" });
  const acme = company({ name: "Acme", interest_level: "high", industry: "Robotics", created_at: "2026-01-01T00:00:04Z" });
  const lone = company({ name: "Lone Co", interest_level: "low", created_at: "2026-01-01T00:00:05Z" });
  const anna = person({ name: "Anna Ács", job_title: "CTO", contact_status: "met", is_networking_contact: true, created_at: "2026-01-01T00:00:06Z" });
  const bob = person({ name: "Bob", contact_status: "identified", created_at: "2026-01-01T00:00:07Z" });
  const carl = person({ name: "Carl", contact_status: "identified", created_at: "2026-01-01T00:00:08Z" });
  const worksAt = rel(anna, acme, { type_id: "type-works_at", custom_label: null, confidence: "confirmed" });
  const expertise = rel(anna, grandchild, { type_id: "type-has_expertise_in", custom_label: null });
  const knowsBob = rel(bob, anna, { type_id: "type-knows", custom_label: null, is_directed: false, confidence: "indicated" });
  const knowsCarl = rel(carl, bob, { type_id: "type-knows", custom_label: null, is_directed: false });
  const data: WorkspaceData = workspace({
    tasks: [grandchild, root, child],
    companies: [acme, lone],
    people: [carl, anna, bob],
    relationships: [worksAt, expertise, knowsBob, knowsCarl],
    entityTags: [{ owner_id: "u", entity_id: acme.id, entity_kind: "company", tag_id: "tag-ai", created_at: "x" }],
  });
  return { data, root, child, grandchild, acme, lone, anna, bob, carl, worksAt, expertise, knowsBob, knowsCarl };
}

describe("buildGraph", () => {
  it("orders entries stably and links relationships and subtasks", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    expect([...graph.entries.values()].map((e) => e.name)).toEqual([
      "Root", "Child", "Grandchild", "Acme", "Lone Co", "Anna Ács", "Bob", "Carl",
    ]);
    expect([...graph.adjacency.get(f.child.id)!].sort()).toEqual([f.root.id, f.grandchild.id].sort());
    expect(graph.adjacency.get(f.lone.id)!.size).toBe(0);
    expect(descendantsOf(graph, f.root.id).sort()).toEqual([f.child.id, f.grandchild.id].sort());
    expect(ancestorsOf(graph, f.grandchild.id)).toEqual([f.child.id, f.root.id]);
    expect(graph.entries.get(f.acme.id)!.tagIds).toEqual(["tag-ai"]);
  });

  it("ignores relationships to missing entries and missing parents", () => {
    const orphan = task({ parent_id: "missing" });
    const p = person();
    const graph = buildGraph(workspace({
      tasks: [orphan], people: [p],
      relationships: [rel(p, { id: "gone", kind: "company" })],
    }));
    expect(graph.relationships).toHaveLength(0);
    expect(graph.entries.get(orphan.id)!.parentId).toBeNull();
  });

  it("does not loop on a (corrupt) parent cycle", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", parent_id: "a" });
    const graph = buildGraph(workspace({ tasks: [{ ...a, parent_id: "b" }, b] }));
    expect(descendantsOf(graph, "a")).toEqual(["b"]);
    expect(ancestorsOf(graph, "a")).toEqual(["b"]);
  });

  it("pairKey is order independent", () => {
    expect(pairKey("x", "y")).toBe(pairKey("y", "x"));
  });
});

describe("Focused Network", () => {
  it("measures distance on the complete graph, counting a subtask link as one step", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const d = focusDistances(graph, f.anna.id, 3);
    expect(d.get(f.anna.id)).toBe(0);
    expect(d.get(f.acme.id)).toBe(1);
    expect(d.get(f.grandchild.id)).toBe(1);
    expect(d.get(f.bob.id)).toBe(1);
    expect(d.get(f.child.id)).toBe(2); // via the parent–subtask link
    expect(d.get(f.carl.id)).toBe(2);
    expect(d.get(f.root.id)).toBe(3);
    expect(d.has(f.lone.id)).toBe(false);
  });

  it("shows depth 1, 2 and 3", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const at = (depth: 1 | 2 | 3) => ids(computeView(graph, full({ mode: "focused", focusId: f.anna.id, depth })));
    expect(at(1)).toEqual([f.anna.id, f.acme.id, f.grandchild.id, f.bob.id].sort());
    expect(at(2)).toEqual([f.anna.id, f.acme.id, f.grandchild.id, f.bob.id, f.child.id, f.carl.id].sort());
    expect(at(3)).toContain(f.root.id);
    expect(at(3)).not.toContain(f.lone.id);
  });

  it("filters never change distances (a filtered-out entry does not cut paths)", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    // Hide Bob (only companies and some people); Carl is still at distance 2.
    const view = computeView(graph, full({
      mode: "focused", focusId: f.anna.id, depth: 2,
      filters: filters({ contactStatus: ["met"], kinds: ["person"] }),
    }));
    expect(ids(view)).toEqual([f.anna.id]);
    const withCarl = computeView(graph, full({
      mode: "focused", focusId: f.anna.id, depth: 2, filters: filters({ kinds: ["person"] }),
    }));
    expect(ids(withCarl)).toEqual([f.anna.id, f.bob.id, f.carl.id].sort());
    expect(withCarl.nodes.find((n) => n.id === f.carl.id)!.distance).toBe(2);
  });

  it("collapsing does not change distances and never hides the focused entry", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const view = computeView(graph, full({ mode: "focused", focusId: f.grandchild.id, depth: 1, collapsed: new Set([f.root.id]) }));
    expect(ids(view)).toEqual([f.grandchild.id, f.child.id, f.anna.id].sort());
    expect(view.nodes.find((n) => n.id === f.grandchild.id)!.isFocus).toBe(true);
  });

  it("always shows the focus even when it does not match the filters", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ mode: "focused", focusId: f.acme.id, filters: filters({ kinds: ["person"] }) }));
    expect(view.nodes.find((n) => n.id === f.acme.id)).toMatchObject({ role: "context", isFocus: true });
  });

  it("shows nothing until a focus is chosen", () => {
    const f = fixture();
    expect(computeView(buildGraph(f.data), full({ mode: "focused", focusId: null })).nodes).toEqual([]);
    expect(computeView(buildGraph(f.data), full({ mode: "focused", focusId: "deleted" })).nodes).toEqual([]);
  });
});

describe("filters", () => {
  it("strict: only matches and the links between them", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ filters: filters({ kinds: ["person"] }) }));
    expect(ids(view)).toEqual([f.anna.id, f.bob.id, f.carl.id].sort());
    const edgeIds = view.edges.map((e) => e.id).sort();
    expect(edgeIds).toEqual([pairKey(f.bob.id, f.anna.id), pairKey(f.carl.id, f.bob.id)].sort());
  });

  it("contextual: matches plus directly linked entries; links only touch matches", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ filters: filters({ mode: "contextual", interest: ["high"], kinds: ["company"] }) }));
    expect(ids(view)).toEqual([f.acme.id, f.anna.id].sort());
    expect(view.nodes.find((n) => n.id === f.anna.id)!.role).toBe("context");
    expect(view.nodes.find((n) => n.id === f.acme.id)!.role).toBe("match");
    expect(view.edges.map((e) => e.id)).toEqual([pairKey(f.anna.id, f.acme.id)]);
  });

  it("contextual does not draw links between two context entries", () => {
    const f = fixture();
    // Match Anna only; Bob and Acme and Grandchild are context. Carl is not linked to Anna.
    const view = computeView(buildGraph(f.data), full({ filters: filters({ mode: "contextual", contactStatus: ["met"], kinds: ["person"] }) }));
    expect(ids(view)).toEqual([f.anna.id, f.bob.id, f.acme.id, f.grandchild.id].sort());
    for (const edge of view.edges) {
      const ends = edge.kind === "hierarchy" ? [edge.parentId, edge.childId] : [edge.a, edge.b];
      expect(ends).toContain(f.anna.id);
    }
  });

  it("contextual includes parent and subtasks of a matching task", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ filters: filters({ mode: "contextual", kinds: ["task"] }) }));
    expect(ids(view)).toContain(f.anna.id); // linked to Grandchild
  });

  it("attribute filters apply only to kinds that have the attribute", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ filters: filters({ interest: ["high"] }) }));
    expect(ids(view)).not.toContain(f.lone.id);
    expect(ids(view)).toContain(f.acme.id);
    expect(ids(view)).toContain(f.bob.id); // people unaffected
    expect(ids(view)).toContain(f.root.id); // tasks unaffected
    const tagged = computeView(buildGraph(f.data), full({ filters: filters({ tagIds: ["tag-ai"], kinds: ["company"] }) }));
    expect(ids(tagged)).toEqual([f.acme.id]);
    const classified = computeView(buildGraph(f.data), full({ filters: filters({ classifications: ["networking_contact"], kinds: ["person"] }) }));
    expect(ids(classified)).toEqual([f.anna.id]);
  });

  it("relationship filters hide relationships, not entries, and never hide subtask links", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ filters: filters({ confidence: ["confirmed"] }) }));
    expect(view.nodes).toHaveLength(8);
    const rels = view.edges.filter((e): e is RelationshipEdge => e.kind === "relationships");
    expect(rels.flatMap((e) => e.relationships.map((r) => r.id))).toEqual([f.worksAt.id]);
    expect(view.edges.filter((e) => e.kind === "hierarchy")).toHaveLength(2);
    const byType = computeView(buildGraph(f.data), full({ filters: filters({ typeIds: ["type-knows"] }) }));
    expect(byType.edges.filter((e) => e.kind === "relationships")).toHaveLength(2);
  });

  it("LABEL_ONLY matches relationships without a type", () => {
    const a = person();
    const b = person();
    const r = rel(a, b, { type_id: null, custom_label: "Mentor" });
    const view = computeView(buildGraph(workspace({ people: [a, b], relationships: [r] })), full({ filters: filters({ typeIds: [LABEL_ONLY] }) }));
    expect(view.edges).toHaveLength(1);
  });

  it("filters do not change the underlying data", () => {
    const f = fixture();
    const snapshot = JSON.stringify(f.data);
    const graph = buildGraph(f.data);
    computeView(graph, full({ filters: filters({ mode: "contextual", kinds: ["person"], confidence: ["confirmed"] }), collapsed: new Set([f.root.id]) }));
    expect(JSON.stringify(f.data)).toBe(snapshot);
  });

  it("counts active criteria", () => {
    expect(activeFilterCount(NO_FILTERS)).toBe(0);
    expect(activeFilterCount(filters({ kinds: ["task"], confidence: ["confirmed", "indicated"], mode: "contextual" }))).toBe(2);
  });

  it("records why an entry is hidden", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const view = computeView(graph, full({ mode: "focused", focusId: f.anna.id, filters: filters({ kinds: ["person"] }) }));
    expect(view.hidden.get(f.lone.id)).toBe("focus");
    expect(view.hidden.get(f.acme.id)).toBe("filter");
    const collapsed = computeView(graph, full({ collapsed: new Set([f.root.id]) }));
    expect(collapsed.hidden.get(f.grandchild.id)).toBe("collapsed");
  });
});

describe("collapsing", () => {
  it("hides all descendants and reports hidden subtasks and connections from the data", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ collapsed: new Set([f.root.id]) }));
    expect(ids(view)).not.toContain(f.child.id);
    expect(ids(view)).not.toContain(f.grandchild.id);
    const root = view.nodes.find((n) => n.id === f.root.id)!;
    expect(root.collapse).toEqual({ collapsed: true, hiddenSubtasks: 2, hiddenConnections: 1 });
  });

  it("does not redraw hidden relationships on the collapsed parent", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ collapsed: new Set([f.root.id]) }));
    for (const edge of view.edges) {
      if (edge.kind === "relationships") expect([edge.a, edge.b]).not.toContain(f.root.id);
    }
    expect(view.edges.some((e) => e.kind === "relationships" && e.relationships.some((r) => r.id === f.expertise.id))).toBe(false);
  });

  it("expanding restores the descendants and their relationships", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const collapsed = computeView(graph, full({ collapsed: new Set([f.root.id]) }));
    const expanded = computeView(graph, full());
    expect(expanded.nodes.length - collapsed.nodes.length).toBe(2);
    expect(expanded.nodes.find((n) => n.id === f.root.id)!.collapse).toEqual({ collapsed: false, hiddenSubtasks: 0, hiddenConnections: 0 });
    expect(expanded.edges.some((e) => e.kind === "relationships" && e.relationships.some((r) => r.id === f.expertise.id))).toBe(true);
  });

  it("nested collapse: collapsing an inner task counts only its own subtree", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full({ collapsed: new Set([f.child.id]) }));
    expect(view.nodes.find((n) => n.id === f.child.id)!.collapse).toEqual({ collapsed: true, hiddenSubtasks: 1, hiddenConnections: 1 });
    expect(ids(view)).toContain(f.root.id);
  });

  it("only tasks with subtasks are collapsible", () => {
    const f = fixture();
    const view = computeView(buildGraph(f.data), full());
    expect(view.nodes.find((n) => n.id === f.grandchild.id)!.collapse).toBeNull();
    expect(view.nodes.find((n) => n.id === f.acme.id)!.collapse).toBeNull();
  });
});

describe("edge grouping", () => {
  it("groups several relationships between the same pair, in either direction", () => {
    const a = person({ name: "A" });
    const b = person({ name: "B" });
    const r1 = rel(a, b, { type_id: "type-recommended", custom_label: null, created_at: "2026-01-01T00:00:01Z" });
    const r2 = rel(b, a, { type_id: "type-introduced_me_to", custom_label: null, created_at: "2026-01-01T00:00:02Z" });
    const r3 = rel(a, b, { type_id: "type-knows", custom_label: null, is_directed: false, created_at: "2026-01-01T00:00:03Z" });
    const view = computeView(buildGraph(workspace({ people: [a, b], relationships: [r3, r2, r1] })), full());
    expect(view.edges).toHaveLength(1);
    const edge = view.edges[0] as RelationshipEdge;
    expect(edge.id).toBe(pairKey(a.id, b.id));
    expect(edge.relationships.map((r) => r.id)).toEqual([r1.id, r2.id, r3.id]);
  });
});

describe("placement", () => {
  const overlaps = (p: Point, q: Point) => Math.abs(p.x - q.x) < NODE_WIDTH && Math.abs(p.y - q.y) < NODE_HEIGHT;
  const all = (saved: Map<string, Point>, placed: Map<string, Point>) => [...saved.values(), ...placed.values()];

  it("never returns or changes saved positions", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const saved = new Map<string, Point>([[f.anna.id, { x: 500, y: 500 }]]);
    const placed = placeNewNodes(graph, saved);
    expect(placed.has(f.anna.id)).toBe(false);
    expect(saved.get(f.anna.id)).toEqual({ x: 500, y: 500 });
    expect(placed.size).toBe(7);
  });

  it("places new entries near their placed neighbours", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const saved = new Map<string, Point>(
      [...graph.entries.keys()].filter((id) => id !== f.acme.id).map((id, i) => [id, { x: i * 1000, y: 0 }]),
    );
    saved.set(f.anna.id, { x: 5000, y: 5000 });
    const p = placeNewNodes(graph, saved).get(f.acme.id)!;
    expect(Math.hypot(p.x - 5000, p.y - 5000)).toBeLessThan(400);
  });

  it("avoids overlaps, including with saved positions", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const saved = new Map<string, Point>([[f.anna.id, { x: 0, y: 0 }], [f.lone.id, { x: 260, y: 0 }]]);
    const placed = placeNewNodes(graph, saved);
    const points = all(saved, placed);
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) expect(overlaps(points[i], points[j])).toBe(false);
    }
  });

  it("is deterministic regardless of input order", () => {
    const f = fixture();
    const a = placeNewNodes(buildGraph(f.data), new Map());
    const shuffled: WorkspaceData = {
      ...f.data,
      tasks: [...f.data.tasks].reverse(),
      people: [...f.data.people].reverse(),
      relationships: [...f.data.relationships].reverse(),
    };
    const b = placeNewNodes(buildGraph(shuffled), new Map());
    expect([...b].sort()).toEqual([...a].sort());
  });

  it("handles an empty graph and disconnected entries", () => {
    expect(placeNewNodes(buildGraph(workspace()), new Map()).size).toBe(0);
    const lonely = Array.from({ length: 14 }, (_, i) => company({ name: `C${i}`, created_at: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z` }));
    const placed = placeNewNodes(buildGraph(workspace({ companies: lonely })), new Map());
    expect(placed.size).toBe(14);
    const points = [...placed.values()];
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) expect(overlaps(points[i], points[j])).toBe(false);
    }
    // A grid, not a single line.
    expect(new Set(points.map((p) => p.y)).size).toBeGreaterThan(1);
  });

  it("starts a new group from its most-connected entry and fans branches outward", () => {
    const leaf = person({ name: "Leaf", created_at: "2026-01-01T00:00:00Z" });
    const hub = person({ name: "Hub", created_at: "2026-01-01T00:00:01Z" });
    const kids = Array.from({ length: 3 }, (_, i) => person({ name: `K${i}`, created_at: `2026-01-01T00:00:1${i}Z` }));
    const grandkid = person({ name: "G", created_at: "2026-01-01T00:00:20Z" });
    const relationships = [rel(leaf, hub), ...kids.map((k) => rel(hub, k)), rel(kids[0], grandkid)];
    const placed = placeNewNodes(buildGraph(workspace({ people: [leaf, hub, ...kids, grandkid], relationships })), new Map());
    expect(placed.get(hub.id)).toEqual({ x: 0, y: 0 });
    // The grandchild continues away from the hub (not back next to it).
    const k = placed.get(kids[0].id)!;
    const g = placed.get(grandkid.id)!;
    const away = (p: Point) => Math.hypot(p.x, p.y);
    expect(away(g)).toBeGreaterThan(away(k));
    // Neighbours leave room for a label between them.
    for (const p of placed.values()) {
      if (p.y === 0 && p.x !== 0) expect(Math.abs(p.x) - NODE_WIDTH).toBeGreaterThanOrEqual(160);
    }
  });

  it("places a large connected graph without overlaps in reasonable time", () => {
    const hub = person({ name: "Hub" });
    const people = Array.from({ length: 300 }, (_, i) => person({ name: `P${i}` }));
    const relationships = people.map((p) => rel(hub, p));
    const graph = buildGraph(workspace({ people: [hub, ...people], relationships }));
    const started = performance.now();
    const placed = placeNewNodes(graph, new Map());
    expect(performance.now() - started).toBeLessThan(2000);
    const points = [...placed.values()];
    const key = (p: Point) => `${Math.floor(p.x / 10)},${Math.floor(p.y / 10)}`;
    expect(new Set(points.map(key)).size).toBe(points.length);
    for (let i = 0; i < points.length; i += 7) {
      for (let j = 0; j < points.length; j++) if (i !== j) expect(overlaps(points[i], points[j])).toBe(false);
    }
  });
});

describe("edge routing", () => {
  const box = (x: number, y: number): Box => ({ x, y, width: NODE_WIDTH, height: NODE_HEIGHT });
  const intersects = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const labelBox = (p: { x: number; y: number }, w: number) => ({ x: p.x - w / 2, y: p.y - 11, width: w, height: 22 });

  it("connects facing sides with a curve", () => {
    expect(facingSides(box(0, 0), box(400, 30))).toEqual(["right", "left"]);
    expect(facingSides(box(400, 0), box(0, 0))).toEqual(["left", "right"]);
    expect(facingSides(box(0, 0), box(40, 300))).toEqual(["bottom", "top"]);
    const routes = routeEdges([{ id: "e", source: "a", target: "b", label: null }], new Map([["a", box(0, 0)], ["b", box(400, 0)]]));
    const route = routes.get("e")!;
    expect(route.from).toEqual({ x: NODE_WIDTH, y: NODE_HEIGHT / 2 });
    expect(route.to).toEqual({ x: 400, y: NODE_HEIGHT / 2 });
    expect(route.path).toMatch(/^M 200 28 C /);
  });

  it("spreads several edge ends on one side instead of joining them", () => {
    const boxes = new Map([["hub", box(0, 0)], ["b", box(0, 300)], ["c", box(300, 300)], ["d", box(-300, 300)]]);
    const routes = routeEdges(
      ["b", "c", "d"].map((t) => ({ id: t, source: "hub", target: t, label: null })),
      boxes,
    );
    const starts = ["d", "b", "c"].map((id) => routes.get(id)!);
    expect(starts.every((r) => r.fromSide === "bottom")).toBe(true);
    // Ordered along the side like their other ends: left, middle, right.
    expect(starts[0].from.x).toBeLessThan(starts[1].from.x);
    expect(starts[1].from.x).toBeLessThan(starts[2].from.x);
  });

  it("keeps labels off nodes (and their handles) and off each other", () => {
    const text = "Potential application";
    const full = { width: labelWidth(text), height: 22 };
    const compact = { width: labelWidth(text, COMPACT_LABEL_MAX_WIDTH), height: 22 };
    const check = (gapX: number) => {
      const step = NODE_WIDTH + gapX;
      const boxes = new Map([["a", box(0, 0)], ["b", box(step, 0)], ["c", box(0, 140)], ["d", box(step, 140)]]);
      const requests: RouteRequest[] = [["ab", "a", "b"], ["cd", "c", "d"], ["ad", "a", "d"], ["bc", "b", "c"]].map(
        ([id, source, target]) => ({ id, source, target, label: full, compactLabel: compact }),
      );
      const routes = routeEdges(requests, boxes);
      const spots = requests.map((q) => routes.get(q.id)!.label!);
      const labels = spots.filter((spot) => !spot.hidden).map((spot) => labelBox(spot, spot.compact ? compact.width : full.width));
      for (const label of labels) {
        for (const b of boxes.values()) {
          const padded = { x: b.x - NODE_PADDING, y: b.y - NODE_PADDING, width: b.width + 2 * NODE_PADDING, height: b.height + 2 * NODE_PADDING };
          expect(intersects(label, padded)).toBe(false);
        }
      }
      for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) expect(intersects(labels[i], labels[j])).toBe(false);
      return spots;
    };
    // Old, tight spacing: the horizontal labels become compact rather than covered.
    const tight = check(80);
    expect(tight[0].compact).toBe(true);
    // Spacing of the new layout: labels between side-by-side nodes are shown in full
    // (at the crossing of the two diagonals one of them may be compact).
    const spaced = check(180);
    expect(spaced[0].compact || spaced[1].compact).toBe(false);
    expect(spaced.filter((s) => s.compact)).toHaveLength(1);
  });

  it("avoids extra obstacles and falls back to a compact label when crowded", () => {
    const boxes = new Map([["a", box(0, 0)], ["b", box(400, 0)]]);
    const request: RouteRequest = { id: "e", source: "a", target: "b", label: { width: 120, height: 22 }, compactLabel: { width: 30, height: 22 } };
    const free = routeEdges([request], boxes).get("e")!.label!;
    expect(free).toMatchObject({ x: 300, y: 28, compact: false, hidden: false });
    // Block the whole gap except a small spot.
    const obstacles = [{ x: 208, y: -200, width: 70, height: 400 }, { x: 322, y: -200, width: 70, height: 400 }];
    const crowded = routeEdges([request], boxes, obstacles).get("e")!.label!;
    expect(crowded).toMatchObject({ compact: true, hidden: false });
    expect(intersects(labelBox(crowded, 30), obstacles[0])).toBe(false);
    // No room at all: hidden rather than drawn over something.
    const blocked = routeEdges([request], boxes, [{ x: 150, y: -400, width: 300, height: 800 }]).get("e")!.label!;
    expect(blocked.hidden).toBe(true);
  });

  it("is independent of edge order and skips edges with missing nodes", () => {
    const boxes = new Map([["a", box(0, 0)], ["b", box(400, 0)], ["c", box(400, 200)]]);
    const requests: RouteRequest[] = [
      { id: "ab", source: "a", target: "b", label: { width: 100, height: 22 } },
      { id: "ac", source: "a", target: "c", label: { width: 100, height: 22 } },
      { id: "ax", source: "a", target: "missing", label: { width: 100, height: 22 } },
    ];
    const one = routeEdges(requests, boxes);
    const two = routeEdges([...requests].reverse(), boxes);
    expect(one.has("ax")).toBe(false);
    expect([...two].sort()).toEqual([...one].sort());
  });
});

describe("search", () => {
  it("matches names (accent-insensitive), subtitles and tags; name prefixes first", () => {
    const f = fixture();
    const graph = buildGraph(f.data);
    const tags = new Map([["tag-ai", "Artificial intelligence"]]);
    expect(searchEntries(graph, "acs", tags)).toEqual([f.anna.id]);
    expect(searchEntries(graph, "cto", tags)).toEqual([f.anna.id]);
    expect(searchEntries(graph, "artificial", tags)).toEqual([f.acme.id]);
    expect(searchEntries(graph, "robot", tags)).toEqual([f.acme.id]);
    expect(searchEntries(graph, "  ", tags)).toEqual([]);
    const prefixFirst = buildGraph(workspace({ people: [person({ name: "Zed Anna" }), person({ name: "Annabel" })] }));
    expect(searchEntries(prefixFirst, "anna", new Map()).map((id) => prefixFirst.entries.get(id)!.name)).toEqual(["Annabel", "Zed Anna"]);
  });
});
