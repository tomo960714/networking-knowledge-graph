// @vitest-environment jsdom
/**
 * Follow-ups in an entry's Overview: placement, groups, counts, ordering,
 * labels, meeting links, completing / reopening, editing, moving and
 * deleting (all server-confirmed), focus and announcements, and the
 * follow-up counts in entry and meeting deletion confirmations. "Today" is
 * fixed with a fake Date (built from local parts: any time zone). All names
 * are fictional.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { EntryNavigationProvider } from "@/components/workspace/entry-navigation";
import { WorkspaceProvider, useWorkspace } from "@/components/workspace/workspace-provider";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, followUp, note, person, task, workspace } from "./helpers";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
const fx = vi.hoisted(() => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
const entries = vi.hoisted(() => ({
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));
const details = vi.hoisted(() => ({
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(),
  updateRelationship: vi.fn(), deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(),
  deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));
vi.mock("@/app/actions/follow-ups", () => fx);
vi.mock("@/app/actions/entries", () => entries);
vi.mock("@/app/actions/details", () => details);

const { FollowUpsSection } = await import("@/components/follow-ups/follow-ups-section");
const { DetailsPanel } = await import("@/components/entries/details-panel");
const { DeleteEntryDialog } = await import("@/components/entries/delete-entry-dialog");

// --- Fictional workspace -----------------------------------------------------------
const ada = person({ name: "Ada Example" });
const bo = person({ name: "Bo Sample" });
const copperleaf = company({ name: "Copperleaf Studio" });
const intro = note({ entity_id: ada.id, entity_kind: "person", kind: "meeting", note_date: "2026-11-24", topics: "Intro call" });
const T = "2026-11-01T10:00:00Z";
const overdue = followUp({ entity_id: ada.id, title: "Send portfolio link", due_date: "2026-12-01", meeting_note_id: intro.id, meeting_person_id: ada.id });
const today = followUp({ entity_id: ada.id, title: "Book coffee chat", due_date: "2026-12-02" });
const later = followUp({
  entity_id: ada.id, title: "Share case study", due_date: "2026-12-18",
  description: "Pick the logistics redesign case study and trim it to two pages. ".repeat(4),
});
const undated = followUp({ entity_id: ada.id, title: "Read their article" });
const done = followUp({ entity_id: ada.id, title: "Thank-you note", is_completed: true, completed_at: "2026-11-30T09:00:00Z" });
const companyFromIntro = followUp({
  entity_id: copperleaf.id, entity_kind: "company", title: "Prepare questions", meeting_note_id: intro.id, meeting_person_id: ada.id,
  updated_at: T,
});
const ALL = [overdue, today, later, undated, done, companyFromIntro];
const data = (followUps: FollowUpRow[] = ALL, extra: Partial<WorkspaceData> = {}) =>
  workspace({ people: [ada, bo], companies: [copperleaf], notes: [intro], followUps, ...extra });

const probe: { data: WorkspaceData | null } = { data: null };
function Probe() {
  const { data } = useWorkspace();
  useEffect(() => {
    probe.data = data;
  });
  return null;
}
const navigation = { openEntry: vi.fn(), openMeeting: vi.fn() };

function renderSection(d: WorkspaceData = data(), entity = { id: ada.id, kind: "person" as const, name: ada.name }) {
  return render(
    <AutosaveProvider>
      <WorkspaceProvider initial={d}>
        <EntryNavigationProvider value={navigation}>
          <FollowUpsSection entity={entity} />
          <Probe />
        </EntryNavigationProvider>
      </WorkspaceProvider>
    </AutosaveProvider>,
  );
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const user = userEvent.setup();
const group = (name: RegExp) => screen.getByRole("button", { name });
/** The list a group's disclosure button controls (also while it is collapsed). */
const list = (label: string) => document.getElementById(group(new RegExp(`^${label} \\(`)).getAttribute("aria-controls")!)!;
const titlesIn = (label: string) => within(list(label)).queryAllByRole("listitem", { hidden: true }).map((li) => li.querySelector("p")!.firstChild!.textContent);
const checkbox = (name: string) => screen.getByRole("checkbox", { name });
const unchanged = (row: FollowUpRow) => probe.data!.followUps.find((f) => f.id === row.id);

async function menu(title: string, item: string) {
  await user.click(screen.getByRole("button", { name: `More actions for “${title}”` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 2, 12, 0, 0));
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  for (const f of [...Object.values(fx), ...Object.values(entries), ...Object.values(details)]) f.mockReset();
  router.refresh.mockReset();
  navigation.openEntry.mockReset();
  navigation.openMeeting.mockReset();
});

describe("display", () => {
  it("sits above the entry's fields in the Overview", () => {
    render(
      <AutosaveProvider>
        <WorkspaceProvider initial={data()}>
          <DetailsPanel kind="person" row={ada} onClose={() => {}} onSelect={() => {}} />
        </WorkspaceProvider>
      </AutosaveProvider>,
    );
    const heading = screen.getByRole("heading", { name: "Follow-ups" });
    const name = screen.getByLabelText("Name");
    expect(heading.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Overview" }).textContent).toBe("Overview"); // no count on the tab
  });

  it("groups with counts, default expansion and ordering; empty groups hidden", () => {
    renderSection();
    expect(screen.getByText("4 open")).toBeTruthy();
    expect(group(/^Overdue \(1\)/).getAttribute("aria-expanded")).toBe("true");
    expect(group(/^Upcoming \(2\)/).getAttribute("aria-expanded")).toBe("true");
    expect(group(/^No due date \(1\)/).getAttribute("aria-expanded")).toBe("false");
    expect(group(/^Completed \(1\)/).getAttribute("aria-expanded")).toBe("false");
    expect(list("No due date").hidden).toBe(true);
    expect(list("Completed").hidden).toBe(true);
    expect(titlesIn("Upcoming")).toEqual(["Book coffee chat", "Share case study"]);
    expect(screen.queryByText("Prepare questions")).toBeNull(); // another entry's follow-up
  });

  it("labels dates in words and never by colour alone", () => {
    renderSection();
    const overdueRow = within(list("Overdue")).getByRole("listitem");
    expect(overdueRow.textContent).toContain("Due: 1 day overdue");
    expect(overdueRow.textContent).toContain("due 1 Dec 2026");
    expect(within(list("Upcoming")).getAllByRole("listitem")[0].textContent).toContain("Today");
    expect(within(list("Upcoming")).getAllByRole("listitem")[1].textContent).toContain("Due 18 Dec 2026");
    expect(within(list("Completed")).getByRole("listitem", { hidden: true }).textContent).toContain("Completed 30 Nov 2026");
  });

  it("expands collapsed groups and long descriptions accessibly", async () => {
    renderSection();
    await user.click(group(/^No due date/));
    expect(group(/^No due date/).getAttribute("aria-expanded")).toBe("true");
    expect(list("No due date").hidden).toBe(false);
    const more = screen.getByRole("button", { name: /Show more/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(more.getAttribute("aria-controls")!)).toBeTruthy();
    await user.click(more);
    expect(screen.getByRole("button", { name: /Show less/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("links to the originating meeting with the existing meeting navigation", async () => {
    renderSection();
    await user.click(screen.getByRole("button", { name: "From meeting: 24 Nov 2026 — Intro call" }));
    expect(navigation.openMeeting).toHaveBeenCalledWith(ada.id, intro.id);
  });

  it("takes one line when the entry has no follow-ups", () => {
    renderSection(data([]));
    expect(screen.getByText("none yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add follow-up" })).toBeTruthy();
    expect(screen.queryAllByRole("list", { hidden: true })).toHaveLength(0);
  });
});

describe("completing and reopening (server-confirmed)", () => {
  it("moves the follow-up with the server's row, keeps focus in the list and announces it", async () => {
    const answer = deferred<unknown>();
    fx.completeFollowUp.mockReturnValueOnce(answer.promise);
    renderSection();
    await user.click(checkbox("Mark “Book coffee chat” complete"));
    expect(checkbox("Mark “Book coffee chat” complete").hasAttribute("disabled")).toBe(true);
    await user.click(checkbox("Mark “Book coffee chat” complete")); // ignored while pending
    expect(fx.completeFollowUp).toHaveBeenCalledTimes(1);
    expect(fx.completeFollowUp).toHaveBeenCalledWith(today.id);
    await act(async () => answer.resolve({ ok: true, data: { ...today, is_completed: true, completed_at: "2026-12-02T11:00:07Z" } }));
    await waitFor(() => expect(group(/^Completed \(2\)/)).toBeTruthy());
    expect(group(/^Upcoming \(1\)/)).toBeTruthy();
    expect(unchanged(today)!.completed_at).toBe("2026-12-02T11:00:07Z"); // the database's time
    expect(screen.getByText("“Book coffee chat” marked complete and moved to Completed.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Mark “Share case study” complete"));
    expect(unchanged(companyFromIntro)).toBe(companyFromIntro); // unrelated data untouched
  });

  it.each([
    ["an unknown outcome", () => fx.completeFollowUp.mockResolvedValueOnce({ ok: false, kind: "unavailable", message: "No response." })],
    ["a network failure", () => fx.completeFollowUp.mockRejectedValueOnce(new TypeError("Failed to fetch"))],
    ["an expired session", () => fx.completeFollowUp.mockResolvedValueOnce({ ok: false, kind: "unauthorized", message: "Sign in again." })],
  ])("%s never shows the follow-up as completed", async (_label, arrange) => {
    arrange();
    renderSection();
    await user.click(checkbox("Mark “Book coffee chat” complete"));
    await waitFor(() => expect(checkbox("Mark “Book coffee chat” complete").hasAttribute("disabled")).toBe(false));
    expect(checkbox("Mark “Book coffee chat” complete").getAttribute("aria-checked")).toBe("false");
    expect(titlesIn("Upcoming")).toContain("Book coffee chat");
    expect(unchanged(today)).toBe(today);
  });

  it("a follow-up that no longer exists is removed and the data reloaded", async () => {
    fx.completeFollowUp.mockResolvedValueOnce({ ok: false, kind: "not_found", message: "This follow-up no longer exists." });
    renderSection();
    await user.click(checkbox("Mark “Book coffee chat” complete"));
    await waitFor(() => expect(screen.queryByText("Book coffee chat")).toBeNull());
    expect(router.refresh).toHaveBeenCalled();
  });

  it("reopening moves it to its open group, showing that group and focusing the row", async () => {
    fx.reopenFollowUp.mockResolvedValueOnce({ ok: true, data: { ...done, is_completed: false, completed_at: null } });
    renderSection();
    await user.click(group(/^Completed/));
    await user.click(checkbox("Reopen “Thank-you note”"));
    await waitFor(() => expect(titlesIn("No due date")).toContain("Thank-you note"));
    expect(group(/^No due date \(2\)/).getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: /^Completed/ })).toBeNull(); // now empty: hidden
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Mark “Thank-you note” complete"));
    expect(screen.getByText("“Thank-you note” reopened and moved to No due date.")).toBeTruthy();
  });
});

describe("editing", () => {
  it("sends only the changed fields and shows the meeting as read-only", async () => {
    fx.updateFollowUp.mockImplementationOnce(async (_id: string, patch: object) => ({ ok: true, data: { ...overdue, ...patch } }));
    renderSection();
    await menu("Send portfolio link", "Edit…");
    expect(screen.getByText(/From meeting: 24 Nov 2026 — Intro call \(cannot be changed here\)/)).toBeTruthy();
    await user.type(screen.getByLabelText(/Description/), "Include the case study");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fx.updateFollowUp).toHaveBeenCalledWith(overdue.id, { description: "Include the case study" });
  });

  it("no duplicate warning for an unchanged title; a warning when the title changes to a duplicate", async () => {
    const twin = followUp({ entity_id: ada.id, title: "Book coffee chat", due_date: "2026-12-05" });
    renderSection(data([...ALL, twin]));
    await menu("Share case study", "Edit…");
    expect(screen.queryByText("Possible duplicate")).toBeNull();
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "book coffee chat");
    expect(screen.getByText("Possible duplicate")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save anyway" })).toBeTruthy();
  });

  it("a failed save keeps the edit and offers Retry", async () => {
    fx.updateFollowUp.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderSection();
    await user.click(group(/^No due date/));
    await menu("Read their article", "Edit…");
    await user.type(screen.getByLabelText("Title"), " again");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/not certain whether the change was saved/)).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Read their article again");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(unchanged(undated)).toBe(undated);
  });
});

describe("moving", () => {
  it("names the destination, keeps the meeting and leaves this Overview only after success", async () => {
    const answer = deferred<unknown>();
    fx.relinkFollowUp.mockReturnValueOnce(answer.promise);
    renderSection();
    await menu("Send portfolio link", "Move to another entry…");
    await user.click(screen.getByRole("combobox"));
    expect(screen.queryByRole("option", { name: /Ada Example/ })).toBeNull(); // current entry excluded
    await user.click(await screen.findByRole("option", { name: /Copperleaf Studio/ }));
    expect(screen.getByText("Company · Copperleaf Studio")).toBeTruthy();
    expect(screen.getByText("The link to the meeting it came from is kept.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Move to company" }));
    expect(fx.relinkFollowUp).toHaveBeenCalledWith(overdue.id, { entity_id: copperleaf.id, entity_kind: "company" });
    expect(screen.getAllByText("Send portfolio link").length).toBeGreaterThan(0); // still here while pending
    await act(async () => answer.resolve({ ok: true, data: { ...overdue, entity_id: copperleaf.id, entity_kind: "company" } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(screen.getByRole("region", { name: "Follow-ups" })).queryByText("Send portfolio link")).toBeNull();
    expect(unchanged(overdue)).toMatchObject({
      entity_id: copperleaf.id, meeting_note_id: intro.id, meeting_person_id: ada.id, title: overdue.title, due_date: overdue.due_date,
    });
  });

  it("a failed move keeps the follow-up where it was", async () => {
    fx.relinkFollowUp.mockResolvedValueOnce({ ok: false, kind: "retryable", message: "The database was busy and the change was not applied." });
    renderSection();
    await user.click(group(/^No due date/));
    await menu("Read their article", "Move to another entry…");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Bo Sample/ }));
    await user.click(screen.getByRole("button", { name: "Move to person" }));
    expect(await screen.findByText(/was busy/)).toBeTruthy();
    expect(unchanged(undated)).toBe(undated);
  });
});

describe("deleting one follow-up", () => {
  it("asks for confirmation and removes it after the server confirmed", async () => {
    fx.deleteFollowUp.mockResolvedValueOnce({ ok: true, data: null });
    renderSection();
    await menu("Book coffee chat", "Delete…");
    const confirm = screen.getByRole("alertdialog", { name: "Delete follow-up “Book coffee chat”?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(unchanged(today)).toBeUndefined();
    expect(router.refresh).toHaveBeenCalled();
    expect(screen.getByText("“Book coffee chat” deleted.")).toBeTruthy();
  });

  it("treats a confirmed not_found as already deleted", async () => {
    fx.deleteFollowUp.mockResolvedValueOnce({ ok: false, kind: "not_found", message: "This follow-up no longer exists." });
    renderSection();
    await menu("Book coffee chat", "Delete…");
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(unchanged(today)).toBeUndefined());
  });

  it.each([
    ["sign-in", () => fx.deleteFollowUp.mockResolvedValueOnce({ ok: false, kind: "unauthorized", message: "Your session has expired." }), /Sign in again/],
    ["network", () => fx.deleteFollowUp.mockRejectedValueOnce(new TypeError("Failed to fetch")), /not certain whether the follow-up was deleted/],
  ])("a %s failure is never treated as deleted", async (_label, arrange, message) => {
    arrange();
    renderSection();
    await menu("Book coffee chat", "Delete…");
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    expect(await within(screen.getByRole("alertdialog")).findByText(message)).toBeTruthy();
    expect(unchanged(today)).toBe(today);
  });
});

describe("deletion confirmations count follow-ups", () => {
  function renderDelete(kind: "person" | "company" | "task", id: string, d: WorkspaceData) {
    return render(
      <AutosaveProvider>
        <WorkspaceProvider initial={d}>
          <DeleteEntryDialog kind={kind} id={id} open onOpenChange={() => {}} onDeleted={() => {}} />
          <Probe />
        </WorkspaceProvider>
      </AutosaveProvider>,
    );
  }

  it("person: deleted follow-ups and kept follow-ups that lose the meeting link, counted separately", async () => {
    entries.deleteEntry.mockResolvedValueOnce({ ok: true, data: null });
    renderDelete("person", ada.id, data());
    const text = screen.getByRole("alertdialog").textContent!;
    expect(text).toContain("Its 5 follow-ups are deleted too.");
    expect(text).toContain("1 follow-up on other entries is kept; only its link to this person's meetings is removed.");
    expect(text).toContain("based on the data loaded in this tab");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(entries.deleteEntry).toHaveBeenCalled());
    await waitFor(() => expect(probe.data!.followUps).toHaveLength(1));
    const kept = probe.data!.followUps[0];
    expect(kept).toMatchObject({ id: companyFromIntro.id, meeting_note_id: null, meeting_person_id: null, updated_at: T });
  });

  it("omits follow-up text when nothing is affected", () => {
    renderDelete("company", copperleaf.id, data([overdue]));
    const text = screen.getByRole("alertdialog").textContent!;
    expect(text).not.toMatch(/follow-up/);
  });

  it("company: counts its follow-ups", () => {
    renderDelete("company", copperleaf.id, data());
    expect(screen.getByRole("alertdialog").textContent).toContain("Its 1 follow-up is deleted too.");
  });

  it("task with subtasks: keep counts only the task's own; subtree counts follow-ups, not tasks", () => {
    const t1 = task({ name: "Career pivot" });
    const t2 = task({ name: "Portfolio", parent_id: t1.id });
    const t3 = task({ name: "Case studies", parent_id: t2.id });
    const fus = [
      followUp({ entity_id: t1.id, entity_kind: "task", title: "Outline goals" }),
      followUp({ entity_id: t2.id, entity_kind: "task", title: "Pick projects" }),
      followUp({ entity_id: t3.id, entity_kind: "task", title: "Draft case A" }),
      followUp({ entity_id: t3.id, entity_kind: "task", title: "Draft case B" }),
    ];
    renderDelete("task", t1.id, workspace({ tasks: [t1, t2, t3], followUps: fus }));
    const text = screen.getByRole("alertdialog").textContent!;
    expect(text).toContain("Its own 1 follow-up is deleted; the subtasks keep theirs.");
    expect(text).toContain("removes all 3 tasks and their 0 connection(s) and notes, and 4 follow-ups linked to them.");
  });
});

describe("meeting deletion", () => {
  it("says how many follow-ups are kept without their meeting link, and keeps them", async () => {
    details.deleteNote.mockResolvedValueOnce({ ok: true, data: null });
    render(
      <AutosaveProvider>
        <WorkspaceProvider initial={data()}>
          <DetailsPanel kind="person" row={ada} onClose={() => {}} onSelect={() => {}} />
          <Probe />
        </WorkspaceProvider>
      </AutosaveProvider>,
    );
    await user.click(screen.getByRole("tab", { name: /Notes/ }));
    await user.click(screen.getByRole("button", { name: "Delete note" }));
    expect(screen.getByText(/2 follow-ups from this meeting are kept; only their link to the meeting is removed\./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Delete note" }));
    await waitFor(() => expect(details.deleteNote).toHaveBeenCalledWith(intro.id));
    await waitFor(() => expect(unchanged(overdue)!.meeting_note_id).toBeNull());
    expect(probe.data!.followUps).toHaveLength(ALL.length);
    expect(unchanged(companyFromIntro)).toMatchObject({ meeting_note_id: null, meeting_person_id: null, title: "Prepare questions" });
  });
});
