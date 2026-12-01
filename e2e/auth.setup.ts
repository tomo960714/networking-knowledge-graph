/** Signs in once through the login page and stores the session for the other tests. */
import { expect, test as setup } from "@playwright/test";
import { loadE2EEnv } from "./support/env";

const STATE = "e2e/.auth/state.json";

setup("sign in as the test account", async ({ page }) => {
  const env = loadE2EEnv();
  await page.goto("/login");
  await page.getByLabel("Email").fill(env.email);
  await page.getByLabel("Password").fill(env.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.context().storageState({ path: STATE });
});
