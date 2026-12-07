// @vitest-environment jsdom
/** Custom option groups follow the ARIA radio-group keyboard pattern. */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { note, person, renderWithProviders, workspace } from "./helpers";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));
vi.mock("@/app/actions/details", () => ({ createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn() }));
vi.mock("@/app/actions/entries", () => ({ createEntry: vi.fn() }));
// The meeting card now offers the after-meeting workflow, which imports these server-only actions (unused here).
vi.mock("@/app/actions/follow-ups", () => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), findFollowUps: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));

const { NotesTab } = await import("@/components/notes/notes-tab");
const { CreateEntryDialog } = await import("@/components/entries/create-entry-dialog");

describe("radio groups", () => {
  it("arrow keys, Home and End move and select; only the selected option is tabbable", async () => {
    const ada = person({ name: "Ada" });
    const user = userEvent.setup();
    renderWithProviders(
      <NotesTab entity={{ id: ada.id, kind: "person" }} />,
      workspace({ people: [ada], notes: [note({ entity_id: ada.id, kind: "meeting" }), note({ entity_id: ada.id, body: "x" })] }),
    );
    const all = screen.getByRole("radio", { name: "All" });
    expect(all.tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: /Meetings/ }).tabIndex).toBe(-1);
    all.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: /Meetings/ }).getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: /Meetings/ }));
    await user.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Notes" }).getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{ArrowRight}"); // wraps around
    expect(screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked")).toBe("true");
  });

  it("works in the create dialog's kind choice", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <CreateEntryDialog kind="person" kindOptions={["task", "company", "person"]} open onOpenChange={() => {}} onCreated={() => {}} />,
      workspace(),
    );
    screen.getByRole("radio", { name: "Person" }).focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Company" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("heading", { name: "New company" })).toBeTruthy();
  });
});
