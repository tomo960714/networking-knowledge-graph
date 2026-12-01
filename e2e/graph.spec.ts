/** Network graph: load, select, Full/Focused + depth, search, filters, collapse, drag + reload, connect. */
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import type { Tracker } from "./support/data";

type Seed = Awaited<ReturnType<typeof seed>>;

/** A–B–C chain of people, an unconnected company, and a task with a subtask linked to A. */
async function seed(tracker: Tracker) {
  const [a, b, c] = await tracker.insertEntries("people", [{ name: "Ann" }, { name: "Ben" }, { name: "Cid" }]);
  const [lone] = await tracker.insertEntries("companies", [{ name: "Lone Co" }]);
  const [root] = await tracker.insertEntries("tasks", [{ name: "Root task" }]);
  const [sub] = await tracker.insertEntries("tasks", [{ name: "Sub task", parent_id: root.id }]);
  const knows = await tracker.typeId("knows");
  const expertise = await tracker.typeId("has_expertise_in");
  const person = (id: string) => ({ id, kind: "person" });
  const rel = (s: { id: string; kind: string }, t: { id: string; kind: string }, type_id: string, is_directed: boolean) => ({
    source_id: s.id, source_kind: s.kind, target_id: t.id, target_kind: t.kind, type_id, is_directed,
  });
  await tracker.insertDependent("relationships", [
    rel(person(a.id), person(b.id), knows, false),
    rel(person(b.id), person(c.id), knows, false),
    rel(person(a.id), { id: sub.id, kind: "task" }, expertise, true),
  ]);
  return { a, b, c, lone, root, sub };
}

const node = (page: Page, name: string) => page.locator(".react-flow__node").filter({ hasText: name });

async function openNetwork(page: Page, s: Seed) {
  await page.goto("/network");
  await expect(node(page, s.a.name)).toBeVisible();
  // First visit saves generated positions once.
  await expect(page.getByLabel("Layout save state")).not.toContainText("Saving…", { timeout: 15_000 });
}

test.describe.configure({ mode: "serial" });
let s: Seed;
test.beforeAll(async ({ tracker }) => {
  s = await seed(tracker);
});

test("loads every node and opens details on click and with the keyboard", async ({ page }) => {
  await openNetwork(page, s);
  for (const e of [s.a, s.b, s.c, s.lone, s.root, s.sub]) await expect(node(page, e.name)).toBeVisible();
  await node(page, s.lone.name).click();
  await expect(page.getByRole("region", { name: "Company details" })).toBeVisible();
  await page.getByRole("button", { name: "Close details" }).click();

  await node(page, s.b.name).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Person details" })).toBeVisible();
});

test("Focused view and depth change the visible nodes", async ({ page }) => {
  await openNetwork(page, s);
  await node(page, s.a.name).click();
  await page.getByRole("radio", { name: "Focused" }).click();
  await expect(node(page, s.b.name)).toBeVisible();
  await expect(node(page, s.c.name)).toHaveCount(0);
  await expect(node(page, s.lone.name)).toHaveCount(0);
  await page.getByRole("radio", { name: "Depth 2" }).click();
  await expect(node(page, s.c.name)).toBeVisible();
  await expect(node(page, s.lone.name)).toHaveCount(0);
  await page.getByRole("radio", { name: "Full network" }).click();
  await expect(node(page, s.lone.name)).toBeVisible();
});

test("search highlights matches; filters hide non-matching entries", async ({ page }) => {
  await openNetwork(page, s);
  await page.getByRole("combobox", { name: "Search the network" }).fill("Cid");
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(1);
  await expect(node(page, s.c.name).locator(".ring-yellow-400")).toHaveCount(1);
  await expect(node(page, s.a.name).locator(".opacity-35")).toHaveCount(1);
  await page.getByRole("combobox", { name: "Search the network" }).fill("");

  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Companies", { exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText(/Filtered \(strict\)/)).toBeVisible();
  await expect(node(page, s.lone.name)).toBeVisible();
  await expect(node(page, s.a.name)).toHaveCount(0);
});

test("collapses and expands a task hierarchy", async ({ page }) => {
  await openNetwork(page, s);
  await page.getByRole("button", { name: `Collapse ${s.root.name}` }).click();
  await expect(node(page, s.sub.name)).toHaveCount(0);
  await expect(node(page, s.root.name)).toContainText("1 hidden subtask · 1 hidden connection");
  await page.getByRole("button", { name: `Expand ${s.root.name}` }).click();
  await expect(node(page, s.sub.name)).toBeVisible();
});

test("dragging a node saves its position, which survives a reload", async ({ page, tracker }) => {
  await openNetwork(page, s);
  const before = await tracker.db.from("node_positions").select("x, y").eq("entity_id", s.lone.id).single();
  const box = (await node(page, s.lone.name).boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + box.height / 2 + 90, { steps: 12 });
  await page.mouse.up();
  const read = async () => (await tracker.db.from("node_positions").select("x, y").eq("entity_id", s.lone.id).single()).data;
  await expect.poll(read, { timeout: 15_000 }).not.toEqual(before.data);
  await expect(page.getByLabel("Layout save state")).toContainText("Saved");
  const after = { data: await read() };
  await page.reload();
  await expect(node(page, s.lone.name)).toHaveAttribute("style", new RegExp(`translate\\(${after.data!.x}px, ?${after.data!.y}px\\)`));
});

test("connecting two nodes by dragging opens the prefilled connection form", async ({ page }) => {
  await openNetwork(page, s);
  const from = node(page, s.c.name);
  await from.hover();
  const handle = from.locator(".react-flow__handle.source");
  const target = (await node(page, s.lone.name).boundingBox())!;
  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 15 });
  await page.mouse.up();
  const dialog = page.getByRole("dialog", { name: "New connection" });
  await expect(dialog).toContainText(s.c.name);
  await expect(dialog).toContainText(s.lone.name);
  await dialog.getByRole("button", { name: "Cancel" }).click(); // untouched: closes without asking
  await expect(dialog).toBeHidden();
});
