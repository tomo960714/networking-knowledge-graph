// @vitest-environment jsdom
/** Creation with duplicate warnings, deletion workflows, tags, notes and relationships. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUILTIN_TYPES, company, note, person, relationship, renderWithProviders, tag, task, workspace,
} from "./helpers";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));

const entries = {
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(),
  deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
};
const details = {
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(),
  updateRelationship: vi.fn(), deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(),
  deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
};
vi.mock("@/app/actions/entries", () => entries);
vi.mock("@/app/actions/details", () => details);
// The meeting card now offers the after-meeting workflow, which imports these server-only actions (unused here).
vi.mock("@/app/actions/follow-ups", () => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), findFollowUps: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));

const { CreateEntryDialog } = await import("@/components/entries/create-entry-dialog");
const { DeleteEntryDialog } = await import("@/components/entries/delete-entry-dialog");
const { TagInput } = await import("@/components/tags/tag-input");
const { NotesTab } = await import("@/components/notes/notes-tab");
const { ConnectionsTab } = await import("@/components/connections/connections-tab");

beforeEach(() => {
  for (const fn of [...Object.values(entries), ...Object.values(details)]) fn.mockReset();
  refresh.mockReset();
});

describe("creating entries", () => {
  it("needs only a name", async () => {
    const created = company({ name: "Globex" });
    entries.createEntry.mockResolvedValue({ ok: true, data: created });
    const onCreated = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<CreateEntryDialog kind="company" open onOpenChange={() => {}} onCreated={onCreated} />, workspace());
    await user.type(screen.getByLabelText("Name"), "Globex");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(entries.createEntry).toHaveBeenCalledWith("company", { name: "Globex" });
  });

  it("warns about a possible duplicate but still allows creating it", async () => {
    const existing = company({ name: "Acme Ltd" });
    entries.createEntry.mockResolvedValue({ ok: true, data: company({ name: "ACME Inc." }) });
    const user = userEvent.setup();
    renderWithProviders(
      <CreateEntryDialog kind="company" open onOpenChange={() => {}} onCreated={() => {}} />,
      workspace({ companies: [existing] }),
    );
    await user.type(screen.getByLabelText("Name"), "ACME Inc.");
    expect(screen.getByText("Possible duplicate")).toBeTruthy();
    expect(screen.getByText(/Acme Ltd/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Create anyway" }));
    await waitFor(() => expect(entries.createEntry).toHaveBeenCalledTimes(1));
  });

  it("keeps the typed name when the server cannot be reached", async () => {
    entries.createEntry.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    renderWithProviders(<CreateEntryDialog kind="person" open onOpenChange={() => {}} onCreated={() => {}} />, workspace());
    await user.type(screen.getByLabelText("Name"), "Grace Hopper");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(/Could not reach the server/);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Grace Hopper");
  });

  it("creates a subtask under the given parent", async () => {
    const parent = task({ name: "Data" });
    entries.createEntry.mockResolvedValue({ ok: true, data: task({ name: "ETL", parent_id: parent.id }) });
    const user = userEvent.setup();
    renderWithProviders(
      <CreateEntryDialog kind="task" parentId={parent.id} open onOpenChange={() => {}} onCreated={() => {}} />,
      workspace({ tasks: [parent] }),
    );
    expect(screen.getByText("New subtask of “Data”")).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), "ETL");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(entries.createEntry).toHaveBeenCalledWith("task", { name: "ETL", parent_id: parent.id }));
  });
});

describe("deleting entries", () => {
  const root = task({ name: "Root" });
  const child = task({ name: "Child", parent_id: root.id });
  const grandchild = task({ name: "Grandchild", parent_id: child.id });
  const leaf = task({ name: "Leaf" });
  const data = () => workspace({ tasks: [root, child, grandchild, leaf] });

  it("a task with subtasks offers Keep subtasks / Delete subtree / Cancel", async () => {
    const onOpenChange = vi.fn();
    renderWithProviders(<DeleteEntryDialog kind="task" id={root.id} open onOpenChange={onOpenChange} onDeleted={() => {}} />, data());
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Keep subtasks" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Delete subtree" })).toBeTruthy();
    expect(within(dialog).getByText(/2 in\s+total/)).toBeTruthy();
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(entries.deleteTaskKeepChildren).not.toHaveBeenCalled();
    expect(entries.deleteTaskSubtree).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Keep subtasks calls the reparenting delete", async () => {
    entries.deleteTaskKeepChildren.mockResolvedValue({ ok: true, data: null });
    const onDeleted = vi.fn();
    renderWithProviders(<DeleteEntryDialog kind="task" id={root.id} open onOpenChange={() => {}} onDeleted={onDeleted} />, data());
    await userEvent.setup().click(screen.getByRole("button", { name: "Keep subtasks" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(entries.deleteTaskKeepChildren).toHaveBeenCalledWith(root.id);
    expect(refresh).toHaveBeenCalled();
  });

  it("Delete subtree calls the subtree delete", async () => {
    entries.deleteTaskSubtree.mockResolvedValue({ ok: true, data: 3 });
    renderWithProviders(<DeleteEntryDialog kind="task" id={root.id} open onOpenChange={() => {}} onDeleted={() => {}} />, data());
    await userEvent.setup().click(screen.getByRole("button", { name: "Delete subtree" }));
    await waitFor(() => expect(entries.deleteTaskSubtree).toHaveBeenCalledWith(root.id));
  });

  it("a leaf task or other entry gets a simple confirmation", async () => {
    entries.deleteEntry.mockResolvedValue({ ok: true, data: null });
    renderWithProviders(<DeleteEntryDialog kind="task" id={leaf.id} open onOpenChange={() => {}} onDeleted={() => {}} />, data());
    expect(screen.queryByRole("button", { name: "Keep subtasks" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(entries.deleteEntry).toHaveBeenCalledWith("task", leaf.id));
  });

  it("shows the server's message if deletion is refused", async () => {
    entries.deleteEntry.mockResolvedValue({ ok: false, kind: "has_children", message: "This task has subtasks." });
    const onDeleted = vi.fn();
    renderWithProviders(<DeleteEntryDialog kind="task" id={leaf.id} open onOpenChange={() => {}} onDeleted={onDeleted} />, data());
    await userEvent.setup().click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText("This task has subtasks.");
    expect(onDeleted).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled(); // reload so the dialog can offer the right options
  });
});

describe("tags", () => {
  it("adds an existing tag, creates a new one, and removes a tag", async () => {
    const ada = person({ name: "Ada" });
    const fintech = tag({ name: "Fintech" });
    details.addTagToEntity.mockResolvedValue({ ok: true, data: null });
    details.createTag.mockResolvedValue({ ok: true, data: tag({ name: "Mentor" }) });
    details.removeTagFromEntity.mockResolvedValue({ ok: true, data: null });
    const user = userEvent.setup();
    renderWithProviders(<TagInput entity={{ id: ada.id, kind: "person" }} />, workspace({ people: [ada], tags: [fintech] }));

    await user.click(screen.getByRole("button", { name: "Add tag" }));
    await user.click(await screen.findByRole("option", { name: "Fintech" }));
    await screen.findByRole("button", { name: "Remove tag Fintech" });
    expect(details.addTagToEntity).toHaveBeenCalledWith({ id: ada.id, kind: "person" }, fintech.id);

    await user.click(screen.getByRole("button", { name: "Add tag" }));
    await user.type(screen.getByPlaceholderText("Search or create…"), "Mentor");
    await user.click(await screen.findByRole("option", { name: /Create “Mentor”/ }));
    await screen.findByRole("button", { name: "Remove tag Mentor" });
    expect(details.createTag).toHaveBeenCalledWith("Mentor");

    await user.click(screen.getByRole("button", { name: "Remove tag Fintech" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove tag Fintech" })).toBeNull());
    expect(details.removeTagFromEntity).toHaveBeenCalledWith(ada.id, fintech.id);
  });
});

describe("notes", () => {
  it("adds a note and a meeting note, and deletes a note after confirmation", async () => {
    const ada = person({ name: "Ada" });
    const existing = note({ entity_id: ada.id, body: "Met at meetup" });
    details.createNote.mockImplementation(async (input: { kind: "note" | "meeting" }) => ({
      ok: true, data: note({ entity_id: ada.id, kind: input.kind, note_date: "2026-02-02" }),
    }));
    details.deleteNote.mockResolvedValue({ ok: true, data: null });
    const user = userEvent.setup();
    renderWithProviders(<NotesTab entity={{ id: ada.id, kind: "person" }} />, workspace({ people: [ada], notes: [existing] }));

    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe("Met at meetup");
    await user.click(screen.getByRole("button", { name: "Add meeting" }));
    await screen.findByLabelText("Topics discussed");
    expect(details.createNote).toHaveBeenCalledWith(expect.objectContaining({ entity_id: ada.id, kind: "meeting" }));

    const card = screen.getByDisplayValue("Met at meetup").closest("li")!;
    await user.click(within(card).getByRole("button", { name: "Delete note" }));
    expect(details.deleteNote).not.toHaveBeenCalled(); // needs confirmation
    await user.click(within(card).getByRole("button", { name: "Delete note" }));
    await waitFor(() => expect(details.deleteNote).toHaveBeenCalledWith(existing.id));
  });

  it("does not offer meeting notes for companies", () => {
    const acme = company();
    renderWithProviders(<NotesTab entity={{ id: acme.id, kind: "company" }} />, workspace({ companies: [acme] }));
    expect(screen.queryByRole("button", { name: "Add meeting" })).toBeNull();
  });
});

describe("relationships", () => {
  it("connects a person to an existing company with the suggested type and direction", async () => {
    const ada = person({ name: "Ada" });
    const acme = company({ name: "Acme" });
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(<ConnectionsTab self={{ id: ada.id, kind: "person", name: "Ada" }} />, workspace({ people: [ada], companies: [acme] }));

    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.click(await screen.findByRole("option", { name: "Acme" }));
    expect(screen.getByText("Direction: Ada → Acme")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
    expect(details.createRelationship.mock.calls[0][0]).toMatchObject({
      source_id: ada.id, source_kind: "person", target_id: acme.id, target_kind: "company",
      type_id: BUILTIN_TYPES.find((t) => t.key === "works_at")!.id, confidence: "hypothesis",
    });
    await screen.findByText("Works at");
  });

  it("creates a missing entry while establishing the relationship", async () => {
    const ada = person({ name: "Ada" });
    const globex = company({ name: "Globex" });
    entries.createEntry.mockResolvedValue({ ok: true, data: globex });
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(<ConnectionsTab self={{ id: ada.id, kind: "person", name: "Ada" }} />, workspace({ people: [ada] }));

    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.type(screen.getByPlaceholderText("Search by name…"), "Globex");
    await user.click(await screen.findByRole("option", { name: /New company “Globex”/ }));
    // Created only together with the connection (cancelling creates nothing).
    expect(screen.getByText(/New company “Globex” will be created/)).toBeTruthy();
    expect(entries.createEntry).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await waitFor(() => expect(entries.createEntry).toHaveBeenCalledWith("company", { name: "Globex" }));
    await waitFor(() =>
      expect(details.createRelationship.mock.calls[0][0]).toMatchObject({ target_id: globex.id, target_kind: "company" }),
    );
  });

  it("groups multiple relationships with the same entry and shows direction", () => {
    const ada = person({ name: "Ada" });
    const bob = person({ name: "Bob" });
    const types = Object.fromEntries(BUILTIN_TYPES.map((t) => [t.key, t.id]));
    renderWithProviders(
      <ConnectionsTab self={{ id: ada.id, kind: "person", name: "Ada" }} />,
      workspace({
        people: [ada, bob],
        relationships: [
          relationship({ source_id: bob.id, target_id: ada.id, type_id: types.introduced_me_to, custom_label: null }),
          relationship({ source_id: ada.id, target_id: bob.id, type_id: types.knows, custom_label: null, is_directed: false }),
        ],
      }),
    );
    const group = screen.getByRole("link", { name: /Bob/ }).closest("li")!;
    expect(within(group).getByText("2")).toBeTruthy();
    expect(within(group).getByLabelText("Bob → Ada")).toBeTruthy();
    expect(within(group).getByLabelText("No direction")).toBeTruthy();
  });

  it("requires a label when no relationship type is chosen", async () => {
    const t = task({ name: "Analytics" });
    const acme = company({ name: "Acme" });
    const user = userEvent.setup();
    renderWithProviders(
      <ConnectionsTab self={{ id: t.id, kind: "task", name: "Analytics" }} />,
      workspace({ tasks: [t], companies: [acme], relationshipTypes: [] }),
    );
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.click(await screen.findByRole("option", { name: "Acme" }));
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await screen.findByText("Enter a label or choose a relationship type.");
    expect(details.createRelationship).not.toHaveBeenCalled();
  });
});
