/** Relationships: create, edit, delete, several per pair, invalid pairs, direction preserved. */
import type { Page } from "@playwright/test";
import { createEntry, expect, expectAllSaved, panel, test } from "./support/fixtures";

async function choose(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}

async function addConnection(page: Page, otherName: string, type: string, direction?: string) {
  const details = panel(page, "Person");
  await details.getByRole("tab", { name: /Connections/ }).click();
  await details.getByRole("button", { name: "Add connection" }).click();
  await details.getByRole("combobox", { name: "Connect to" }).click();
  await page.getByPlaceholder("Search by name…").fill(otherName);
  await page.getByRole("option", { name: otherName, exact: true }).click();
  await choose(page, "Relationship", type);
  if (direction) await choose(page, "Direction", direction);
  await details.getByRole("button", { name: "Add connection" }).click();
  await expect(details.getByRole("combobox", { name: "Connect to" })).toHaveCount(0);
}

test("creates, edits and deletes relationships; several per pair; direction preserved", async ({ page, tracker }) => {
  const jane = await createEntry(page, tracker, "people", "Jane");
  const john = await createEntry(page, tracker, "people", "John");
  await page.goto(`/people?selected=${jane.id}`);

  await addConnection(page, john.name, "Recommended", `${jane.name} → ${john.name}`);
  await addConnection(page, john.name, "Introduced me to", `${john.name} → ${jane.name}`);

  const { data: rels } = await tracker.db
    .from("relationships")
    .select("id, source_id, target_id, type_id, relationship_types(key)")
    .or(`source_id.eq.${jane.id},target_id.eq.${jane.id}`);
  const byKey = new Map((rels ?? []).map((r) => [(r.relationship_types as unknown as { key: string }).key, r]));
  expect(byKey.get("recommended")).toMatchObject({ source_id: jane.id, target_id: john.id });
  expect(byKey.get("introduced_me_to")).toMatchObject({ source_id: john.id, target_id: jane.id });

  // Both are listed under John, with their directions.
  const details = panel(page, "Person");
  const group = details.getByRole("listitem").filter({ hasText: john.name }).first();
  await expect(group.getByLabel(`${jane.name} → ${john.name}`)).toBeVisible();
  await expect(group.getByLabel(`${john.name} → ${jane.name}`)).toBeVisible();

  // Edit: description of the recommendation.
  await group.getByRole("button", { name: /Recommended/ }).click();
  await details.getByLabel("Description").fill("Met at the mentoring kickoff");
  await expectAllSaved(page);
  const rec = await tracker.db.from("relationships").select("description, source_id").eq("id", byKey.get("recommended")!.id).single();
  expect(rec.data).toEqual({ description: "Met at the mentoring kickoff", source_id: jane.id });

  // Delete the other one (with confirmation).
  await group.getByRole("button", { name: /Introduced me to/ }).click();
  await details.getByRole("button", { name: "Delete" }).last().click();
  await details.getByRole("button", { name: "Delete connection" }).click();
  await expect(group.getByLabel(`${john.name} → ${jane.name}`)).toHaveCount(0);
  const left = await tracker.db.from("relationships").select("id").or(`source_id.eq.${jane.id},target_id.eq.${jane.id}`);
  expect(left.data).toHaveLength(1);
});

test("does not offer task–task connections", async ({ page, tracker }) => {
  const a = await createEntry(page, tracker, "tasks", "Task A");
  const b = await createEntry(page, tracker, "tasks", "Task B");
  await page.goto(`/tasks?selected=${a.id}`);
  const details = panel(page, "Task");
  await details.getByRole("tab", { name: /Connections/ }).click();
  await details.getByRole("button", { name: "Add connection" }).click();
  await details.getByRole("combobox", { name: "Connect to" }).click();
  await page.getByPlaceholder("Search by name…").fill(b.name);
  await expect(page.getByRole("option", { name: b.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: /New task/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
});
