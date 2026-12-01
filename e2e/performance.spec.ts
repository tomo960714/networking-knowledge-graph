/**
 * Performance with synthetic networks of 100, 300 and 500 entries (opt-in:
 * `npm run test:e2e:perf`). Data goes into the TEST project only, is tracked
 * by id and removed after each size. Timings are measured in Chromium against
 * the production build and written to e2e/.perf/.
 *
 * These are observations, not pass/fail benchmarks; only gross regressions
 * (e.g. the graph not appearing within 20 s) fail.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { Tracker } from "./support/data";
import { expect, test } from "./support/fixtures";

// Second lock (the first: the project only exists with E2E_PERF=1, see playwright.config.ts).
test.skip(process.env.E2E_PERF !== "1", "Performance runs only via `npm run test:e2e:perf` (E2E_PERF=1).");

const SIZES = (process.env.E2E_PERF_SIZES ?? "100,300,500").split(",").map(Number);

/** Deterministic pseudo-random numbers (same dataset every run). */
function rng(seed: number) {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
}

async function seedNetwork(tracker: Tracker, size: number) {
  const rand = rng(size);
  const nTasks = Math.round(size * 0.2);
  const nCompanies = Math.round(size * 0.3);
  const nPeople = size - nTasks - nCompanies;
  const roots = await tracker.insertEntries("tasks", Array.from({ length: Math.ceil(nTasks / 2) }, (_, i) => ({ name: `Task ${i}` })));
  const subs = await tracker.insertEntries(
    "tasks",
    Array.from({ length: nTasks - roots.length }, (_, i) => ({ name: `Subtask ${i}`, parent_id: roots[i % roots.length].id })),
  );
  const companies = await tracker.insertEntries("companies", Array.from({ length: nCompanies }, (_, i) => ({ name: `Company ${i}`, interest_level: ["low", "medium", "high"][i % 3] })));
  const people = await tracker.insertEntries("people", Array.from({ length: nPeople }, (_, i) => ({ name: `Person ${i}`, contact_status: ["identified", "recommended", "contacted", "connected", "met"][i % 5] })));
  const tasks = [...roots, ...subs];
  const types = {
    works_at: await tracker.typeId("works_at"),
    has_expertise_in: await tracker.typeId("has_expertise_in"),
    potential_application: await tracker.typeId("potential_application"),
    knows: await tracker.typeId("knows"),
    recommended: await tracker.typeId("recommended"),
  };
  const pick = <T,>(list: T[]) => list[Math.floor(rand() * list.length)];
  const rels: Record<string, unknown>[] = [];
  const rel = (s: { id: string }, sk: string, t: { id: string }, tk: string, type: string, directed = true) =>
    rels.push({ source_id: s.id, source_kind: sk, target_id: t.id, target_kind: tk, type_id: type, is_directed: directed });
  for (const p of people) {
    rel(p, "person", pick(companies), "company", types.works_at);
    if (rand() < 0.6) rel(p, "person", pick(tasks), "task", types.has_expertise_in);
    const other = pick(people);
    if (other.id !== p.id) rel(p, "person", other, "person", rand() < 0.5 ? types.knows : types.recommended, false);
  }
  for (const t of tasks) if (rand() < 0.7) rel(t, "task", pick(companies), "company", types.potential_application);
  // Undirected types must be stored undirected; directed ones directed.
  for (const r of rels) r.is_directed = r.type_id !== types.knows;
  await tracker.insertDependent("relationships", rels);

  const notes: Record<string, unknown>[] = [];
  for (const p of people) {
    notes.push({ entity_id: p.id, entity_kind: "person", kind: "meeting", note_date: "2026-11-15", topics: "Synthetic topics\nMore", next_steps: "Follow up" });
    if (rand() < 0.5) notes.push({ entity_id: p.id, entity_kind: "person", kind: "note", body: "Synthetic note ".repeat(20) });
  }
  for (const c of companies) if (rand() < 0.5) notes.push({ entity_id: c.id, entity_kind: "company", kind: "note", body: "Company note ".repeat(20) });
  await tracker.insertDependent("notes", notes);
  return { people, companies, tasks, relationships: rels.length, notes: notes.length };
}

/** Milliseconds until `done` holds after `act`. */
async function time(act: () => Promise<unknown>, done: () => Promise<unknown>): Promise<number> {
  const start = Date.now();
  await act();
  await done();
  return Date.now() - start;
}

/** Frame intervals while dragging a node (rAF recorder in the page). */
async function dragFrames(page: Page, name: string) {
  const box = (await page.locator(".react-flow__node").filter({ hasText: name }).first().boundingBox())!;
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __rec: boolean };
    w.__frames = [];
    w.__rec = true;
    let last = performance.now();
    const loop = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (w.__rec) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 330, box.y + box.height / 2 + 200, { steps: 40 });
  await page.mouse.up();
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __rec: boolean };
    w.__rec = false;
    return w.__frames.slice(1);
  });
  const sorted = [...frames].sort((a, b) => a - b);
  return {
    frames: frames.length,
    avgMs: Math.round(frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length)),
    p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
    maxMs: Math.round(sorted.at(-1) ?? 0),
  };
}

test.describe.configure({ mode: "serial" });
const results: Record<string, unknown>[] = [];

for (const size of SIZES) {
  test(`network with ${size} entries`, async ({ page, tracker }) => {
    const local = new Tracker(tracker.db);
    try {
      const seeded = await seedNetwork(local, size);
      const nodes = page.locator(".react-flow__node");
      let documentBytes = 0;
      page.on("response", async (r) => {
        if (r.request().resourceType() === "document") documentBytes += (await r.body().catch(() => Buffer.alloc(0))).length;
      });

      // First visit: places and saves positions for every entry.
      const firstLoadMs = await time(() => page.goto("/network"), () => expect(nodes.first()).toBeVisible({ timeout: 20_000 }));
      await expect(page.getByLabel("Layout save state")).not.toContainText("Saving…", { timeout: 60_000 });
      const reloadMs = await time(() => page.reload(), () => expect(nodes.first()).toBeVisible({ timeout: 20_000 }));
      const renderedNodes = await nodes.count();

      const hub = seeded.people[0].name;
      const focusMs = await time(
        async () => { await nodes.filter({ hasText: hub }).first().click(); await page.getByRole("radio", { name: "Focused" }).click(); },
        () => expect(page.getByRole("radio", { name: "Depth 1" })).toBeVisible(),
      );
      const depthMs = await time(() => page.getByRole("radio", { name: "Depth 3" }).click(), () => expect(page.getByRole("radio", { name: "Depth 3" })).toHaveAttribute("aria-checked", "true"));
      const fullMs = await time(() => page.getByRole("radio", { name: "Full network" }).click(), () => expect(page.getByRole("radio", { name: "Full network" })).toHaveAttribute("aria-checked", "true"));
      const searchMs = await time(
        () => page.getByRole("combobox", { name: "Search the network" }).fill("Person 1"),
        () => expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible(),
      );
      await page.getByRole("combobox", { name: "Search the network" }).fill("");
      await page.getByRole("button", { name: /^Filters/ }).click();
      const filterMs = await time(() => page.getByLabel("Companies", { exact: true }).check(), () => expect(page.getByText(/Filtered \(strict\)/)).toBeVisible());
      await page.getByRole("button", { name: "Clear filters" }).click().catch(() => {});
      await page.keyboard.press("Escape");
      const collapseMs = await time(() => page.getByRole("button", { name: "Collapse all tasks" }).click(), () => expect(page.getByRole("button", { name: "Expand all tasks" })).toBeVisible());
      await page.getByRole("button", { name: "Expand all tasks" }).click();
      await page.getByRole("button", { name: "Fit to screen" }).click();
      const drag = await dragFrames(page, seeded.companies[0].name);

      const peopleMs = await time(() => page.goto("/people"), () => expect(page.getByRole("list", { name: "People" })).toBeVisible());

      const row = {
        size, relationships: seeded.relationships, notes: seeded.notes, renderedNodes,
        firstLoadMs, reloadMs, focusMs, depthMs, fullMs, searchMs, filterMs, collapseMs, peopleMs,
        drag, networkDocumentKB: Math.round(documentBytes / 1024),
      };
      results.push(row);
      console.log(JSON.stringify(row));
    } finally {
      await local.cleanup();
    }
  });
}

test.afterAll(() => {
  const dir = resolve(__dirname, ".perf");
  mkdirSync(dir, { recursive: true });
  // Never overwrite earlier results: one file per run (flag "wx" refuses an existing name).
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeFileSync(resolve(dir, `results-${stamp}.json`), JSON.stringify(results, null, 2), { flag: "wx" });
});
