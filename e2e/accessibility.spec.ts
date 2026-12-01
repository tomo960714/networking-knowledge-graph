/** Automated accessibility (axe), keyboard use and responsive layouts. */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { loadE2EEnv } from "./support/env";

/** Serious/critical WCAG 2.1 A/AA violations fail the test; others are attached for review. */
async function audit(page: Page, name: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const blocking = result.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const summary = result.violations.map((v) => `${v.impact} ${v.id}: ${v.help} (${v.nodes.length})`);
  test.info().annotations.push({ type: `axe ${name}`, description: summary.join("; ") || "no violations" });
  // Include axe's own explanation (e.g. measured colours and contrast ratio) so failures are diagnosable.
  const describe = (n: (typeof blocking)[number]["nodes"][number]) =>
    `${n.target.join(" ")}${n.failureSummary ? ` — ${n.failureSummary.replace(/\s+/g, " ").slice(0, 300)}` : ""}`;
  expect(blocking.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map(describe).join(" | ")}`), `axe on ${name}`).toEqual([]);
}

test.describe("signed out", () => {
  test("axe: login page", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto("/login");
    await audit(page, "login");
    await context.close();
  });

  test("signs in with the keyboard only", async ({ browser }) => {
    const env = loadE2EEnv();
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").focus();
    await page.keyboard.type(env.email);
    await page.keyboard.press("Tab");
    await page.keyboard.type(env.password);
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/\/login/);
    await context.close();
  });

});

test.describe("signed in", () => {
  test.describe.configure({ mode: "serial" });
  let personId = "";
  test.beforeAll(async ({ tracker }) => {
    const [p] = await tracker.insertEntries("people", [{ name: "Accessible Person", job_title: "Mentor" }]);
    const [c] = await tracker.insertEntries("companies", [{ name: "Accessible Co" }]);
    personId = p.id;
    await tracker.insertDependent("relationships", [
      { source_id: p.id, source_kind: "person", target_id: c.id, target_kind: "company", type_id: await tracker.typeId("works_at"), is_directed: true },
    ]);
  });

  test.describe("axe", () => {
    for (const path of ["/tasks", "/companies", "/people"]) {
      test(`section ${path}`, async ({ page }) => {
        await page.goto(path);
        await audit(page, path);
      });
    }

    test("person details: overview, connections, notes", async ({ page }) => {
      await page.goto(`/people?selected=${personId}`);
      await audit(page, "person overview");
      await page.getByRole("tab", { name: /Connections/ }).click();
      await audit(page, "person connections");
      await page.getByRole("tab", { name: /Notes/ }).click();
      await audit(page, "person notes");
    });

    test("network", async ({ page }) => {
      await page.goto("/network");
      await expect(page.locator(".react-flow__node").first()).toBeVisible();
      await audit(page, "network");
    });
  });

  test.describe("keyboard", () => {
    test("create dialog: focus moves in, Escape closes, focus returns", async ({ page }) => {
      await page.goto("/people");
      const open = page.getByRole("button", { name: "New person" });
      await open.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog").getByLabel("Name")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(open).toBeFocused();
    });

    test("visible focus indicator on main navigation", async ({ page }) => {
      await page.goto("/people");
      const link = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tasks" });
      await link.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const outline = await link.evaluate((el) => {
        const s = getComputedStyle(el);
        return { outline: s.outlineStyle !== "none" && s.outlineWidth !== "0px", shadow: s.boxShadow !== "none" };
      });
      expect(outline.outline || outline.shadow).toBe(true);
    });
  });

  const VIEWPORTS = [
    { name: "desktop", width: 1440, height: 900 },
    { name: "laptop", width: 1280, height: 800 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "mobile", width: 375, height: 740 },
  ];

  test.describe("responsive", () => {
    for (const vp of VIEWPORTS) {
      test(`${vp.name} ${vp.width}×${vp.height}: sections, details and network stay usable`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto("/people");
        const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(await overflow()).toBeLessThanOrEqual(1);
        await expect(page.getByRole("button", { name: "New person" })).toBeInViewport();
        await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Network" })).toBeVisible();

        await page.getByRole("list", { name: "People" }).getByText("Accessible Person").click();
        await expect(page.getByRole("region", { name: "Person details" }).getByLabel("Name")).toBeInViewport();
        await page.screenshot({ path: test.info().outputPath(`${vp.name}-people.png`) });

        await page.goto("/network");
        await expect(page.getByRole("combobox", { name: "Search the network" })).toBeInViewport();
        await expect(page.locator(".react-flow__node").first()).toBeVisible();
        expect(await overflow()).toBeLessThanOrEqual(1);
        await page.screenshot({ path: test.info().outputPath(`${vp.name}-network.png`) });
      });
    }
  });
});
