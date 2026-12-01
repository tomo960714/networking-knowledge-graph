/** Autosave in a real browser: persistence, rapid edits, navigation, offline + retry, expired session, sign-out protection. */
import { createEntry, expect, expectAllSaved, panel, test } from "./support/fixtures";
import { loadE2EEnv } from "./support/env";

test("saves after editing, keeps the latest of rapid edits, and survives a reload", async ({ page, tracker }) => {
  const p = await createEntry(page, tracker, "people", "Autosave");
  const field = panel(page, "Person").getByLabel("Job title");
  await field.pressSequentially("Data", { delay: 20 });
  await field.pressSequentially(" engineer", { delay: 5 });
  await field.press("End");
  await field.pressSequentially(" (lead)", { delay: 0 });
  await expectAllSaved(page);
  await page.reload();
  await expect(panel(page, "Person").getByLabel("Job title")).toHaveValue("Data engineer (lead)");
  const { data } = await tracker.db.from("people").select("job_title").eq("id", p.id).single();
  expect(data?.job_title).toBe("Data engineer (lead)");
});

test("switching section right after typing does not lose the edit", async ({ page, tracker }) => {
  const c = await createEntry(page, tracker, "companies", "Navigate");
  await panel(page, "Company").getByLabel("Industry").fill("Robotics");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "People" }).click();
  await expect(page).toHaveURL(/\/people/);
  await expect(page.getByText("Saving…")).toHaveCount(0, { timeout: 15_000 });
  const { data } = await tracker.db.from("companies").select("industry").eq("id", c.id).single();
  expect(data?.industry).toBe("Robotics");
});

test("offline: shows the failure, keeps the edit, protects sign-out, saves when back online", async ({ page, context, tracker }) => {
  const p = await createEntry(page, tracker, "people", "Offline");
  await context.setOffline(true);
  await panel(page, "Person").getByLabel("Job title").fill("Written offline");
  await expect(panel(page, "Person").getByText("Offline – not saved")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("navigation", { name: "Main" })).toContainText("1 unsaved – retry");

  // Sign-out does not silently discard it.
  await page.getByRole("button", { name: "Sign out" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Unsaved changes" });
  await expect(dialog).toContainText("offline");
  await dialog.getByRole("button", { name: "Stay signed in" }).click();
  await expect(page).not.toHaveURL(/\/login/);

  await context.setOffline(false);
  await expect(panel(page, "Person").getByText("Saved")).toBeVisible({ timeout: 15_000 });
  const { data } = await tracker.db.from("people").select("job_title").eq("id", p.id).single();
  expect(data?.job_title).toBe("Written offline");
});

test("expired session: the edit is kept, sign in again in a new tab, then it saves", async ({ page, context, tracker }) => {
  const env = loadE2EEnv();
  const p = await createEntry(page, tracker, "people", "Session");
  await context.clearCookies(); // the session is gone (as after signing out elsewhere)
  await panel(page, "Person").getByLabel("Job title").fill("Kept while signed out");
  const status = panel(page, "Person").getByText("Signed out – not saved");
  await expect(status).toBeVisible({ timeout: 15_000 });

  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    panel(page, "Person").getByRole("link", { name: /Sign in again \(new tab\)/ }).click(),
  ]);
  await tab.getByLabel("Email").fill(env.email);
  await tab.getByLabel("Password").fill(env.password);
  await tab.getByRole("button", { name: "Sign in" }).click();
  await expect(tab.getByRole("heading", { name: "You are signed in again" })).toBeVisible();
  await tab.close();

  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(panel(page, "Person").getByText("Saved")).toBeVisible({ timeout: 15_000 });
  const { data } = await tracker.db.from("people").select("job_title").eq("id", p.id).single();
  expect(data?.job_title).toBe("Kept while signed out");
});
