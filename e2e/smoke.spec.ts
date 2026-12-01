/**
 * Offline smoke test (`npm run test:e2e:smoke`, E2E_SMOKE=1).
 *
 * - No Supabase project: the app is built against the built-in placeholder
 *   `https://offline-smoke.invalid`, which can never resolve.
 * - No records, no account, no stored session, no global setup/teardown.
 * - Test 1 opens no page: it asks the browser over DevTools
 *   (`SystemInfo.getInfo`) how it renders, and passes only on positive
 *   evidence of software rendering (e2e/support/gpu-status.ts). Missing or
 *   unexpected information fails it as "inconclusive".
 *   With maxFailures: 1 the app test then does not run.
 */
import { expect, test } from "@playwright/test";
import { classifyGpuInfo } from "./support/gpu-status";

test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] } });

test("Chromium runs without hardware GPU acceleration", async ({ browser }) => {
  const cdp = await browser.newBrowserCDPSession();
  let info: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    info = await Promise.race([
      cdp.send("SystemInfo.getInfo"),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("SystemInfo.getInfo: no answer within 15 s (inconclusive)")), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await cdp.detach().catch(() => {});
  }
  const result = classifyGpuInfo(info);
  // One compact line for the guard summary, plus the details in the report.
  console.log(`GPU check: ${result.verdict} | ${JSON.stringify(result.featureStatus)} | glRenderer=${result.glRenderer ?? "n/a"} | devices=${result.devices.join(", ") || "n/a"}`);
  await test.info().attach("gpu-status.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  expect(result.verdict, `GPU status: ${result.reasons.join("; ")}`).toBe("software");
});

test("a protected page redirects to the login page (signed out, offline)", async ({ page }) => {
  await page.goto("/tasks");
  await expect(page).toHaveURL(/\/login(\?|$)/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/tasks");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});
