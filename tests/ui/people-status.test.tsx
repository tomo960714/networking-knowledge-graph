// @vitest-environment jsdom
/**
 * People page: "Group by status" and the URL status filter (?status=…),
 * rendered as the real PeopleSection with a live address bar: the mocked
 * useSearchParams follows window.location, like Next.js does for History API
 * changes.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTACT_STATUSES, type ContactStatus } from "@/lib/db/constants";
import { person, renderWithProviders, tag, workspace } from "./helpers";

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search, () => "")),
  usePathname: () => "/people",
}));
const updateEntry = vi.fn();
vi.mock("@/app/actions/entries", () => ({
  updateEntry: (...args: unknown[]) => updateEntry(...args),
  createEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));
// The details panel now includes follow-ups; their actions are not used here.
vi.mock("@/app/actions/follow-ups", () => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
vi.mock("@/app/actions/details", () => ({
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(),
  updateRelationship: vi.fn(), deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(),
  deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
}));

const { PeopleSection } = await import("@/components/entries/lists");

// The History API notifies the mocked useSearchParams, as Next.js does.
const realPush = window.history.pushState.bind(window.history);
const realReplace = window.history.replaceState.bind(window.history);
beforeAll(() => {
  window.history.pushState = (...args: Parameters<History["pushState"]>) => { realPush(...args); notify(); };
  window.history.replaceState = (...args: Parameters<History["replaceState"]>) => { realReplace(...args); notify(); };
  window.addEventListener("popstate", notify);
});
afterAll(() => {
  window.history.pushState = realPush;
  window.history.replaceState = realReplace;
  window.removeEventListener("popstate", notify);
});

const go = (path: string) => act(() => window.history.pushState(null, "", path));
const search = () => new URLSearchParams(window.location.search);

const vip = tag({ name: "Mentor" });
const people = {
  ann: person({ name: "Ann Archer", contact_status: "met", job_title: "Data lead" }),
  ben: person({ name: "Ben Brook", contact_status: "identified" }),
  cid: person({ name: "Cid Carter", contact_status: "connected" }),
  dee: person({ name: "Dee Dalton", contact_status: "met" }),
  eve: person({ name: "Eve Evans", contact_status: "contacted" }),
  fay: person({ name: "Fay Field", contact_status: "recommended", job_title: "Engineer" }),
  gus: person({ name: "Gus Grant", contact_status: "identified" }),
};
const data = () =>
  workspace({
    people: Object.values(people),
    tags: [vip],
    entityTags: [{ owner_id: "u", entity_id: people.ann.id, entity_kind: "person", tag_id: vip.id, created_at: "2026-01-01T00:00:00Z" }],
  });

const render = () => renderWithProviders(<PeopleSection />, data());
const names = (list: HTMLElement) =>
  within(list).getAllByRole("button").map((b) => b.querySelector(".font-medium")?.firstChild?.textContent);
const groupHeadings = () => screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const groupToggle = () => screen.getByRole("button", { name: "Group by status" });
const statusFilter = () => screen.getByRole("combobox", { name: "Filter by contact status" });

async function chooseOption(user: ReturnType<typeof userEvent.setup>, combobox: HTMLElement, name: string) {
  await user.click(combobox);
  await user.click(await screen.findByRole("option", { name }));
}

beforeEach(() => {
  updateEntry.mockReset();
  realReplace(null, "", "/people");
});

describe("People: flat list (default, unchanged)", () => {
  it("lists everyone alphabetically with status badges, no group headings", () => {
    render();
    expect(groupToggle().getAttribute("aria-pressed")).toBe("false");
    expect(statusFilter().textContent).toContain("All statuses");
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual([
      "Ann Archer", "Ben Brook", "Cid Carter", "Dee Dalton", "Eve Evans", "Fay Field", "Gus Grant",
    ]);
    expect(groupHeadings()).toEqual([]);
  });

  it("search still matches name, job title, status and tag", async () => {
    const user = userEvent.setup();
    render();
    const box = screen.getByRole("searchbox", { name: "Search people" });
    for (const [q, expected] of [["engineer", ["Fay Field"]], ["mentor", ["Ann Archer"]], ["connected", ["Cid Carter"]]] as const) {
      await user.clear(box);
      await user.type(box, q);
      expect(names(screen.getByRole("list", { name: "People" }))).toEqual(expected);
    }
    await user.clear(box);
    await user.type(box, "nobody");
    expect(screen.getByText("No person matches “nobody”.")).toBeTruthy();
  });
});

describe("Group by status", () => {
  it("groups in the fixed status order with counts; the toggle sets and clears ?group=status", async () => {
    const user = userEvent.setup();
    render();
    await user.click(groupToggle());
    expect(search().get("group")).toBe("status");
    expect(groupToggle().getAttribute("aria-pressed")).toBe("true");
    expect(groupHeadings()).toEqual([
      "Identified 2 people", "Recommended 1 person", "Contacted 1 person", "Connected 1 person", "Met 2 people",
    ]);
    expect(names(screen.getByRole("list", { name: "Identified people" }))).toEqual(["Ben Brook", "Gus Grant"]);
    expect(names(screen.getByRole("list", { name: "Met people" }))).toEqual(["Ann Archer", "Dee Dalton"]);
    expect(screen.queryByRole("list", { name: "People" })).toBeNull();

    await user.click(groupToggle());
    expect(search().has("group")).toBe(false);
    expect(groupHeadings()).toEqual([]);
    expect(screen.getByRole("list", { name: "People" })).toBeTruthy();
  });

  it.each(CONTACT_STATUSES)("puts a %s person in that group only", (status: ContactStatus) => {
    const only = person({ name: "Solo", contact_status: status });
    window.history.replaceState(null, "", "/people?group=status");
    renderWithProviders(<PeopleSection />, workspace({ people: [only] }));
    const label = { identified: "Identified", recommended: "Recommended", contacted: "Contacted", connected: "Connected", met: "Met" }[status];
    expect(groupHeadings()).toEqual([`${label} 1 person`]);
    expect(names(screen.getByRole("list", { name: `${label} people` }))).toEqual(["Solo"]);
  });

  it("combines with search: only matching people, empty groups hidden, counts follow", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/people?group=status");
    render();
    const box = screen.getByRole("searchbox", { name: "Search people" });
    await user.type(box, "da");
    expect(groupHeadings()).toEqual(["Met 2 people"]); // Ann (job title "Data lead"), Dee Dalton
    await user.clear(box);
    await user.type(box, "g");
    expect(groupHeadings()).toEqual(["Identified 1 person", "Recommended 1 person"]); // Gus Grant, Fay (Engineer)
    expect(names(screen.getByRole("list", { name: "Recommended people" }))).toEqual(["Fay Field"]);
  });

  it("opening a person keeps the grouping and the details panel shows them", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/people?group=status");
    render();
    await user.click(within(screen.getByRole("list", { name: "Contacted people" })).getByRole("button", { name: /Eve Evans/ }));
    expect(search().get("selected")).toBe(people.eve.id);
    expect(search().get("group")).toBe("status");
    expect(within(screen.getByRole("region", { name: "Person details" })).getByRole("heading", { name: "Eve Evans" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Contacted people" })).getByRole("button", { name: /Eve Evans/ }).getAttribute("aria-current")).toBe("true");
  });

  it("a successful status change moves the person to the new group", async () => {
    updateEntry.mockImplementation(async (_kind: string, _id: string, patch: object) => ({
      ok: true, data: { ...people.eve, ...patch, updated_at: new Date().toISOString() },
    }));
    const user = userEvent.setup();
    window.history.replaceState(null, "", `/people?group=status&selected=${people.eve.id}`);
    render();
    await chooseOption(user, screen.getByRole("combobox", { name: "Contact status" }), "Met");
    await waitFor(() => expect(groupHeadings()).toContain("Met 3 people"));
    expect(updateEntry).toHaveBeenCalledWith("person", people.eve.id, { contact_status: "met" });
    expect(screen.queryByRole("list", { name: "Contacted people" })).toBeNull();
    expect(names(screen.getByRole("list", { name: "Met people" }))).toEqual(["Ann Archer", "Dee Dalton", "Eve Evans"]);
  });

  it("a failed status change leaves the grouping as it was", async () => {
    updateEntry.mockResolvedValue({ ok: false, kind: "unknown", message: "Server error" });
    const user = userEvent.setup();
    window.history.replaceState(null, "", `/people?group=status&selected=${people.eve.id}`);
    render();
    await chooseOption(user, screen.getByRole("combobox", { name: "Contact status" }), "Met");
    await waitFor(() => expect(updateEntry).toHaveBeenCalled());
    expect(groupHeadings()).toContain("Contacted 1 person");
    expect(groupHeadings()).toContain("Met 2 people");
  });
});

describe("URL status filter (?status=)", () => {
  it.each(CONTACT_STATUSES)("/people?status=%s shows only people with that status", (status) => {
    window.history.replaceState(null, "", `/people?status=${status}`);
    render();
    const expected = Object.values(people).filter((p) => p.contact_status === status).map((p) => p.name).sort();
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual(expected);
    expect(statusFilter().textContent).not.toContain("All statuses");
  });

  it("works with search, and says so when nothing matches", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/people?status=met");
    render();
    const box = screen.getByRole("searchbox", { name: "Search people" });
    await user.type(box, "dee");
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual(["Dee Dalton"]);
    await user.clear(box);
    await user.type(box, "fay");
    expect(screen.getByText("No person with status Met matches “fay”.")).toBeTruthy();
  });

  it("an empty status shows a message and a way back to everyone", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/people?status=met");
    renderWithProviders(<PeopleSection />, workspace({ people: [people.ben] }));
    expect(screen.getByText("No people with status Met.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show all statuses" }));
    expect(search().has("status")).toBe(false);
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual(["Ben Brook"]);
  });

  it("an invalid value does not crash: everyone is shown with a notice that can remove it", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/people?status=bogus&group=status");
    render();
    expect(screen.getByRole("status").textContent).toContain("Unknown status “bogus”");
    expect(groupHeadings()).toHaveLength(5);
    expect(statusFilter().textContent).toContain("All statuses");
    await user.click(screen.getByRole("button", { name: "Remove from address" }));
    expect(search().has("status")).toBe(false);
    expect(search().get("group")).toBe("status");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the filter control sets, changes and removes ?status=, keeping other parameters", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", `/people?selected=${people.ann.id}`);
    render();
    await chooseOption(user, statusFilter(), "Connected");
    expect(search().get("status")).toBe("connected");
    expect(search().get("selected")).toBe(people.ann.id);
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual(["Cid Carter"]);
    await chooseOption(user, statusFilter(), "All statuses");
    expect(search().has("status")).toBe(false);
    expect(names(screen.getByRole("list", { name: "People" }))).toHaveLength(7);
  });

  it("selecting and closing a person keeps the filter; Back restores the previous filter", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/people?status=identified");
    render();
    await user.click(screen.getByRole("button", { name: /Gus Grant/ }));
    expect(search().get("status")).toBe("identified");
    expect(search().get("selected")).toBe(people.gus.id);
    await user.click(screen.getByRole("button", { name: "Close details" }));
    expect(search().get("status")).toBe("identified");
    expect(search().has("selected")).toBe(false);

    await go("/people?status=met");
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual(["Ann Archer", "Dee Dalton"]);
    await act(async () => {
      window.history.back();
      await new Promise((r) => window.addEventListener("popstate", r, { once: true }));
    });
    expect(search().get("status")).toBe("identified");
    expect(names(screen.getByRole("list", { name: "People" }))).toEqual(["Ben Brook", "Gus Grant"]);
  });

  it("a person whose status changes away from the filter leaves the list; their details stay open", async () => {
    updateEntry.mockImplementation(async (_kind: string, _id: string, patch: object) => ({
      ok: true, data: { ...people.ben, ...patch, updated_at: new Date().toISOString() },
    }));
    const user = userEvent.setup();
    window.history.replaceState(null, "", `/people?status=identified&selected=${people.ben.id}`);
    render();
    await chooseOption(user, screen.getByRole("combobox", { name: "Contact status" }), "Contacted");
    await waitFor(() => expect(names(screen.getByRole("list", { name: "People" }))).toEqual(["Gus Grant"]));
    expect(within(screen.getByRole("region", { name: "Person details" })).getByRole("heading", { name: "Ben Brook" })).toBeTruthy();
    expect(search().get("status")).toBe("identified");
  });
});

describe("keyboard and labels", () => {
  it("the toggle and filter are reachable and operable by keyboard", async () => {
    const user = userEvent.setup();
    render();
    groupToggle().focus();
    await user.keyboard("{Enter}");
    expect(search().get("group")).toBe("status");
    await user.keyboard(" ");
    expect(search().has("group")).toBe(false);
    statusFilter().focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("option", { name: "Recommended" }));
    expect(search().get("status")).toBe("recommended");
  });
});
