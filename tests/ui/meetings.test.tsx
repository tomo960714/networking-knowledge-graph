// @vitest-environment jsdom
/**
 * Meetings, originating meetings of relationships, navigation
 * between them, the networking summary and contact status.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_TYPES, company, note, person, relationship, renderWithProviders, workspace } from "./helpers";

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => searchParams,
  usePathname: () => "/people",
}));
const entries = {
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
};
const details = {
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(),
  updateRelationship: vi.fn(), deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(),
  deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
};
vi.mock("@/app/actions/entries", () => entries);
// The details panel now includes follow-ups; their actions are not used here.
vi.mock("@/app/actions/follow-ups", () => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
vi.mock("@/app/actions/details", () => details);

const { ConnectionsTab } = await import("@/components/connections/connections-tab");
const { NotesTab } = await import("@/components/notes/notes-tab");
const { DetailsPanel } = await import("@/components/entries/details-panel");
const { EntryNavigationProvider } = await import("@/components/workspace/entry-navigation");

const typeId = (key: string) => BUILTIN_TYPES.find((t) => t.key === key)!.id;
const navigation = { openEntry: vi.fn(), openMeeting: vi.fn() };

function scenario() {
  const jane = person({ name: "Jane Doe", is_networking_contact: true });
  const john = person({ name: "John Smith" });
  const acme = company({ name: "Acme" });
  const meeting = note({
    entity_id: jane.id, kind: "meeting", note_date: "2026-11-15",
    topics: "Open-source tooling\nUpcoming meetups", recommendations: "Contact John Smith", next_steps: "Message John on LinkedIn",
  });
  const older = note({ entity_id: jane.id, kind: "meeting", note_date: "2026-10-01", topics: "First chat" });
  const plain = note({ entity_id: jane.id, kind: "note", note_date: "2026-11-20", body: "Ordinary note" });
  const johns = note({ entity_id: john.id, kind: "meeting", note_date: "2026-11-25", topics: "Coffee with John" });
  return { jane, john, acme, meeting, older, plain, johns };
}

beforeEach(() => {
  for (const fn of [...Object.values(entries), ...Object.values(details), ...Object.values(navigation)]) fn.mockReset();
  searchParams = new URLSearchParams();
});

async function chooseOption(user: ReturnType<typeof userEvent.setup>, combobox: HTMLElement, name: string | RegExp) {
  await user.click(combobox);
  await user.click(await screen.findByRole("option", { name }));
}

describe("originating meeting in the relationship form", () => {
  it("offers only the source person's meetings and links the chosen one (Jane → John)", async () => {
    const s = scenario();
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(
      <ConnectionsTab self={{ id: s.jane.id, kind: "person", name: "Jane Doe" }} />,
      workspace({ people: [s.jane, s.john], notes: [s.meeting, s.older, s.plain, s.johns] }),
    );
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Connect to" }), "John Smith");
    await chooseOption(user, screen.getByRole("combobox", { name: "Relationship" }), "Recommended");
    expect(screen.getByText("Jane Doe recommended John Smith to you.")).toBeTruthy();

    await user.click(screen.getByRole("combobox", { name: "Originating meeting (optional)" }));
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(names).toEqual(["No meeting", "15 Nov 2026 — Open-source tooling", "1 Oct 2026 — First chat"]);
    await user.click(screen.getByRole("option", { name: "15 Nov 2026 — Open-source tooling" }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Confidence" }), "Confirmed");
    await user.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
    expect(details.createRelationship.mock.calls[0][0]).toMatchObject({
      source_id: s.jane.id, target_id: s.john.id, type_id: typeId("recommended"), confidence: "confirmed", source_note_id: s.meeting.id,
    });
  });

  it("drops a meeting that no longer belongs to the source when the direction is reversed", async () => {
    const s = scenario();
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(
      <ConnectionsTab self={{ id: s.jane.id, kind: "person", name: "Jane Doe" }} />,
      workspace({ people: [s.jane, s.john], notes: [s.meeting, s.johns] }),
    );
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Connect to" }), "John Smith");
    await chooseOption(user, screen.getByRole("combobox", { name: "Relationship" }), "Recommended");
    await chooseOption(user, screen.getByRole("combobox", { name: "Originating meeting (optional)" }), /15 Nov 2026/);
    await chooseOption(user, screen.getByRole("combobox", { name: "Direction" }), "John Smith → Jane Doe");
    expect(screen.getByRole("status").textContent).toMatch(/is not a meeting with John Smith, so it will not be linked/);
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
    expect(details.createRelationship.mock.calls[0][0]).toMatchObject({ source_id: s.john.id, target_id: s.jane.id, source_note_id: null });
  });

  it("explains that a company source cannot reference a meeting", async () => {
    const s = scenario();
    const user = userEvent.setup();
    renderWithProviders(
      <ConnectionsTab self={{ id: s.acme.id, kind: "company", name: "Acme" }} />,
      workspace({ people: [s.jane], companies: [s.acme], notes: [s.meeting] }),
    );
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Connect to" }), "Jane Doe");
    // Works at: Jane → Acme, so the source is a person and her meetings are offered.
    expect(screen.getByRole("combobox", { name: "Originating meeting (optional)" })).toBeTruthy();
    await chooseOption(user, screen.getByRole("combobox", { name: "Relationship" }), "Custom label only");
    await chooseOption(user, screen.getByRole("combobox", { name: "Direction" }), "Acme → Jane Doe");
    expect(screen.getByText(/only relationships that start from a person can reference a meeting/)).toBeTruthy();
  });
});

describe("recording from a meeting", () => {
  it("preselects the meeting, creates a missing person as Recommended, and keeps Jane as source", async () => {
    const s = scenario();
    const created = person({ name: "Mary Major", contact_status: "recommended" });
    entries.createEntry.mockResolvedValue({ ok: true, data: created });
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(<NotesTab entity={{ id: s.jane.id, kind: "person" }} />, workspace({ people: [s.jane, s.john], notes: [s.meeting] }));

    await user.click(screen.getByRole("button", { name: "Add connection from this meeting" }));
    expect(screen.getByText(/Recording from the meeting/).textContent).toContain("15 Nov 2026 — Open-source tooling");
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.type(screen.getByPlaceholderText("Search by name…"), "Mary Major");
    await user.click(await screen.findByRole("option", { name: /New person “Mary Major”/ }));
    expect(entries.createEntry).not.toHaveBeenCalled();
    await chooseOption(user, screen.getByRole("combobox", { name: "Relationship" }), "Recommended");
    expect(screen.getByRole("combobox", { name: "Contact status" }).textContent).toBe("Recommended");
    expect(screen.getByRole("combobox", { name: "Originating meeting (optional)" }).textContent).toBe(
      "15 Nov 2026 — Open-source tooling",
    );
    await user.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
    expect(entries.createEntry).toHaveBeenCalledWith("person", { name: "Mary Major", contact_status: "recommended" });
    expect(details.createRelationship.mock.calls[0][0]).toMatchObject({
      source_id: s.jane.id, target_id: created.id, type_id: typeId("recommended"), source_note_id: s.meeting.id,
    });
  });

  it("lets me override the new person's status and warns about duplicates", async () => {
    const s = scenario();
    const created = person({ name: "John Smith" });
    entries.createEntry.mockResolvedValue({ ok: true, data: created });
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(<NotesTab entity={{ id: s.jane.id, kind: "person" }} />, workspace({ people: [s.jane, s.john], notes: [s.meeting] }));

    await user.click(screen.getByRole("button", { name: "Add connection from this meeting" }));
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.type(screen.getByPlaceholderText("Search by name…"), "john smith");
    await user.click(await screen.findByRole("option", { name: /New person “john smith”/ }));
    expect(screen.getByRole("status").textContent).toMatch(/Possible duplicate: John Smith/);
    await chooseOption(user, screen.getByRole("combobox", { name: "Contact status" }), "Contacted");
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await waitFor(() => expect(entries.createEntry).toHaveBeenCalledWith("person", { name: "john smith", contact_status: "contacted" }));
  });

  it("does not create the person twice when the relationship fails and is retried", async () => {
    const s = scenario();
    const created = person({ name: "Mary Major" });
    entries.createEntry.mockResolvedValue({ ok: true, data: created });
    details.createRelationship
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    const user = userEvent.setup();
    renderWithProviders(<NotesTab entity={{ id: s.jane.id, kind: "person" }} />, workspace({ people: [s.jane], notes: [s.meeting] }));
    await user.click(screen.getByRole("button", { name: "Add connection from this meeting" }));
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.type(screen.getByPlaceholderText("Search by name…"), "Mary Major");
    await user.click(await screen.findByRole("option", { name: /New person “Mary Major”/ }));
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await screen.findByText(/Could not reach the server/);
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(2));
    expect(entries.createEntry).toHaveBeenCalledTimes(1);
    expect(details.createRelationship.mock.calls[1][0]).toMatchObject({ target_id: created.id, source_note_id: s.meeting.id });
  });
});

describe("meetings and relationships link to each other", () => {
  it("a meeting lists the relationships recorded from it and opens the related entry", async () => {
    const s = scenario();
    const rec = relationship({ source_id: s.jane.id, target_id: s.john.id, type_id: typeId("recommended"), custom_label: null, source_note_id: s.meeting.id });
    const user = userEvent.setup();
    renderWithProviders(
      <EntryNavigationProvider value={navigation}>
        <NotesTab entity={{ id: s.jane.id, kind: "person" }} />
      </EntryNavigationProvider>,
      workspace({ people: [s.jane, s.john], notes: [s.meeting, s.older, s.plain], relationships: [rec] }),
    );
    // Meetings are distinguishable and can be shown on their own.
    await user.click(screen.getByRole("radio", { name: "Meetings (2)" }));
    expect(screen.queryByText("Ordinary note")).toBeNull();
    const card = screen.getByRole("listitem", { name: "Meeting — 15 Nov 2026" });
    await user.click(within(card).getByRole("button", { expanded: false }));
    const section = within(card).getByRole("region", { name: "Connections from this meeting" });
    expect(section.textContent).toContain("Recommended");
    await user.click(within(section).getByRole("button", { name: /John Smith/ }));
    expect(navigation.openEntry).toHaveBeenCalledWith(s.john.id);
  });

  it("a relationship shows its meeting, opens it, and its meeting can be changed and cleared", async () => {
    const s = scenario();
    const rec = relationship({ source_id: s.jane.id, target_id: s.john.id, type_id: typeId("recommended"), custom_label: null, source_note_id: s.meeting.id });
    details.updateRelationship.mockImplementation(async (_c: object, patch: object) => ({ ok: true, data: { ...rec, ...patch } }));
    const user = userEvent.setup();
    renderWithProviders(
      <EntryNavigationProvider value={navigation}>
        <ConnectionsTab self={{ id: s.john.id, kind: "person", name: "John Smith" }} onOpenEntry={navigation.openEntry} />
      </EntryNavigationProvider>,
      workspace({ people: [s.jane, s.john], notes: [s.meeting, s.older, s.johns], relationships: [rec] }),
    );
    expect(screen.getByText("From meeting with Jane Doe:")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open meeting 15 Nov 2026 — Open-source tooling with Jane Doe" }));
    expect(navigation.openMeeting).toHaveBeenCalledWith(s.jane.id, s.meeting.id);

    await user.click(screen.getByRole("button", { name: /Recommended/, expanded: false }));
    const select = screen.getByRole("combobox", { name: "Originating meeting" });
    await user.click(select);
    // John's own meeting is not offered: the meeting must be Jane's (the source).
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "No meeting", "15 Nov 2026 — Open-source tooling", "1 Oct 2026 — First chat",
    ]);
    await user.click(screen.getByRole("option", { name: "1 Oct 2026 — First chat" }));
    await waitFor(() => expect(details.updateRelationship).toHaveBeenCalledWith(expect.objectContaining({ id: rec.id }), { source_note_id: s.older.id }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Originating meeting" }), "No meeting");
    await waitFor(() => expect(details.updateRelationship).toHaveBeenLastCalledWith(expect.objectContaining({ id: rec.id }), { source_note_id: null }));
  });

  it("keeps the chosen meeting and offers Retry when saving the change fails", async () => {
    const s = scenario();
    const rec = relationship({ source_id: s.jane.id, target_id: s.john.id, type_id: typeId("recommended"), custom_label: null });
    details.updateRelationship
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementation(async (_c: object, patch: object) => ({ ok: true, data: { ...rec, ...patch } }));
    const user = userEvent.setup();
    renderWithProviders(
      <ConnectionsTab self={{ id: s.jane.id, kind: "person", name: "Jane Doe" }} />,
      workspace({ people: [s.jane, s.john], notes: [s.meeting], relationships: [rec] }),
    );
    await user.click(screen.getByRole("button", { name: /Recommended/, expanded: false }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Originating meeting" }), /15 Nov 2026/);
    await user.click(await screen.findByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(details.updateRelationship).toHaveBeenCalledTimes(2));
    expect(details.updateRelationship.mock.calls[1][1]).toEqual({ source_note_id: s.meeting.id });
    await screen.findByText("Saved");
  });

  it("following a link to a meeting opens the Notes tab with that meeting expanded", async () => {
    const s = scenario();
    searchParams = new URLSearchParams({ selected: s.jane.id, note: s.older.id });
    renderWithProviders(
      <DetailsPanel kind="person" row={s.jane} onClose={() => {}} onSelect={() => {}} />,
      workspace({ people: [s.jane], notes: [s.meeting, s.older] }),
    );
    expect(screen.getByRole("tab", { name: /Notes/ }).getAttribute("aria-selected")).toBe("true");
    const card = screen.getByRole("listitem", { name: "Meeting — 1 Oct 2026" });
    expect((within(card).getByLabelText("Topics discussed") as HTMLTextAreaElement).value).toBe("First chat");
  });
});

describe("follow-up", () => {
  it("shows who recommended a person, from which meeting, and the latest next steps", async () => {
    const s = scenario();
    const rec = relationship({ source_id: s.jane.id, target_id: s.john.id, type_id: typeId("recommended"), custom_label: null, source_note_id: s.meeting.id });
    const user = userEvent.setup();
    const data = workspace({ people: [s.jane, s.john], notes: [s.meeting, s.older], relationships: [rec] });
    const { unmount } = renderWithProviders(
      <EntryNavigationProvider value={navigation}>
        <DetailsPanel kind="person" row={s.john} onClose={() => {}} onSelect={() => {}} />
      </EntryNavigationProvider>,
      data,
    );
    const summary = screen.getByRole("region", { name: "Networking summary" });
    expect(within(summary).getByText("Recommended or introduced by")).toBeTruthy();
    await user.click(within(summary).getByRole("button", { name: /Open meeting 15 Nov 2026/ }));
    expect(navigation.openMeeting).toHaveBeenCalledWith(s.jane.id, s.meeting.id);
    unmount();

    renderWithProviders(
      <EntryNavigationProvider value={navigation}>
        <DetailsPanel kind="person" row={s.jane} onClose={() => {}} onSelect={() => {}} />
      </EntryNavigationProvider>,
      data,
    );
    const janes = screen.getByRole("region", { name: "Networking summary" });
    expect(within(janes).getByText("Recommended or introduced by them")).toBeTruthy();
    expect(within(janes).getByText("Message John on LinkedIn")).toBeTruthy();
    await user.click(within(janes).getByRole("button", { name: /John Smith/ }));
    expect(navigation.openEntry).toHaveBeenCalledWith(s.john.id);
  });

  it("changes the contact status from the panel header (from any tab)", async () => {
    const s = scenario();
    entries.updateEntry.mockImplementation(async (_k: string, _id: string, patch: object) => ({ ok: true, data: { ...s.john, ...patch } }));
    const user = userEvent.setup();
    renderWithProviders(<DetailsPanel kind="person" row={s.john} onClose={() => {}} onSelect={() => {}} />, workspace({ people: [s.john] }));
    await user.click(screen.getByRole("tab", { name: /Notes/ }));
    await chooseOption(user, screen.getByRole("combobox", { name: "Contact status" }), "Contacted");
    await waitFor(() => expect(entries.updateEntry).toHaveBeenCalledWith("person", s.john.id, { contact_status: "contacted" }));
  });
});

// The same DetailsPanel → PersonOverview is shown in People (entry-section) and in Network (network-view).
describe("networking summary with future-dated meetings (C1)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 7, 12, 0, 0)); // local 7 Dec 2026
  });
  afterEach(() => vi.useRealTimers());

  const panel = (row: ReturnType<typeof person>, data: ReturnType<typeof workspace>) =>
    renderWithProviders(
      <EntryNavigationProvider value={navigation}>
        <DetailsPanel kind="person" row={row} onClose={() => {}} onSelect={() => {}} />
      </EntryNavigationProvider>,
      data,
    );

  it("shows the latest past meeting and its next steps, not a later future meeting", () => {
    const s = scenario();
    const future = note({ entity_id: s.jane.id, kind: "meeting", note_date: "2026-12-20", topics: "Planned demo", next_steps: "Future step" });
    panel(s.jane, workspace({ people: [s.jane, s.john], notes: [s.meeting, s.older, future] }));
    const summary = screen.getByRole("region", { name: "Networking summary" });
    expect(within(summary).getByText("Most recent meeting")).toBeTruthy();
    expect(within(summary).getByRole("button", { name: /15 Nov 2026/ })).toBeTruthy();
    expect(within(summary).getByText("Message John on LinkedIn")).toBeTruthy();
    expect(within(summary).queryByText(/Planned demo/)).toBeNull();
    expect(within(summary).queryByText("Future step")).toBeNull();
  });

  it("a person with only future meetings is not shown as having met", () => {
    const s = scenario();
    const future = note({ entity_id: s.john.id, kind: "meeting", note_date: "2026-12-20", topics: "Planned coffee", next_steps: "Future step" });
    panel(s.john, workspace({ people: [s.jane, s.john], notes: [future] }));
    expect(screen.queryByRole("region", { name: "Networking summary" })).toBeNull();
    expect(screen.queryByText("Most recent meeting")).toBeNull();
    expect(screen.queryByText("Future step")).toBeNull();
  });

  it("with a referral and only future meetings, the referral is shown without a meeting", () => {
    const s = scenario();
    const future = note({ entity_id: s.john.id, kind: "meeting", note_date: "2026-12-20", next_steps: "Future step" });
    const rec = relationship({ source_id: s.jane.id, target_id: s.john.id, type_id: typeId("recommended"), custom_label: null, source_note_id: s.meeting.id });
    panel(s.john, workspace({ people: [s.jane, s.john], notes: [s.meeting, future], relationships: [rec] }));
    const summary = screen.getByRole("region", { name: "Networking summary" });
    expect(within(summary).getByText("Recommended or introduced by")).toBeTruthy();
    expect(within(summary).queryByText("Most recent meeting")).toBeNull();
    expect(within(summary).queryByText("Future step")).toBeNull();
  });
});
