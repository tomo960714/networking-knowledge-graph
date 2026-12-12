// @vitest-environment jsdom
/**
 * Meeting preparation: the read-only view (identity, meeting summary and
 * history, follow-ups, relationships, notes, completed since the last
 * meeting), its print preparation (collapsed and "Show all" content stays in
 * the document, marked for print), the Prepare entry point in the person's
 * Overview (waits for pending saves), the page (generic not-found, single
 * load, errors propagate, narrow payload) and navigation. Fictional data;
 * "today" is fixed with a fake Date built from local parts.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { isValidElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FollowUpRow, PersonRow } from "@/lib/db/database.types";
import { selectPreparation, type PrepRecords } from "@/lib/meeting-prep/prepare";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, followUp, note, person, relationship, renderWithProviders, tag, task, workspace } from "./helpers";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
const nav = vi.hoisted(() => ({ pathname: "/people/x/prepare", notFound: vi.fn() }));
const entriesFx = vi.hoisted(() => ({
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));
const details = vi.hoisted(() => ({
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(), updateRelationship: vi.fn(),
  deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
}));
const fx = vi.hoisted(() => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), findFollowUps: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
const server = vi.hoisted(() => ({ requireSession: vi.fn(), loadWorkspace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => nav.pathname,
  notFound: () => {
    nav.notFound();
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/app/actions/entries", () => entriesFx);
vi.mock("@/app/actions/details", () => details);
vi.mock("@/app/actions/follow-ups", () => fx);
vi.mock("@/app/actions/auth", () => ({ signIn: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireSession: server.requireSession }));
vi.mock("@/lib/workspace/load", () => ({ loadWorkspace: server.loadWorkspace }));

const { MeetingPrepView } = await import("@/components/meeting-prep/prep-view");

// --- Fictional workspace (today = Mon 7 Dec 2026, local) --------------------------------------

const noor = person({
  name: "Noor Halvorsen", job_title: "Product Designer", contact_status: "met", is_networking_contact: true,
  linkedin_url: "https://www.linkedin.com/in/noor-example",
});
const ada = person({ name: "Ada Quist" });
const mila = person({ name: "Mila Novak" });
const teo = person({ name: "Teo Brandt" });
const zed = person({ name: "Zed Outsider" });
const quill = company({ name: "Quill Labs" });
const design = task({ name: "Design" });
const research = task({ name: "UX research", parent_id: design.id });
const deck = task({ name: "Pitch deck" });

const meeting = (who: PersonRow, note_date: string, p: Parameters<typeof note>[0] = {}) =>
  note({ entity_id: who.id, kind: "meeting", note_date, ...p });
const aug = meeting(noor, "2026-08-01", {
  topics: "Portfolio review", next_steps: "Send portfolio\nIntro to Mila", takeaways: null, body: "  ",
});
const may = meeting(noor, "2026-05-03", { topics: "Intro call", takeaways: "Prefers async updates" });
const future = meeting(noor, "2026-12-20", { topics: "Planned visit" });
const adaMeeting = meeting(ada, "2026-06-02", { topics: "Ada catch-up", takeaways: "Ada's private takeaway" });
const plain = (d: string, body: string) => note({ entity_id: noor.id, kind: "note", note_date: d, body });
const notes5 = ["2026-11-12", "2026-11-01", "2026-10-20", "2026-10-05", "2026-09-01"].map((d, i) => plain(d, `Note ${i + 1} text`));

const t = (key: string) => `type-${key}`;
const rels = [
  relationship({ source_id: ada.id, target_id: noor.id, type_id: t("recommended"), custom_label: null, source_note_id: adaMeeting.id, confidence: "confirmed" }),
  relationship({ source_id: ada.id, target_id: noor.id, type_id: t("introduced_me_to"), custom_label: null }),
  relationship({ source_id: noor.id, target_id: mila.id, type_id: t("recommended"), custom_label: null, description: "Strong in research ops" }),
  relationship({ source_id: noor.id, target_id: quill.id, target_kind: "company", type_id: t("works_at"), custom_label: null, confidence: "indicated" }),
  relationship({ source_id: noor.id, target_id: quill.id, target_kind: "company", type_id: null, custom_label: "Former contractor" }),
  relationship({ source_id: noor.id, target_id: research.id, target_kind: "task", type_id: t("has_expertise_in"), custom_label: null }),
  relationship({ source_id: teo.id, target_id: noor.id, type_id: t("worked_with"), custom_label: null, is_directed: false }),
  relationship({ source_id: ada.id, target_id: zed.id, type_id: t("knows"), custom_label: null, is_directed: false }),
];

const longText = `${"Bring the revised case study. ".repeat(12)}\nSecond line`;
const fus = {
  overdue: followUp({ entity_id: noor.id, title: "Send Noor the deck", due_date: "2026-12-03", description: longText }),
  elsewhere: followUp({
    entity_id: deck.id, entity_kind: "task", title: "Update pitch deck", due_date: "2027-03-01",
    meeting_note_id: aug.id, meeting_person_id: noor.id,
  }),
  viaAda: followUp({ entity_id: noor.id, title: "Thank Ada", meeting_note_id: adaMeeting.id, meeting_person_id: ada.id }),
  unrelated: followUp({ entity_id: zed.id, title: "Zed task", due_date: "2026-12-01" }),
  doneRecently: followUp({ entity_id: noor.id, title: "Shared portfolio", is_completed: true, completed_at: new Date(2026, 11, 5, 12).toISOString() }),
};
const fintech = tag({ name: "Fintech" });

const data = (p: Partial<WorkspaceData> = {}) =>
  workspace({
    people: [noor, ada, mila, teo, zed], companies: [quill], tasks: [design, research, deck],
    notes: [aug, may, future, adaMeeting, ...notes5], relationships: rels, followUps: Object.values(fus),
    tags: [fintech], entityTags: [{ owner_id: "u", entity_id: noor.id, entity_kind: "person", tag_id: fintech.id, created_at: "x" }],
    ...p,
  });
const recordsOf = (d: WorkspaceData = data(), id = noor.id) => selectPreparation(d, id)!;
const show = (records: PrepRecords = recordsOf()) => render(<MeetingPrepView records={records} />);

const user = userEvent.setup();
const region = (name: RegExp) => screen.getByRole("region", { name });
const hrefOf = (el: HTMLElement) => el.getAttribute("href");

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 7, 12, 0, 0));
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  for (const f of [...Object.values(entriesFx), ...Object.values(details), ...Object.values(fx), ...Object.values(server)]) f.mockReset();
  router.push.mockReset();
  nav.notFound.mockReset();
  nav.pathname = "/people/x/prepare";
});

// --- Identity, summary, navigation ------------------------------------------------------------

describe("identity and meeting summary", () => {
  it("shows only recorded person fields, tags and a safe LinkedIn link", () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Noor Halvorsen" })).toBeTruthy();
    expect(screen.getByText("Product Designer · Met · Networking contact")).toBeTruthy();
    expect(screen.getByText("Tags: Fintech")).toBeTruthy();
    const linkedin = screen.getByRole("link", { name: /LinkedIn/ });
    expect(hrefOf(linkedin)).toBe("https://www.linkedin.com/in/noor-example");
    expect(linkedin.getAttribute("target")).toBe("_blank");
    expect(linkedin.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText(/Meeting preparation · prepared 7 Dec 2026/)).toBeTruthy();
  });

  it("an unsafe LinkedIn value is not linked", () => {
    show(recordsOf(data({ people: [{ ...noor, linkedin_url: "javascript:alert(1)" }, ada, mila, teo, zed] })));
    expect(screen.queryByRole("link", { name: /LinkedIn/ })).toBeNull();
  });

  it("past and future meetings: last past meeting, elapsed days and future records separately", () => {
    show();
    expect(document.querySelector("[data-meeting-summary]")!.textContent).toBe(
      "3 meetings recorded · last 1 Aug 2026 (128 days ago) · 1 record dated in the future (earliest 20 Dec 2026)",
    );
  });

  it("only future-dated meetings: no past meeting recorded", () => {
    show(recordsOf(data({ notes: [future] })));
    expect(document.querySelector("[data-meeting-summary]")!.textContent).toBe(
      "No past meeting recorded · 1 meeting record · 1 record dated in the future (earliest 20 Dec 2026)",
    );
    expect(within(region(/^Most recent meeting/)).getByText(/No past meeting recorded\./)).toBeTruthy();
    expect(region(/^Dated in the future/)).toBeTruthy();
  });

  it("a new person: compact core states and one 'Not recorded yet' line, no empty cards", () => {
    const fresh = person({ name: "Rosa Lind" });
    show(recordsOf(workspace({ people: [fresh] }), fresh.id));
    expect(document.querySelector("[data-meeting-summary]")!.textContent).toBe("No meeting recorded.");
    expect(within(region(/^Open follow-ups/)).getByText("No open follow-ups.")).toBeTruthy();
    expect(within(region(/^Most recent meeting/)).getByText(/No meeting recorded\. Meeting details appear here/)).toBeTruthy();
    expect(screen.getAllByRole("region").map((r) => r.querySelector("h2")!.textContent)).toEqual([
      "Open follow-ups (0)", "Most recent meeting",
    ]);
    expect(screen.getByText(/Not recorded yet: recommendations or introductions, companies, capabilities, notes, other people\./)).toBeTruthy();
    expect(hrefOf(screen.getByRole("link", { name: "Rosa Lind’s details" }))).toBe(`/people?selected=${fresh.id}`);
  });

  it("Back to person is a fixed link to the person (not browser history)", () => {
    show();
    expect(hrefOf(screen.getByRole("link", { name: "Back to Noor Halvorsen" }))).toBe(`/people?selected=${noor.id}`);
  });

  it("ordinary notes never count as meetings", () => {
    show(recordsOf(data({ notes: notes5 })));
    expect(document.querySelector("[data-meeting-summary]")!.textContent).toBe("No meeting recorded.");
    expect(region(/^Notes/)).toBeTruthy();
  });
});

// --- Follow-ups --------------------------------------------------------------------------------

describe("open follow-ups", () => {
  it("lists direct and meeting-originated follow-ups once, grouped, with their real destinations", () => {
    show();
    const section = region(/^Open follow-ups \(3\)/);
    expect(within(section).queryByText("Zed task")).toBeNull();
    const [overdueList, dueList, undatedList] = within(section).getAllByRole("list");
    expect(overdueList.getAttribute("aria-label")).toBe("Overdue follow-ups");
    expect(within(overdueList).getByText("4 days overdue (due 3 Dec 2026)")).toBeTruthy(); // text, not colour only
    // Linked to a task, from a meeting with Noor: opens the task (where it is managed).
    expect(hrefOf(within(dueList).getByRole("link", { name: "Open task Pitch deck" }))).toBe(`/tasks?selected=${deck.id}`);
    expect(within(dueList).getByText("Due 1 Mar 2027")).toBeTruthy(); // not limited to 7 days
    expect(hrefOf(within(dueList).getByRole("link", { name: /From meeting with Noor Halvorsen: 1 Aug 2026/ }))).toBe(
      `/people?selected=${noor.id}&note=${aug.id}`,
    );
    // From Ada's meeting: the link opens Ada's meeting (its real owner).
    expect(hrefOf(within(undatedList).getByRole("link", { name: /From meeting with Ada Quist: 2 Jun 2026/ }))).toBe(
      `/people?selected=${ada.id}&note=${adaMeeting.id}`,
    );
  });

  it("long descriptions are shortened on screen with a toggle; the full text stays in the document", async () => {
    show();
    const text = screen.getByText((_, el) => el?.tagName === "P" && el.textContent === longText);
    expect(text.className).toContain("line-clamp-3");
    expect(text.className).toContain("print:line-clamp-none");
    const toggle = screen.getByRole("button", { name: "Show full description" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    expect(text.className).not.toContain("line-clamp-3 ");
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("is read-only: no checkboxes, menus or mutation calls", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    show();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Print or save as PDF" }));
    expect(print).toHaveBeenCalledTimes(1);
    for (const f of [...Object.values(entriesFx), ...Object.values(details), ...Object.values(fx)]) expect(f).not.toHaveBeenCalled();
    print.mockRestore();
  });
});

describe("completed since the last meeting", () => {
  const done = (i: number): FollowUpRow =>
    followUp({ entity_id: noor.id, title: `Done ${String(i).padStart(2, "0")}`, is_completed: true, completed_at: new Date(2026, 10, 10 + i, 12).toISOString() });

  it("is collapsed, inclusive of the meeting date, previews 10 and keeps all for print", async () => {
    const many = Array.from({ length: 13 }, (_, i) => done(i));
    const sameDay = followUp({ entity_id: noor.id, title: "Same day", is_completed: true, completed_at: new Date(2026, 7, 1, 9).toISOString() });
    const before = followUp({ entity_id: noor.id, title: "Before", is_completed: true, completed_at: new Date(2026, 6, 31, 18).toISOString() });
    show(recordsOf(data({ followUps: [...many, sameDay, before] })));
    const section = region(/^Completed since the last meeting \(14\)/);
    expect(within(section).getByText(/Completed from 1 Aug 2026 \(inclusive\)/)).toBeTruthy();
    const toggle = within(section).getByRole("button", { name: "Show 14 follow-ups completed since 1 Aug 2026" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const content = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(content.hidden).toBe(true);
    expect(content.hasAttribute("data-print-expand")).toBe(true);
    expect(within(content).getAllByRole("listitem", { hidden: true })).toHaveLength(14); // all in the document
    expect(within(content).queryByText("Before")).toBeNull();
    await user.click(toggle);
    const items = within(content).getAllByRole("listitem", { hidden: true });
    expect(items.filter((li) => !li.hidden)).toHaveLength(10);
    expect(items.slice(10).every((li) => li.hasAttribute("data-print-expand"))).toBe(true);
    expect(items[0].textContent).toMatch(/^Done 12/); // newest completion first
    expect(items[13].textContent).toMatch(/^Same day/);
    await user.click(within(section).getByRole("button", { name: "Show all 14 completed follow-ups" }));
    expect(items.every((li) => !li.hidden)).toBe(true);
    expect(document.activeElement).toBe(items[10]);
  });

  it("is omitted without a past meeting", () => {
    show(recordsOf(data({ notes: [future] })));
    expect(screen.queryByRole("region", { name: /Completed since/ })).toBeNull();
  });
});

// --- Meetings ------------------------------------------------------------------------------------

describe("meetings", () => {
  it("the most recent past meeting is expanded with its non-empty fields and line breaks", () => {
    show();
    const last = region(/^Most recent meeting/);
    expect(within(last).getByRole("heading", { level: 3, name: "1 Aug 2026 (128 days ago)" })).toBeTruthy();
    const terms = within(last).getAllByRole("term").map((d) => d.textContent);
    expect(terms).toEqual(["Topics discussed", "Next steps"]); // empty and whitespace-only fields hidden
    expect(within(last).getByText((_, el) => el?.tagName === "DD" && el.textContent === "Send portfolio\nIntro to Mila").className).toContain("whitespace-pre-line");
    expect(hrefOf(within(last).getByRole("link", { name: /Open meeting 1 Aug 2026/ }))).toBe(`/people?selected=${noor.id}&note=${aug.id}`);
  });

  it("earlier and future-dated meetings are accessible disclosures whose content stays in the document for print", async () => {
    show();
    const earlier = region(/^Earlier meetings \(1\)/);
    const button = within(earlier).getByRole("button", { name: "Meeting 3 May 2026 — Intro call" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const content = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(content.hidden).toBe(true); // not visible, not reachable by Tab
    expect(content.hasAttribute("data-print-expand")).toBe(true);
    expect(content.textContent).toContain("Prefers async updates");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(content.hidden).toBe(false);
    const futureSection = region(/^Dated in the future \(1\)/);
    expect(within(futureSection).getByText(/not treated as meetings that took place/)).toBeTruthy();
    expect(within(futureSection).getByRole("button", { name: "Meeting 20 Dec 2026 — Planned visit" })).toBeTruthy();
  });

  it("recalculates at local midnight (a future record becomes the last meeting on its date)", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 19, 23, 59, 58));
      show();
      expect(screen.getByRole("heading", { level: 3, name: "1 Aug 2026 (140 days ago)" })).toBeTruthy();
      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByRole("heading", { level: 3, name: "20 Dec 2026 (today)" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: /Dated in the future/ })).toBeNull();
    } finally {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, 7, 12, 0, 0));
    }
  });

  it("server rendering has no date-dependent content and the Print button starts disabled", () => {
    const html = renderToString(<MeetingPrepView records={recordsOf()} />);
    expect(html).toContain("Noor Halvorsen");
    expect(html).toContain("Loading meetings…");
    expect(html).not.toContain("128 days ago");
    expect(html).not.toContain("Send Noor the deck");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Print or save as PDF/);
  });
});

// --- Relationships and notes ---------------------------------------------------------------------

describe("relationships and notes", () => {
  it("recommendations and introductions: incoming and outgoing wording, confidence, the referrer's meeting", () => {
    show();
    const section = region(/^Recommendations and introductions/);
    const incoming = within(section).getByRole("list", { name: "Who recommended or introduced Noor Halvorsen" });
    expect(within(incoming).getAllByRole("link", { name: "Ada Quist" })).toHaveLength(1); // grouped
    expect(incoming.textContent).toContain("Ada Quist recommended Noor Halvorsen · Confidence: Confirmed");
    expect(incoming.textContent).toContain("Ada Quist introduced you to Noor Halvorsen · Confidence: Hypothesis");
    expect(hrefOf(within(incoming).getByRole("link", { name: /Recorded from meeting with Ada Quist/ }))).toBe(
      `/people?selected=${ada.id}&note=${adaMeeting.id}`,
    );
    const outgoing = within(section).getByRole("list", { name: "Whom Noor Halvorsen recommended or introduced" });
    expect(outgoing.textContent).toContain("Noor Halvorsen recommended Mila Novak · Confidence: Hypothesis");
    expect(outgoing.textContent).toContain("Strong in research ops");
    expect(within(section).getByText(/does not mean that an introduction or contact took place/)).toBeTruthy();
  });

  it("companies and capabilities: grouped per counterpart with labels, direction, confidence and hierarchy", () => {
    show();
    const companies = region(/^Companies \(1\)/);
    expect(hrefOf(within(companies).getByRole("link", { name: "Quill Labs" }))).toBe(`/companies?selected=${quill.id}`);
    expect(companies.textContent).toContain("Works at · Direction: Noor Halvorsen → Quill Labs · Confidence: Indicated");
    expect(companies.textContent).toContain("Former contractor · Direction: Noor Halvorsen → Quill Labs · Confidence: Hypothesis");
    const capabilities = region(/^Capabilities \(1\)/);
    expect(capabilities.textContent).toContain("Design › UX research");
    expect(hrefOf(within(capabilities).getByRole("link", { name: "UX research" }))).toBe(`/tasks?selected=${research.id}`);
    expect(capabilities.textContent).toContain("Has expertise in · Direction: Noor Halvorsen → UX research");
  });

  it("other people: non-referral relationships, first 10 groups, all available for print", async () => {
    const others = Array.from({ length: 12 }, (_, i) => person({ name: `Contact ${String(i + 1).padStart(2, "0")}` }));
    const knows = others.map((o) => relationship({ source_id: noor.id, target_id: o.id, type_id: t("knows"), custom_label: null, is_directed: false }));
    show(recordsOf(data({ people: [noor, ...others], relationships: knows })));
    const section = region(/^Other people \(12\)/);
    const items = within(section).getAllByRole("listitem", { hidden: true });
    expect(items).toHaveLength(12);
    expect(items.filter((li) => li.hidden)).toHaveLength(2);
    expect(items.slice(10).every((li) => li.hasAttribute("data-print-expand"))).toBe(true);
    expect(items[0].textContent).toContain("Knows · Confidence: Hypothesis"); // undirected: no arrow
    await user.click(within(section).getByRole("button", { name: "Show all 12 people" }));
    expect(items.every((li) => !li.hidden)).toBe(true);
    expect(document.activeElement).toBe(items[10]);
  });

  it("notes: the 3 most recent in full, the rest behind Show all (kept for print), each linking to the note", async () => {
    show();
    const section = region(/^Notes \(5\)/);
    const items = within(section).getAllByRole("listitem", { hidden: true });
    expect(items.map((li) => li.hidden)).toEqual([false, false, false, true, true]);
    expect(items[0].textContent).toContain("Note 1 text");
    expect(items[4].textContent).toContain("Note 5 text");
    expect(hrefOf(within(items[0]).getByRole("link", { name: "Open note from 12 Nov 2026" }))).toBe(
      `/people?selected=${noor.id}&note=${notes5[0].id}`,
    );
    await user.click(within(section).getByRole("button", { name: "Show all 5 notes" }));
    expect(items.every((li) => !li.hidden)).toBe(true);
  });

  it("print markers: the root, the scroll container, and screen-only controls hidden in print", () => {
    show();
    expect(document.querySelector("[data-prep-root]")).toBeTruthy();
    expect(document.querySelector("[data-prep-scroll]")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to Noor Halvorsen" }).closest(".print\\:hidden")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print or save as PDF" }).closest(".print\\:hidden")).toBeTruthy();
    for (const b of screen.getAllByRole("button", { name: /^Meeting / })) expect(b.className).toContain("print:hidden");
    expect(screen.getByText(/Prints everything on this page, including collapsed sections/)).toBeTruthy();
  });

  it("the client payload contains no unrelated records or other people's meeting content", () => {
    const json = JSON.stringify(recordsOf());
    for (const absent of ["Zed", fus.unrelated.id, "Ada's private takeaway"]) expect(json).not.toContain(absent);
  });
});

// --- Entry points --------------------------------------------------------------------------------

describe("entry points", () => {
  it("Person Overview: Prepare for meeting links to the preparation page", async () => {
    const { DetailsPanel } = await import("@/components/entries/details-panel");
    renderWithProviders(<DetailsPanel kind="person" row={noor} onClose={() => {}} onSelect={() => {}} />, data());
    const link = screen.getByRole("link", { name: "Prepare for meeting" });
    expect(hrefOf(link)).toBe(`/people/${noor.id}/prepare`);
  });

  it("waits for a pending field save before opening, and stays on the person if it fails", async () => {
    const { DetailsPanel } = await import("@/components/entries/details-panel");
    let resolveSave!: (v: unknown) => void;
    entriesFx.updateEntry.mockReturnValueOnce(new Promise((r) => (resolveSave = r)));
    renderWithProviders(<DetailsPanel kind="person" row={noor} onClose={() => {}} onSelect={() => {}} />, data());
    const jobTitle = screen.getByLabelText("Job title");
    await user.clear(jobTitle);
    await user.type(jobTitle, "Design Lead");
    await user.click(screen.getByRole("link", { name: "Prepare for meeting" })); // blurs the field: the save starts
    expect(entriesFx.updateEntry).toHaveBeenCalledWith("person", noor.id, { job_title: "Design Lead" });
    expect(router.push).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Saving changes…" })).toBeTruthy();
    await act(async () => resolveSave({ ok: true, data: { ...noor, job_title: "Design Lead" } }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/people/${noor.id}/prepare`));

    router.push.mockReset();
    entriesFx.updateEntry.mockResolvedValueOnce({ ok: false, kind: "retryable", message: "The change was not applied." });
    await user.clear(jobTitle);
    await user.type(jobTitle, "Head of Design");
    await user.click(screen.getByRole("link", { name: "Prepare for meeting" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Prepare for meeting" })).toBeTruthy());
    expect(router.push).not.toHaveBeenCalled();
  });

  it("navigation: no new item; People is highlighted on the preparation page", async () => {
    nav.pathname = `/people/${noor.id}/prepare`;
    const { AppShell } = await import("@/components/shell/app-shell");
    render(<AppShell email={null}><p>content</p></AppShell>);
    const links = within(within(screen.getByRole("navigation", { name: "Main" })).getByRole("list")).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Dashboard", "Network", "Tasks", "Companies", "People"]);
    expect(links.find((l) => l.textContent === "People")!.getAttribute("aria-current")).toBe("page");
  });
});

// --- The page -----------------------------------------------------------------------------------

describe("the page", () => {
  const page = async (personId: string) => {
    const { default: PreparePage } = await import("@/app/(app)/people/[personId]/prepare/page");
    return PreparePage({ params: Promise.resolve({ personId }) });
  };
  beforeEach(() => server.requireSession.mockResolvedValue({ db: { fake: true }, userId: "u", email: null }));

  it("loads the workspace once and passes only the selected person's records to the view", async () => {
    server.loadWorkspace.mockResolvedValueOnce(data());
    const element = (await page(noor.id)) as ReactElement<{ records: PrepRecords }>;
    expect(server.loadWorkspace).toHaveBeenCalledTimes(1);
    expect(server.loadWorkspace).toHaveBeenCalledWith({ fake: true }, "person");
    expect(isValidElement(element)).toBe(true);
    expect(element.props.records.person.id).toBe(noor.id);
    expect(JSON.stringify(element.props)).not.toContain("Zed");
  });

  it.each([
    ["a missing person", "00000000-0000-4000-8000-0000000fffff"],
    ["a person of another account (not returned by RLS)", "00000000-0000-4000-8000-00000000abcd"],
    ["an invalid id", "../../tasks"],
  ])("%s gets the same generic not-found", async (_, id) => {
    server.loadWorkspace.mockResolvedValueOnce(data());
    await expect(page(id)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(nav.notFound).toHaveBeenCalledTimes(1);
  });

  it("a failed load propagates as an error (never an empty page)", async () => {
    server.loadWorkspace.mockRejectedValueOnce(new Error("unavailable"));
    await expect(page(noor.id)).rejects.toThrow("unavailable");
    expect(nav.notFound).not.toHaveBeenCalled();
  });

  it("the not-found page reveals nothing and links to People", async () => {
    const { default: NotFound } = await import("@/app/(app)/people/[personId]/prepare/not-found");
    render(<NotFound />);
    expect(screen.getByRole("heading", { name: "Person not found" })).toBeTruthy();
    expect(hrefOf(screen.getByRole("link", { name: "Go to People" }))).toBe("/people");
  });
});
