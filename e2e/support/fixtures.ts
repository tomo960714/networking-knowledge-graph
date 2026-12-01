/**
 * Shared fixtures: `tracker` (one per worker) registers created records and
 * cleans them up — by id only — when the worker finishes, even after failures.
 */
import { test as base, expect, type Page } from "@playwright/test";
import { signedInClient, Tracker, type EntryTable } from "./data";

type WorkerFixtures = { tracker: Tracker };

export const test = base.extend<object, WorkerFixtures>({
  tracker: [
    async ({}, use) => {
      const db = await signedInClient();
      const tracker = new Tracker(db);
      try {
        await use(tracker);
      } finally {
        try {
          await tracker.cleanup();
        } finally {
          await db.auth.signOut({ scope: "local" }); // only this helper session; "global" would also end the browser's stored session
        }
      }
    },
    { scope: "worker" },
  ],
});

export { expect };

const SECTION = { tasks: "/tasks", companies: "/companies", people: "/people" } as const;
const KIND_WORD = { tasks: "task", companies: "company", people: "person" } as const;

/** The id of the entry selected in the URL (?selected=…). */
export function selectedId(page: Page): string {
  const id = new URL(page.url()).searchParams.get("selected");
  if (!id) throw new Error("No entry is selected");
  return id;
}

/** Creates an entry through the UI ("New …" dialog), tracks its id and returns it. */
export async function createEntry(page: Page, tracker: Tracker, table: EntryTable, label: string): Promise<{ id: string; name: string }> {
  const name = tracker.name(label);
  await page.goto(SECTION[table]);
  await page.getByRole("button", { name: `New ${KIND_WORD[table]}` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: /^Create( anyway)?$/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/selected=/);
  const id = tracker.track(table, selectedId(page), name);
  return { id, name };
}

/** Waits until every visible save indicator says "Saved" and none is pending. */
export async function expectAllSaved(page: Page): Promise<void> {
  await expect(page.getByText("Saving…")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("alert").filter({ hasText: /not saved|Save failed/ })).toHaveCount(0);
}

/** The details panel of the selected entry. */
export const panel = (page: Page, kind: "Task" | "Company" | "Person") => page.getByRole("region", { name: `${kind} details` });
