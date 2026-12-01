/** Entry management: create, edit (persisted), subtasks, navigation, duplicates, cancel, delete. */
import { createEntry, expect, expectAllSaved, panel, selectedId, test } from "./support/fixtures";

test("creates and edits a task, a company and a person; edits survive a reload", async ({ page, tracker }) => {
  const t = await createEntry(page, tracker, "tasks", "Data engineering");
  await panel(page, "Task").getByLabel("Description").fill("Pipelines and warehousing");
  await expectAllSaved(page);

  const c = await createEntry(page, tracker, "companies", "Acme");
  await panel(page, "Company").getByLabel("Industry").fill("Fintech");
  await expectAllSaved(page);

  const p = await createEntry(page, tracker, "people", "Jane Doe");
  await panel(page, "Person").getByLabel("Job title").fill("Mentor");
  await expectAllSaved(page);

  await page.goto(`/tasks?selected=${t.id}`);
  await expect(panel(page, "Task").getByLabel("Description")).toHaveValue("Pipelines and warehousing");
  await page.goto(`/companies?selected=${c.id}`);
  await expect(panel(page, "Company").getByLabel("Industry")).toHaveValue("Fintech");
  await page.goto(`/people?selected=${p.id}`);
  await expect(panel(page, "Person").getByLabel("Job title")).toHaveValue("Mentor");
});

test("creates a subtask and navigates between entries", async ({ page, tracker }) => {
  const parent = await createEntry(page, tracker, "tasks", "Analytics");
  await panel(page, "Task").getByRole("button", { name: "Add subtask" }).click();
  const dialog = page.getByRole("dialog", { name: /New subtask of/ });
  const childName = tracker.name("Forecasting");
  await dialog.getByLabel("Name").fill(childName);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const childId = tracker.track("tasks", selectedId(page), childName);
  expect(childId).not.toBe(parent.id);

  const { data } = await tracker.db.from("tasks").select("parent_id").eq("id", childId).single();
  expect(data?.parent_id).toBe(parent.id);

  // Navigate via the list.
  await page.getByRole("tree", { name: "Tasks" }).getByText(parent.name).click();
  await expect(page).toHaveURL(new RegExp(`selected=${parent.id}`));
  await expect(panel(page, "Task").getByLabel("Name")).toHaveValue(parent.name);
});

test("warns about duplicates; a cancelled creation creates nothing", async ({ page, tracker }) => {
  const acme = await createEntry(page, tracker, "companies", "Duplicate Co");
  await page.getByRole("button", { name: "New company" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(acme.name);
  await expect(dialog.getByText("Possible duplicate")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // Typed input: confirm before discarding.
  await page.getByRole("alertdialog", { name: /Discard the new company/ }).getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toBeHidden();
  const { data } = await tracker.db.from("companies").select("id").eq("name", acme.name);
  expect(data).toHaveLength(1);
});

test("deleting requires confirmation", async ({ page, tracker }) => {
  const p = await createEntry(page, tracker, "people", "To delete");
  await panel(page, "Person").getByRole("button", { name: "Delete person" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("This also removes its 0 connections");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  expect((await tracker.db.from("people").select("id").eq("id", p.id)).data).toHaveLength(1);

  await panel(page, "Person").getByRole("button", { name: "Delete person" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("list", { name: "People" }).getByText(p.name)).toHaveCount(0);
  await expect
    .poll(async () => {
      const { data } = await tracker.db.from("people").select("id, created_at, updated_at").eq("id", p.id);
      return data?.length ? JSON.stringify(data) : 0;
    }, { timeout: 5_000 })
    .toBe(0);
});
