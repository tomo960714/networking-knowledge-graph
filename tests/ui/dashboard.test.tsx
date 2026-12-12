// @vitest-environment jsdom
/**
 * The networking dashboard rendered with the real workspace and autosave
 * providers: sections and counts, the summary links, follow-up mutations
 * through the shared actions (moving rows between sections, focus,
 * announcements, failures), long lists, reconnect suggestions with "Add
 * follow-up…", recommended contacts, recent meetings, contact status links,
 * the empty workspace, server rendering, midnight rollover, navigation and
 * the page's load failure. "Today" is fixed with a fake Date built from
 * local parts (any time zone). Server Actions are mocked; names are fictional.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { Toaster } from "@/components/ui/sonner";
import { EntryNavigationProvider } from "@/components/workspace/entry-navigation";
import { WorkspaceProvider, useWorkspace } from "@/components/workspace/workspace-provider";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, followUp, note, person, relationship, task, workspace } from "./helpers";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
const fx = vi.hoisted(() => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), findFollowUps: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
const entriesFx = vi.hoisted(() => ({
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));
const details = vi.hoisted(() => ({
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(), updateRelationship: vi.fn(),
  deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
}));
const server = vi.hoisted(() => ({ requireSession: vi.fn(), loadWorkspace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/dashboard",
}));
vi.mock("@/app/actions/follow-ups", () => fx);
vi.mock("@/app/actions/entries", () => entriesFx);
vi.mock("@/app/actions/details", () => details); // the create dialog's tag input (unused here)
vi.mock("@/app/actions/auth", () => ({ signIn: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireSession: server.requireSession }));
vi.mock("@/lib/workspace/load", () => ({ loadWorkspace: server.loadWorkspace }));

const { DashboardView } = await import("@/components/dashboard/dashboard-view");

// --- Fictional workspace (today = Mon 7 Dec 2026, local) ------------------------------------

const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const noor = person({ name: "Noor Halvorsen", contact_status: "met" });
const teo = person({ name: "Teo Brandt", contact_status: "connected" });
const ada = person({ name: "Ada Quist", contact_status: "met" });
const mila = person({ name: "Mila Novak", contact_status: "recommended" });
const lena = person({ name: "Lena Ortiz", contact_status: "recommended" });
const quill = company({ name: "Quillfeather Labs" });
const deck = task({ name: "Pitch deck" });
const noorMeeting = note({ entity_id: noor.id, kind: "meeting", note_date: "2026-08-01", topics: "Portfolio review" });
const adaMeeting = note({ entity_id: ada.id, kind: "meeting", note_date: "2026-12-02", topics: "Pilot scope" });
const adaFuture = note({ entity_id: ada.id, kind: "meeting", note_date: "2026-12-20", topics: "Planned visit" });
const teoNote = note({ entity_id: teo.id, kind: "note", note_date: "2026-12-01", body: "Saw their talk" });
const referral = relationship({ source_id: noor.id, target_id: mila.id, type_id: "type-recommended", source_note_id: noorMeeting.id });

const draftDeck = followUp({ entity_id: deck.id, entity_kind: "task", title: "Draft pitch deck", due_date: "2026-12-03" });
const emailQuill = followUp({ entity_id: quill.id, entity_kind: "company", title: "Email Quillfeather", due_date: "2026-12-05" });
const callAda = followUp({ entity_id: ada.id, title: "Call Ada", due_date: "2026-12-07", meeting_note_id: adaMeeting.id, meeting_person_id: ada.id });
const questions = followUp({ entity_id: ada.id, title: "Prepare questions", due_date: "2026-12-13" });
const checkIn = followUp({ entity_id: ada.id, title: "Quarterly check-in", due_date: "2026-12-20" });
const report = followUp({ entity_id: quill.id, entity_kind: "company", title: "Read annual report" });
const thanks = followUp({ entity_id: ada.id, title: "Send thank-you", is_completed: true, completed_at: local(2026, 12, 5) });
const oldDone = followUp({ entity_id: ada.id, title: "Old task", is_completed: true, completed_at: local(2026, 11, 1) });
const ALL = [draftDeck, emailQuill, callAda, questions, checkIn, report, thanks, oldDone];

const data = (p: Partial<WorkspaceData> = {}) =>
  workspace({
    people: [noor, teo, ada, mila, lena], companies: [quill], tasks: [deck],
    notes: [noorMeeting, adaMeeting, adaFuture, teoNote], relationships: [referral], followUps: ALL, ...p,
  });

const probe: { data: WorkspaceData | null } = { data: null };
function Probe() {
  const { data } = useWorkspace();
  useEffect(() => {
    probe.data = data;
  });
  return null;
}
const navigation = { openEntry: vi.fn(), openMeeting: vi.fn() };

function tree(d: WorkspaceData) {
  return (
    <AutosaveProvider>
      <WorkspaceProvider initial={d}>
        <EntryNavigationProvider value={navigation}>
          <DashboardView />
          <Probe />
        </EntryNavigationProvider>
      </WorkspaceProvider>
      <Toaster />
    </AutosaveProvider>
  );
}
function setup(d: WorkspaceData = data()) {
  const result = render(tree(d));
  return { ...result, refresh: (next: WorkspaceData) => result.rerender(tree(next)) };
}

const user = userEvent.setup();
const region = (name: RegExp) => screen.getByRole("region", { name });
const titlesIn = (name: RegExp) =>
  within(region(name)).queryAllByRole("listitem").map((li) => li.querySelector("p")?.firstChild?.textContent);
const status = () => screen.getAllByRole("status").map((s) => s.textContent).join(" ");
const stored = (row: FollowUpRow) => probe.data!.followUps.find((f) => f.id === row.id);
async function menu(title: string, item: string) {
  await user.click(screen.getByRole("button", { name: `More actions for “${title}”` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 7, 12, 0, 0));
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  for (const f of [...Object.values(fx), ...Object.values(entriesFx), ...Object.values(server)]) f.mockReset();
  router.refresh.mockReset();
  router.push.mockReset();
  navigation.openEntry.mockReset();
  navigation.openMeeting.mockReset();
  probe.data = null;
});

// --- Sections and counts -----------------------------------------------------------------------

describe("sections", () => {
  it("shows every section with full counts; collapsed groups start closed; nothing is created or changed", () => {
    setup();
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeTruthy();
    expect(titlesIn(/^Overdue \(2\)/)).toEqual(["Draft pitch deck", "Email Quillfeather"]);
    expect(titlesIn(/^Next 7 days \(2\)/)).toEqual(["Call Ada", "Prepare questions"]);
    expect(within(region(/^Next 7 days/)).getByText("Today through 13 Dec 2026")).toBeTruthy();
    expect(within(region(/^Next 7 days/)).getByText(/1 more follow-up is due after 13 Dec 2026/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "No due date (1)" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Recently completed (1)" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Read annual report")).toBeNull();
    expect(screen.queryByText("Old task")).toBeNull();
    for (const f of Object.values(fx)) expect(f).not.toHaveBeenCalled();
    expect(entriesFx.updateEntry).not.toHaveBeenCalled();
  });

  it("rows show the linked entry (task, company, person), the due date and the originating meeting", async () => {
    setup();
    const overdue = region(/^Overdue/);
    expect(within(overdue).getByRole("button", { name: "Open task Pitch deck" })).toBeTruthy();
    expect(within(overdue).getByRole("button", { name: "Open company Quillfeather Labs" })).toBeTruthy();
    expect(within(overdue).getByText("4 days overdue")).toBeTruthy(); // text, not colour alone
    expect(within(overdue).getByText(/due 3 Dec 2026/)).toBeTruthy();
    const callRow = within(region(/^Next 7 days/)).getByText("Call Ada").closest("li")!;
    expect(within(callRow).getByText("Today")).toBeTruthy();
    await user.click(within(callRow).getByRole("button", { name: "Open person Ada Quist" }));
    expect(navigation.openEntry).toHaveBeenCalledWith(ada.id);
    await user.click(within(callRow).getByRole("button", { name: /From meeting: 2 Dec 2026 — Pilot scope/ }));
    expect(navigation.openMeeting).toHaveBeenCalledWith(ada.id, adaMeeting.id);
  });

  it("the summary links go to their sections (focus on the heading)", async () => {
    setup();
    const summary = screen.getByRole("navigation", { name: "Dashboard summary" });
    const links = within(summary).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["2 overdue", "#dashboard-overdue"],
      ["2 due in the next 7 days", "#dashboard-upcoming"],
      ["2 to reconnect with", "#dashboard-reconnect"],
      ["2 recommended", "#dashboard-recommended"],
    ]);
    await user.click(links[2]);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reconnect suggestions (2)" }));
  });

  it("compact empty states; optional groups are hidden while empty", () => {
    setup(data({ followUps: [], notes: [], relationships: [], people: [lena], companies: [], tasks: [] }));
    expect(within(region(/^Overdue/)).getByText("Nothing overdue.")).toBeTruthy();
    expect(within(region(/^Next 7 days/)).getByText("Nothing due in the next 7 days.")).toBeTruthy();
    expect(within(region(/^Reconnect/)).getByText("No reconnect suggestions.")).toBeTruthy();
    expect(within(region(/^Recent meetings/)).getByText(/No meetings recorded yet/)).toBeTruthy();
    expect(within(region(/^Recommended/)).getByText("No recommender recorded")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /No due date/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /Recently completed/ })).toBeNull();
  });

  it("follows workspace changes (e.g. a refresh with new data)", () => {
    const { refresh } = setup();
    const extra = followUp({ entity_id: deck.id, entity_kind: "task", title: "New overdue", due_date: "2026-12-01" });
    refresh(data({ followUps: [...ALL, extra], loadedAt: 2 }));
    expect(titlesIn(/^Overdue \(3\)/)).toEqual(["New overdue", "Draft pitch deck", "Email Quillfeather"]);
    expect(screen.getByRole("link", { name: "3 overdue" })).toBeTruthy();
  });
});

// --- Follow-up mutations ------------------------------------------------------------------------

describe("follow-up actions on the dashboard", () => {
  it("completing an overdue follow-up moves it to Recently completed after confirmation; focus stays in Overdue", async () => {
    const answer = deferred<unknown>();
    fx.completeFollowUp.mockReturnValueOnce(answer.promise);
    setup();
    await user.click(screen.getByRole("checkbox", { name: "Mark “Draft pitch deck” complete" }));
    expect(fx.completeFollowUp).toHaveBeenCalledWith(draftDeck.id);
    expect(titlesIn(/^Overdue \(2\)/)).toContain("Draft pitch deck"); // nothing changes before the answer
    expect(within(region(/^Overdue/)).getByText("Saving…")).toBeTruthy();
    await act(async () => answer.resolve({ ok: true, data: { ...draftDeck, is_completed: true, completed_at: local(2026, 12, 7) } }));
    expect(titlesIn(/^Overdue \(1\)/)).toEqual(["Email Quillfeather"]);
    expect(screen.getByRole("button", { name: "Recently completed (2)" }).getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Mark “Email Quillfeather” complete" }));
    expect(status()).toMatch(/“Draft pitch deck” marked complete and moved to Recently completed\./);
    expect(screen.getByRole("link", { name: "1 overdue" })).toBeTruthy();
  });

  it("completing the last overdue row focuses the section heading (never a missing row)", async () => {
    fx.completeFollowUp.mockImplementation(async (id: string) => ({
      ok: true, data: { ...ALL.find((f) => f.id === id)!, is_completed: true, completed_at: local(2026, 12, 7) },
    }));
    setup(data({ followUps: [emailQuill] }));
    await user.click(screen.getByRole("checkbox", { name: "Mark “Email Quillfeather” complete" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Overdue (0)" })));
  });

  it("a failed completion changes nothing and offers Retry", async () => {
    fx.completeFollowUp.mockResolvedValueOnce({ ok: false, kind: "retryable", message: "The change was not applied." });
    setup();
    await user.click(screen.getByRole("checkbox", { name: "Mark “Draft pitch deck” complete" }));
    expect(await screen.findByText("The change was not applied.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(titlesIn(/^Overdue \(2\)/)).toContain("Draft pitch deck");
    expect(stored(draftDeck)).toBe(draftDeck);
  });

  it("a follow-up deleted elsewhere (not_found) is removed and the data reloaded", async () => {
    fx.completeFollowUp.mockResolvedValueOnce({ ok: false, kind: "not_found", message: "This follow-up no longer exists." });
    setup();
    await user.click(screen.getByRole("checkbox", { name: "Mark “Draft pitch deck” complete" }));
    await waitFor(() => expect(titlesIn(/^Overdue \(1\)/)).toEqual(["Email Quillfeather"]));
    expect(router.refresh).toHaveBeenCalled();
  });

  it("reopening moves a row to its open group without expanding collapsed sections", async () => {
    fx.reopenFollowUp.mockResolvedValueOnce({ ok: true, data: { ...thanks, is_completed: false, completed_at: null } });
    setup();
    await user.click(screen.getByRole("button", { name: "Recently completed (1)" }));
    await user.click(screen.getByRole("checkbox", { name: "Reopen “Send thank-you”" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "No due date (2)" })).toBeTruthy());
    expect(screen.getByRole("button", { name: "No due date (2)" }).getAttribute("aria-expanded")).toBe("false");
    expect(status()).toMatch(/“Send thank-you” reopened and moved to No due date\./);
    // Recently completed is gone (empty): focus did not go to a missing row.
    expect(screen.queryByRole("region", { name: /Recently completed/ })).toBeNull();
    expect(document.activeElement?.tagName).toBe("H2");
  });

  it("reopening a follow-up due after the window removes it from view and updates the later count", async () => {
    const done = { ...thanks, due_date: "2026-12-30" };
    fx.reopenFollowUp.mockResolvedValueOnce({ ok: true, data: { ...done, is_completed: false, completed_at: null } });
    setup(data({ followUps: [draftDeck, done] }));
    await user.click(screen.getByRole("button", { name: "Recently completed (1)" }));
    await user.click(screen.getByRole("checkbox", { name: "Reopen “Send thank-you”" }));
    await waitFor(() => expect(within(region(/^Next 7 days/)).getByText(/1 more follow-up is due after 13 Dec 2026/)).toBeTruthy());
    expect(screen.queryByText("Send thank-you")).toBeNull();
    expect(status()).toMatch(/reopened and is due after 13 Dec 2026, so it is no longer listed on the dashboard/);
  });

  it("editing a due date moves the row between sections; beyond the window it leaves the list", async () => {
    fx.updateFollowUp.mockImplementation(async (id: string, patch: Partial<FollowUpRow>) => ({
      ok: true, data: { ...ALL.find((f) => f.id === id)!, ...patch, updated_at: "2026-12-07T12:00:00Z" },
    }));
    setup();
    // Overdue → Next 7 days: the moved row keeps focus.
    await menu("Email Quillfeather", "Edit…");
    fireEvent.change(screen.getByLabelText(/Due date/), { target: { value: "2026-12-08" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titlesIn(/^Next 7 days \(3\)/)).toEqual(["Call Ada", "Email Quillfeather", "Prepare questions"]));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Mark “Email Quillfeather” complete" })));
    expect(status()).toMatch(/“Email Quillfeather” saved and moved to Next 7 days\./);
    // Next 7 days → beyond the window: gone from view, counted as later, focus on a remaining row.
    await menu("Prepare questions", "Edit…");
    fireEvent.change(screen.getByLabelText(/Due date/), { target: { value: "2026-12-30" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titlesIn(/^Next 7 days \(2\)/)).toEqual(["Call Ada", "Email Quillfeather"]));
    expect(within(region(/^Next 7 days/)).getByText(/2 more follow-ups are due after 13 Dec 2026/)).toBeTruthy();
    expect(status()).toMatch(/is due after 13 Dec 2026, so it is no longer listed on the dashboard/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Mark “Email Quillfeather” complete" })));
  });

  it("moving to another entry updates the entry label; deleting removes the row after confirmation", async () => {
    fx.relinkFollowUp.mockResolvedValueOnce({ ok: true, data: { ...draftDeck, entity_id: quill.id, entity_kind: "company" } });
    fx.deleteFollowUp.mockResolvedValueOnce({ ok: true, data: null });
    setup();
    await menu("Draft pitch deck", "Move to another entry…");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Quillfeather Labs/ }));
    await user.click(screen.getByRole("button", { name: "Move to company" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const row = within(region(/^Overdue/)).getByText("Draft pitch deck").closest("li")!;
    expect(within(row).getByRole("button", { name: "Open company Quillfeather Labs" })).toBeTruthy();
    expect(status()).toMatch(/now linked to company “Quillfeather Labs”/);

    await menu("Email Quillfeather", "Delete…");
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(titlesIn(/^Overdue \(1\)/)).toEqual(["Draft pitch deck"]));
    expect(stored(emailQuill)).toBeUndefined();
    expect(status()).toMatch(/“Email Quillfeather” deleted\./);
  });

  it("long lists show 10 rows with Show all; a row that leaves is replaced by the next one", async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      followUp({ entity_id: deck.id, entity_kind: "task", title: `Overdue ${String(i + 1).padStart(2, "0")}`, due_date: `2026-11-${String(i + 10)}` }),
    );
    fx.completeFollowUp.mockImplementation(async (id: string) => ({
      ok: true, data: { ...many.find((f) => f.id === id)!, is_completed: true, completed_at: local(2026, 12, 7) },
    }));
    setup(data({ followUps: many }));
    expect(titlesIn(/^Overdue \(12\)/)).toHaveLength(10);
    expect(screen.getByRole("link", { name: "12 overdue" })).toBeTruthy(); // full count, not the visible part
    await user.click(screen.getByRole("checkbox", { name: "Mark “Overdue 01” complete" }));
    await waitFor(() => expect(titlesIn(/^Overdue \(11\)/)).toHaveLength(10));
    expect(titlesIn(/^Overdue/).at(-1)).toBe("Overdue 11"); // filled from the hidden rows
    await user.click(screen.getByRole("button", { name: "Show all 11" }));
    expect(titlesIn(/^Overdue/)).toHaveLength(11);
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Mark “Overdue 12” complete" }));
  });
});

// --- People sections -------------------------------------------------------------------------------

describe("reconnect suggestions", () => {
  it("meeting-based suggestions: oldest meeting first, then 'No meeting recorded'; ordinary notes shown separately", () => {
    setup();
    const items = within(region(/^Reconnect suggestions \(2\)/)).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector("a")!.textContent)).toEqual(["Noor Halvorsen", "Teo Brandt"]);
    expect(items[0].textContent).toMatch(/Last recorded meeting: 1 Aug 2026 \(128 days ago\)/);
    expect(within(items[0]).getByRole("link", { name: "1 Aug 2026" }).getAttribute("href")).toBe(`/people?selected=${noor.id}&note=${noorMeeting.id}`);
    expect(items[1].textContent).toMatch(/No meeting recorded/);
    expect(items[1].textContent).toMatch(/Latest note: 1 Dec 2026/);
    expect(items[1].textContent).not.toMatch(/days ago/);
    expect(within(region(/^Reconnect/)).getByText(/Based on recorded meetings only/)).toBeTruthy();
  });

  it("Add follow-up… uses the existing dialog; the person then leaves the list and returns once it is completed", async () => {
    fx.createFollowUp.mockImplementation(async (input: Partial<FollowUpRow>) => ({
      ok: true, data: followUp({ ...input, created_at: "2026-12-07T12:00:00Z", updated_at: "2026-12-07T12:00:00Z" }),
    }));
    setup();
    await user.click(screen.getByRole("button", { name: "Add follow-up for Noor Halvorsen" }));
    const dialog = screen.getByRole("dialog", { name: "New follow-up" });
    expect(dialog.textContent).toMatch(/Noor Halvorsen/);
    await user.type(within(dialog).getByLabelText("Title"), "Catch up with Noor");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const sent = fx.createFollowUp.mock.calls[0][0];
    expect(sent).toMatchObject({ entity_id: noor.id, entity_kind: "person", meeting_note_id: null, meeting_person_id: null });
    expect(within(region(/^Reconnect suggestions \(1\)/)).queryByText("Noor Halvorsen")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add follow-up for Teo Brandt" }));
    expect(status()).toMatch(/Noor Halvorsen is not suggested for reconnecting while it is open/);
    expect(entriesFx.updateEntry).not.toHaveBeenCalled(); // no status change

    const created = probe.data!.followUps.find((f) => f.title === "Catch up with Noor")!;
    fx.completeFollowUp.mockResolvedValueOnce({ ok: true, data: { ...created, is_completed: true, completed_at: local(2026, 12, 7) } });
    await user.click(screen.getByRole("button", { name: "No due date (2)" }));
    await user.click(screen.getByRole("checkbox", { name: "Mark “Catch up with Noor” complete" }));
    await waitFor(() => expect(within(region(/^Reconnect suggestions \(2\)/)).getByText("Noor Halvorsen")).toBeTruthy());
  });

  it("each suggestion links to meeting preparation (Recent meetings has no such shortcut)", () => {
    setup();
    expect(screen.getByRole("link", { name: "Prepare for meeting with Noor Halvorsen" }).getAttribute("href")).toBe(`/people/${noor.id}/prepare`);
    expect(screen.getByRole("link", { name: "Prepare for meeting with Teo Brandt" }).getAttribute("href")).toBe(`/people/${teo.id}/prepare`);
    expect(within(region(/^Recent meetings/)).queryByRole("link", { name: /Prepare/ })).toBeNull();
  });

  it("cancelling the dialog changes nothing", async () => {
    setup();
    await user.click(screen.getByRole("button", { name: "Add follow-up for Teo Brandt" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fx.createFollowUp).not.toHaveBeenCalled();
    expect(region(/^Reconnect suggestions \(2\)/)).toBeTruthy();
  });
});

describe("recommended contacts, recent meetings and contact status", () => {
  it("recommended contacts: referral context first, then alphabetically; links to the person", () => {
    setup();
    const items = within(region(/^Recommended contacts \(2\)/)).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector("a")!.textContent)).toEqual(["Mila Novak", "Lena Ortiz"]);
    expect(items[0].textContent).toMatch(/Recommended by Noor Halvorsen \(meeting 1 Aug 2026\)/);
    expect(items[1].textContent).toMatch(/No recommender recorded/);
    expect(within(items[0]).getByRole("link", { name: "Mila Novak" }).getAttribute("href")).toBe(`/people?selected=${mila.id}`);
  });

  it("recent meetings: newest first, today or earlier, linking to the exact meeting; future ones only counted", () => {
    setup();
    const links = within(region(/^Recent meetings/)).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Ada Quist2 Dec 2026 — Pilot scope", "Noor Halvorsen1 Aug 2026 — Portfolio review"]);
    expect(links[0].getAttribute("href")).toBe(`/people?selected=${ada.id}&note=${adaMeeting.id}`);
    expect(within(region(/^Recent meetings/)).getByText("1 meeting is dated in the future and not listed here.")).toBeTruthy();
    expect(within(region(/^Recent meetings/)).queryByText(/Saw their talk/)).toBeNull();
  });

  it("contact status counts link to the filtered People views", () => {
    setup();
    const overview = region(/^Contact status/);
    expect(within(overview).getByRole("link", { name: "Met: 2 people. Show them in People" }).getAttribute("href")).toBe("/people?status=met");
    expect(within(overview).getByRole("link", { name: "Contacted: 0 people. Show them in People" }).getAttribute("href")).toBe("/people?status=contacted");
    expect(within(overview).getByRole("link", { name: "Recommended: 2 people. Show them in People" })).toBeTruthy();
    expect(within(overview).getByRole("link", { name: "All people (5)" }).getAttribute("href")).toBe("/people");
  });
});

// --- Empty workspace, server rendering, rollover, navigation, loading -----------------------------

describe("empty workspace", () => {
  it("shows one welcome card; creating a person opens it", async () => {
    const created = person({ name: "Rosa Lind" });
    entriesFx.createEntry.mockResolvedValueOnce({ ok: true, data: created });
    setup(workspace());
    expect(screen.getByRole("heading", { name: "Start your network" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /Overdue/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add a company" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a task" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add a person" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Name/), "Rosa Lind");
    await user.click(within(dialog).getByRole("button", { name: /^Create/ }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/people?selected=${created.id}`));
    expect(entriesFx.createEntry).toHaveBeenCalledWith("person", expect.objectContaining({ name: "Rosa Lind" }));
  });

  it("a failed creation keeps the dialog open with the error (no navigation)", async () => {
    entriesFx.createEntry.mockResolvedValueOnce({ ok: false, kind: "retryable", message: "The change was not applied." });
    setup(workspace());
    await user.click(screen.getByRole("button", { name: "Add a company" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Name/), "Brightwater");
    await user.click(within(dialog).getByRole("button", { name: /^Create/ }));
    expect(await within(dialog).findByText("The change was not applied.")).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("dates", () => {
  it("server rendering shows no date-dependent content (no hydration mismatch)", () => {
    const html = renderToString(
      <AutosaveProvider>
        <WorkspaceProvider initial={data()}>
          <DashboardView />
        </WorkspaceProvider>
      </AutosaveProvider>,
    );
    expect(html).toContain("Loading…");
    expect(html).not.toContain("Draft pitch deck");
    expect(html).not.toContain("Dashboard summary");
    expect(html).toContain("Mila Novak"); // date-independent sections render
  });

  it("recalculates at local midnight", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 7, 23, 59, 58));
      const tomorrow = followUp({ entity_id: deck.id, entity_kind: "task", title: "Due tomorrow", due_date: "2026-12-08" });
      const todayRow = followUp({ entity_id: deck.id, entity_kind: "task", title: "Due today", due_date: "2026-12-07" });
      setup(data({ followUps: [tomorrow, todayRow] }));
      expect(titlesIn(/^Next 7 days \(2\)/)).toEqual(["Due today", "Due tomorrow"]);
      expect(within(region(/^Next 7 days/)).getByText("Tomorrow")).toBeTruthy();
      act(() => vi.advanceTimersByTime(3_000));
      expect(titlesIn(/^Overdue \(1\)/)).toEqual(["Due today"]);
      expect(titlesIn(/^Next 7 days \(1\)/)).toEqual(["Due tomorrow"]);
      expect(within(region(/^Next 7 days/)).getByText("Today")).toBeTruthy();
      expect(within(region(/^Next 7 days/)).getByText("Today through 14 Dec 2026")).toBeTruthy();
    } finally {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, 7, 12, 0, 0));
    }
  });
});

describe("navigation and page", () => {
  it("Dashboard is the first item of the main navigation and marked current", async () => {
    const { AppShell } = await import("@/components/shell/app-shell");
    render(<AppShell email={null}><p>content</p></AppShell>);
    const nav = screen.getByRole("navigation", { name: "Main" });
    // The section links (the Account link sits with Sign out, outside this list).
    const links = within(within(nav).getByRole("list")).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Dashboard", "Network", "Tasks", "Companies", "People"]);
    expect(links[0].getAttribute("href")).toBe("/dashboard");
    expect(links[0].getAttribute("aria-current")).toBe("page");
  });

  it("the page loads the workspace once (people's notes) and a failed load stays an error, never an empty dashboard", async () => {
    const { default: DashboardPage } = await import("@/app/(app)/dashboard/page");
    server.requireSession.mockResolvedValue({ db: { fake: true }, userId: "u", email: null });
    server.loadWorkspace.mockRejectedValueOnce(new Error("unavailable"));
    await expect(DashboardPage()).rejects.toThrow("unavailable");
    expect(server.loadWorkspace).toHaveBeenCalledWith({ fake: true }, "person");
    expect(server.loadWorkspace).toHaveBeenCalledTimes(1);
  });
});
