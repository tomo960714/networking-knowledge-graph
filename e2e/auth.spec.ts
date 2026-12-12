/** Authentication: redirects, sign-in, persistence, sign-out. */
import { expect, test } from "@playwright/test";
import { loadE2EEnv } from "./support/env";

const PROTECTED = ["/dashboard", "/tasks", "/companies", "/people", "/network", "/people?selected=x&note=y", "/people/x/prepare", "/account", "/reauthenticated"];

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const path of PROTECTED) {
    test(`redirects ${path} to the login page`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login(\?|$)/);
      expect(new URL(page.url()).searchParams.get("next")).toBe(path);
      await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    });
  }

  test("rejects wrong credentials without revealing details", async ({ page }) => {
    const env = loadE2EEnv();
    await page.goto("/login");
    await page.getByLabel("Email").fill(env.email);
    await page.getByLabel("Password").fill("definitely-wrong-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("signs in, stays signed in after reload, returns to the requested page, signs out", async ({ page }) => {
    const env = loadE2EEnv();
    await page.goto("/companies");
    await page.getByLabel("Email").fill(env.email);
    await page.getByLabel("Password").fill(env.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/companies$/);
    await page.reload();
    await expect(page.getByRole("heading", { name: /Companies/ })).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/people");
    await expect(page).toHaveURL(/\/login/);
  });

  test("signing in without a requested page opens the dashboard", async ({ page }) => {
    const env = loadE2EEnv();
    await page.goto("/login");
    await page.getByLabel("Email").fill(env.email);
    await page.getByLabel("Password").fill(env.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
  });
});
