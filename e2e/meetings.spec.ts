/** Meeting workflows end to end (scenarios A–E). */
import type { Page } from "@playwright/test";
import { createEntry, expect, expectAllSaved, panel, test } from "./support/fixtures";

async function choose(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}

test("records a meeting, a recommended person from it, and navigates both ways", async ({ page, tracker }) => {
  const jane = await createEntry(page, tracker, "people", "Jane Mentor");
  const details = panel(page, "Person");

  // A. Record a meeting.
  await details.getByRole("tab", { name: /Notes/ }).click();
  await details.getByRole("button", { name: "Add meeting" }).click();
  const meeting = details.getByRole("listitem", { name: /^Meeting — / }).first();
  await meeting.getByLabel("Meeting date").fill("2026-11-15");
  await meeting.getByLabel("Topics discussed").fill("Open-source tooling\nUpcoming meetups");
  await meeting.getByLabel("Next steps").fill("Message John on LinkedIn");
  await expectAllSaved(page);

  // B. Recommendation from the meeting, creating the person inline.
  const johnName = tracker.name("John Smith");
  const card = details.getByRole("listitem", { name: "Meeting — 15 Nov 2026" });
  await card.getByRole("button", { name: "Add connection from this meeting" }).click();
  await expect(card.getByText(/Recording from the meeting/)).toContainText("15 Nov 2026 — Open-source tooling");
  await card.getByRole("combobox", { name: "Connect to" }).click();
  await page.getByPlaceholder("Search by name…").fill(johnName);
  await page.getByRole("option", { name: new RegExp(`New person “${johnName}”`) }).click();
  await choose(page, "Relationship", "Recommended");
  await expect(card.getByRole("combobox", { name: "Contact status" })).toHaveText("Recommended");
  await expect(card.getByRole("combobox", { name: "Originating meeting (optional)" })).toHaveText(/15 Nov 2026/);
  await card.getByRole("button", { name: "Add connection" }).click();
  const linked = card.getByRole("region", { name: "Connections from this meeting" });
  await expect(linked.getByRole("button", { name: johnName })).toBeVisible();
  const johnId = await tracker.trackByName("people", johnName);

  const { data: rel } = await tracker.db.from("relationships").select("id, source_id, target_id, source_note_id").eq("target_id", johnId).single();
  expect(rel).toMatchObject({ source_id: jane.id, target_id: johnId });
  expect(rel?.source_note_id).toBeTruthy();
  const { data: john } = await tracker.db.from("people").select("contact_status").eq("id", johnId).single();
  expect(john?.contact_status).toBe("recommended");

  // Meeting → linked entry.
  await linked.getByRole("button", { name: johnName }).click();
  await expect(page).toHaveURL(new RegExp(`selected=${johnId}`));

  // C. John: summary shows who recommended him; open the originating meeting.
  const johnPanel = panel(page, "Person");
  const summary = johnPanel.getByRole("region", { name: "Networking summary" });
  await expect(summary).toContainText("Recommended or introduced by");
  await summary.getByRole("button", { name: /Open meeting 15 Nov 2026/ }).click();
  await expect(page).toHaveURL(new RegExp(`selected=${jane.id}`));
  await expect(panel(page, "Person").getByRole("tab", { name: /Notes/ })).toHaveAttribute("aria-selected", "true");
  await expect(panel(page, "Person").getByRole("listitem", { name: "Meeting — 15 Nov 2026" }).getByLabel("Topics discussed")).toBeVisible();

  // Contact status change persists.
  await page.goto(`/people?selected=${johnId}`);
  await choose(page, "Contact status", "Contacted");
  await expectAllSaved(page);
  await page.reload();
  await expect(panel(page, "Person").getByRole("combobox", { name: "Contact status" })).toHaveText("Contacted");

  // E. Change, then remove the originating meeting (relationship kept).
  await page.goto(`/people?selected=${jane.id}`);
  await panel(page, "Person").getByRole("tab", { name: /Notes/ }).click();
  const meetings = panel(page, "Person").getByRole("listitem", { name: /^Meeting — / });
  await expect(meetings).toHaveCount(1);
  await panel(page, "Person").getByRole("button", { name: "Add meeting" }).click();
  // Wait for the new meeting: before it arrives, .first() would be the 15 Nov one.
  await expect(meetings).toHaveCount(2);
  const second = meetings.filter({ hasNotText: "Open-source tooling" });
  await expect(second).toHaveCount(1);
  await second.getByLabel("Meeting date").fill("2026-11-20");
  await second.getByLabel("Topics discussed").fill("Follow-up chat");
  await expectAllSaved(page);

  const connections = panel(page, "Person");
  await connections.getByRole("tab", { name: /Connections/ }).click();
  await connections.getByRole("button", { name: /Recommended/ }).first().click();
  await choose(page, "Originating meeting", /20 Nov 2026 — Follow-up chat/);
  await expectAllSaved(page);
  const moved = await tracker.db.from("relationships").select("source_note_id").eq("id", rel!.id).single();
  expect(moved.data?.source_note_id).not.toBe(rel?.source_note_id);

  await choose(page, "Originating meeting", "No meeting");
  await expectAllSaved(page);
  const cleared = await tracker.db.from("relationships").select("source_note_id, source_id, target_id").eq("id", rel!.id).single();
  expect(cleared.data).toEqual({ source_note_id: null, source_id: jane.id, target_id: johnId });
});
