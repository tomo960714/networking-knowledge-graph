/**
 * Loading more than 1,000 rows. A fake PostgREST caps every response like the
 * hosted Data API ("Max rows", default 1000) and honours order/range/count,
 * so a single unpaged request would silently miss rows.
 */
import { describe, expect, it } from "vitest";
import { fetchAll, PAGE_SIZE, type DbClient } from "@/lib/db/client";
import { DataError } from "@/lib/db/errors";
import { listCompanies, listPeople, listTasks } from "@/lib/db/entries";
import { listAllMeetingNotes, listAllNotes, listNotesByEntityKind } from "@/lib/db/notes";
import { listNodePositions } from "@/lib/db/positions";
import { listRelationships, listRelationshipsForEntity } from "@/lib/db/relationships";
import { listEntityTags, listTags } from "@/lib/db/tags";
import { buildGraph } from "@/lib/graph/model";
import { placeNewNodes, type Point } from "@/lib/graph/layout";
import { company, note, person, relationship, task, workspace } from "../ui/helpers";

type Row = Record<string, unknown>;

/** Minimal PostgREST stand-in: select/eq/or/order/range/count with a row cap. */
function fakeDb(tables: Record<string, Row[]>, opts: { maxRows?: number; failOnRequest?: number; lieAboutCount?: boolean } = {}) {
  const maxRows = opts.maxRows ?? 1000;
  let requests = 0;
  const db = {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const orders: [string, boolean][] = [];
      let range: [number, number] | null = null;
      let counted = false;
      const q = {
        select(_cols: string, o?: { count?: string }) { counted = o?.count === "exact"; return q; },
        eq(col: string, v: unknown) { rows = rows.filter((r) => r[col] === v); return q; },
        or(filter: string) {
          const ids = [...filter.matchAll(/(\w+)\.eq\.([\w-]+)/g)].map((m) => [m[1], m[2]]);
          rows = rows.filter((r) => ids.some(([c, v]) => r[c] === v));
          return q;
        },
        order(col: string, o?: { ascending?: boolean }) { orders.push([col, o?.ascending !== false]); return q; },
        range(from: number, to: number) { range = [from, to]; return q; },
        then(resolve: (v: unknown) => void) {
          requests++;
          if (opts.failOnRequest === requests) {
            return resolve({ data: null, error: { code: "PGRST000", message: "boom", details: "", hint: "" }, count: null });
          }
          const sorted = [...rows].sort((a, b) => {
            for (const [col, asc] of orders) {
              const x = String(a[col]);
              const y = String(b[col]);
              if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
            }
            return 0;
          });
          const [from, to] = range ?? [0, sorted.length - 1];
          const data = sorted.slice(from, Math.min(to + 1, from + maxRows));
          const count = counted ? sorted.length + (opts.lieAboutCount ? 5 : 0) : null;
          resolve({ data, error: null, count });
        },
      };
      return q;
    },
  };
  return { db: db as unknown as DbClient, requests: () => requests };
}

const many = <T,>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const stamp = (i: number) => `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(6, "0")}Z`;

describe("loading more than 1,000 rows", () => {
  it("returns every relationship (2,500) in a stable order without duplicates", async () => {
    const rels = many(2500, (i) => relationship({ created_at: stamp(i % 7) }));
    const { db, requests } = fakeDb({ relationships: rels });
    const loaded = await listRelationships(db);
    expect(loaded).toHaveLength(2500);
    expect(new Set(loaded.map((r) => r.id)).size).toBe(2500);
    expect(requests()).toBe(3);
  });

  it("returns every note, meeting note and per-kind note (1,500+)", async () => {
    const notes = [
      ...many(1200, (i) => note({ entity_kind: "person", kind: i % 2 ? "meeting" : "note", note_date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}` })),
      ...many(400, () => note({ entity_kind: "company" })),
    ];
    const { db } = fakeDb({ notes });
    expect(await listAllNotes(db)).toHaveLength(1600);
    expect(await listNotesByEntityKind(db, "person")).toHaveLength(1200);
    expect(await listAllMeetingNotes(db)).toHaveLength(600);
  });

  it("returns every entry, tag, tag link and position", async () => {
    const { db } = fakeDb({
      tasks: many(1100, (i) => task({ name: `T${i}` })),
      companies: many(1001, (i) => company({ name: `C${i}` })),
      people: many(1500, (i) => person({ name: `P${i % 3}` })),
      tags: many(1050, (i) => ({ id: `tag-${String(i).padStart(5, "0")}`, name: `t${i}` })),
      entity_tags: many(2100, (i) => ({ entity_id: `e-${String(i).padStart(5, "0")}`, tag_id: "x" })),
      node_positions: many(1200, (i) => ({ entity_id: `n-${String(i).padStart(5, "0")}`, x: i, y: 0 })),
    });
    expect(await listTasks(db)).toHaveLength(1100);
    expect(await listCompanies(db)).toHaveLength(1001);
    expect(await listPeople(db)).toHaveLength(1500);
    expect(await listTags(db)).toHaveLength(1050);
    expect(await listEntityTags(db)).toHaveLength(2100);
    expect(await listNodePositions(db)).toHaveLength(1200);
  });

  it("filters before paging (relationships of one entry)", async () => {
    const ada = "00000000-0000-4000-8000-00000000ada0";
    const rels = [
      ...many(1300, () => relationship({ source_id: ada, target_id: "x" })),
      ...many(900, () => relationship({ source_id: "y", target_id: "z" })),
    ];
    const { db } = fakeDb({ relationships: rels });
    expect(await listRelationshipsForEntity(db, ada)).toHaveLength(1300);
  });

  it("works when the server's row cap is lower than the page size", async () => {
    const { db } = fakeDb({ relationships: many(1234, () => relationship()) }, { maxRows: 250 });
    expect(await listRelationships(db)).toHaveLength(1234);
  });

  it("never returns a partial list: a failing page or a short read throws", async () => {
    const rels = many(PAGE_SIZE + 10, () => relationship());
    await expect(listRelationships(fakeDb({ relationships: rels }, { failOnRequest: 2 }).db)).rejects.toBeInstanceOf(DataError);
    await expect(listRelationships(fakeDb({ relationships: rels }, { lieAboutCount: true }).db)).rejects.toThrow(
      "Could not load all records",
    );
    await expect(fetchAll(async () => ({ data: [], error: null, count: null }))).rejects.toBeInstanceOf(DataError);
  });

  it("with all 1,200 saved positions loaded, the graph places nothing new (positions preserved)", async () => {
    const people = many(1200, (i) => person({ name: `P${i}`, created_at: stamp(i) }));
    const relationships = many(1199, (i) => relationship({ source_id: people[i].id, target_id: people[i + 1].id }));
    const positions = people.map((p, i) => ({ entity_id: p.id, entity_kind: "person", x: (i % 40) * 300, y: Math.floor(i / 40) * 150 }));
    const { db } = fakeDb({ node_positions: positions });
    const loaded = await listNodePositions(db);
    const saved = new Map<string, Point>(loaded.map((r) => [r.entity_id, { x: r.x, y: r.y }]));
    const placed = placeNewNodes(buildGraph(workspace({ people, relationships })), saved);
    expect(placed.size).toBe(0);
  });
});
