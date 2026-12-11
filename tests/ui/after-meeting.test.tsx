// @vitest-environment jsdom
/**
 * The "After this meeting" workflow, rendered with the real meeting card
 * (NotesTab), workspace and autosave providers: entry gating on the
 * meeting's autosave, the new-meeting hint, suggestion selection and batch
 * creation, uncertain outcomes and authoritative reconciliation, duplicate
 * acknowledgement, Mark as Met through the shared autosave controller,
 * recommendations (incl. partial failure), referrer thank-yous, independent
 * outcomes, workspace refreshes, deletions and discard protection.
 * Server Actions are mocked; all names are fictional.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { WorkspaceProvider, useWorkspace } from "@/components/workspace/workspace-provider";
import { AutosaveRegistry } from "@/lib/autosave/registry";
import type { FollowUpRow, NoteRow, PersonRow } from "@/lib/db/database.types";
import type { FollowUpCreateInput } from "@/lib/validation/follow-ups";
import type { WorkspaceData } from "@/lib/workspace/types";
import { BUILTIN_TYPES, company, followUp, note, person, relationship, workspace } from "./helpers";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
const fx = vi.hoisted(() => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), findFollowUps: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
const details = vi.hoisted(() => ({
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(),
  updateRelationship: vi.fn(), deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(),
  deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
}));
const entriesFx = vi.hoisted(() => ({
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));
vi.mock("@/app/actions/follow-ups", () => fx);
vi.mock("@/app/actions/details", () => details);
vi.mock("@/app/actions/entries", () => entriesFx);

const { NotesTab } = await import("@/components/notes/notes-tab");
const { AfterMeetingProvider } = await import("@/components/after-meeting/after-meeting-provider");

// --- Fixtures --------------------------------------------------------------------

const T = "2026-12-03T10:00:00Z";
const typeId = (key: string) => BUILTIN_TYPES.find((t) => t.key === key)!.id;
const noor = person({ name: "Noor Halvorsen", contact_status: "contacted" });
const teo = person({ name: "Teo Brandt" });
const ada = person({ name: "Ada Quist" });
const quill = company({ name: "Quillfeather Labs" });
const NOOR = { id: noor.id, kind: "person" as const, name: noor.name };
const meetingWith = (next_steps: string | null, p: Partial<NoteRow> = {}) =>
  note({ entity_id: noor.id, kind: "meeting", note_date: "2026-12-02", topics: "Pilot scope", next_steps, ...p });

const stored = (i: FollowUpCreateInput, p: Partial<FollowUpRow> = {}): FollowUpRow => ({
  ...i, owner_id: "u", is_completed: false, completed_at: null, meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});
const fail = (kind: string, message = `${kind} message`, fieldErrors?: Record<string, string>) => ({ ok: false, kind, message, fieldErrors });
const created = async (items: FollowUpCreateInput[]) => ({ ok: true, data: items.map((i) => stored(i)) });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const probe: { data: WorkspaceData | null } = { data: null };
function Probe() {
  const { data } = useWorkspace();
  useEffect(() => {
    probe.data = data;
  });
  return null;
}

function setup(data: WorkspaceData) {
  const registry = new AutosaveRegistry();
  const ui = (d: WorkspaceData) => (
    <AutosaveProvider registry={registry}>
      <WorkspaceProvider initial={d}>
        <AfterMeetingProvider person={NOOR}>
          <NotesTab entity={{ id: noor.id, kind: "person" }} />
        </AfterMeetingProvider>
        <Probe />
      </WorkspaceProvider>
    </AutosaveProvider>
  );
  const result = render(ui(data));
  return { registry, refresh: (d: WorkspaceData) => result.rerender(ui(d)) };
}

const user = userEvent.setup();
const sentBatch = (call = 0) => fx.createFollowUps.mock.calls[call][0] as FollowUpCreateInput[];
const dialog = () => screen.getByRole("dialog", { name: "After this meeting" });
const rows = () => within(dialog()).getAllByRole("group", { name: /^Follow-up \d+/ });
const rowNamed = (name: RegExp) => within(dialog()).getByRole("group", { name });
const inDialog = () => within(dialog());
const createButton = () => inDialog().getByRole("button", { name: /^(Create|Retry)( anyway)? ?(\(\d+\)|\d+ follow-ups?)/ });
const footerClose = () => inDialog().getByRole("button", { name: "Close" });

async function openWorkflow() {
  await user.click(screen.getByRole("button", { name: /After this meeting/ }));
  return screen.findByRole("dialog", { name: "After this meeting" });
}

function scenario(nextSteps: string | null = "- Email Teo the pilot summary\n- Book the follow-up demo", extra: Partial<WorkspaceData> = {}) {
  const meeting = meetingWith(nextSteps);
  const data = workspace({ people: [noor, teo, ada], companies: [quill], notes: [meeting], ...extra });
  return { meeting, data };
}

beforeEach(() => {
  for (const f of [...Object.values(fx), ...Object.values(details), ...Object.values(entriesFx)]) f.mockReset();
  router.refresh.mockReset();
  probe.data = null;
});

// --- Entry points ------------------------------------------------------------------

describe("opening the workflow", () => {
  it("is offered on the meeting card and never opens by itself", async () => {
    const { meeting, data } = scenario();
    setup(data);
    expect(screen.queryByRole("dialog")).toBeNull();
    const d = await openWorkflow();
    expect(within(d).getByText(/Meeting with/).textContent).toContain("Noor Halvorsen");
    // The original text is shown unchanged on request.
    await user.click(within(d).getByRole("button", { name: "Next steps as written in the meeting" }));
    expect(within(d).getByText((_, el) => el?.tagName === "P" && el.textContent === meeting.next_steps)).toBeTruthy();
    expect(details.updateNote).not.toHaveBeenCalled();
  });

  it("works for a meeting without next steps (manual follow-ups only)", async () => {
    const { data } = scenario(null);
    setup(data);
    const d = await openWorkflow();
    expect(within(d).getByText(/This meeting has no next steps recorded/)).toBeTruthy();
    expect(within(d).queryAllByRole("group", { name: /^Follow-up/ })).toHaveLength(0);
    await user.click(within(d).getByRole("button", { name: "Add follow-up" }));
    expect(rows()).toHaveLength(1);
    expect(document.activeElement).toBe(within(rows()[0]).getByLabelText("Title"));
  });

  it("cannot be opened while the meeting is saving, and then uses the SAVED next steps", async () => {
    const { meeting, data } = scenario("- Old step");
    const save = deferred<unknown>();
    details.updateNote.mockReturnValue(save.promise);
    setup(data);
    const textarea = screen.getByLabelText("Next steps");
    await user.clear(textarea);
    await user.type(textarea, "- Draft step");
    const open = screen.getByRole("button", { name: /After this meeting/ });
    expect(open.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Saving the meeting/)).toBeTruthy();
    fireEvent.blur(textarea);
    await act(async () => save.resolve({ ok: true, data: { ...meeting, next_steps: "- Draft step", updated_at: "2026-12-03T11:00:00Z" } }));
    await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
    await openWorkflow();
    expect(rows().map((r) => (within(r).getByLabelText("Title") as HTMLInputElement).value)).toEqual(["Draft step"]);
  });

  it("explains a failed meeting save and stays closed until it is saved", async () => {
    const { data } = scenario("- Step");
    details.updateNote.mockResolvedValue(fail("unavailable", "No response"));
    setup(data);
    const textarea = screen.getByLabelText("Next steps");
    await user.type(textarea, " more");
    fireEvent.blur(textarea);
    expect(await screen.findByText(/were not saved\. Retry saving them first/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /After this meeting/ }).hasAttribute("disabled")).toBe(true);
  });

  it("a NEW meeting offers a dismissible hint after its next steps are saved; dismissing changes nothing", async () => {
    const data = workspace({ people: [noor, teo] });
    const fresh = meetingWith(null);
    details.createNote.mockResolvedValue({ ok: true, data: fresh });
    details.updateNote.mockImplementation(async (_n: unknown, patch: Partial<NoteRow>) => ({
      ok: true, data: { ...fresh, ...patch, updated_at: "2026-12-03T11:00:00Z" },
    }));
    setup(data);
    await user.click(screen.getByRole("button", { name: "Add meeting" }));
    const textarea = await screen.findByLabelText("Next steps");
    expect(screen.queryByText(/Next steps saved/)).toBeNull();
    await user.type(textarea, "- Send the brief");
    fireEvent.blur(textarea);
    expect(await screen.findByText(/Next steps saved/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull(); // offered, not opened
    const calls = details.updateNote.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Dismiss this suggestion" }));
    expect(screen.queryByText(/Next steps saved/)).toBeNull();
    expect(details.updateNote.mock.calls.length).toBe(calls);
    // The workflow stays available from the card.
    await openWorkflow();
    expect(rows()).toHaveLength(1);
  });

  it("an existing meeting shows no hint", async () => {
    const { data } = scenario();
    setup(data);
    expect(screen.queryByText(/Next steps saved/)).toBeNull();
  });
});

// --- Suggestions, selection and creation -------------------------------------------------

describe("creating follow-ups from suggestions", () => {
  it("selects the suggestions by default and creates them in ONE call linked to the meeting", async () => {
    const { meeting, data } = scenario();
    fx.createFollowUps.mockImplementation(created);
    const { registry } = setup(data);
    await openWorkflow();
    expect(rows().map((r) => (within(r).getByRole("checkbox") as HTMLElement).getAttribute("aria-checked"))).toEqual(["true", "true"]);
    expect(inDialog().getByText("2 of 2 selected · at most 50 at a time")).toBeTruthy();
    await user.click(createButton());
    await waitFor(() => expect(inDialog().getAllByText("Created 2 follow-ups.").length).toBeGreaterThanOrEqual(2)); // panel + summary
    expect(fx.createFollowUps).toHaveBeenCalledTimes(1);
    const items = sentBatch();
    expect(items.map((i) => [i.title, i.entity_id, i.meeting_note_id, i.meeting_person_id])).toEqual([
      ["Email Teo the pilot summary", noor.id, meeting.id, noor.id],
      ["Book the follow-up demo", noor.id, meeting.id, noor.id],
    ]);
    expect(new Set(items.map((i) => i.id)).size).toBe(2);
    expect(probe.data!.followUps.map((f) => f.id)).toEqual(items.map((i) => i.id));
    for (const r of rows()) expect(within(r).getByText("Created")).toBeTruthy();
    expect(inDialog().getAllByText("Created 2 follow-ups.").length).toBeGreaterThan(0);
    expect(registry.hasAnythingUnsaved()).toBe(false);
    // Created rows are never submitted again; the button counts only what is left.
    expect(createButton().textContent).toMatch(/Create 0 follow-ups/);
  });

  it("edits title, description, due date and linked entry before creating; the meeting is read-only", async () => {
    const { data } = scenario("- Research the lab");
    fx.createFollowUps.mockImplementation(created);
    setup(data);
    await openWorkflow();
    const row = rows()[0];
    await user.clear(within(row).getByLabelText("Title"));
    await user.type(within(row).getByLabelText("Title"), "Research Quillfeather");
    await user.click(within(row).getByRole("button", { name: /Show details/ }));
    await user.type(within(row).getByLabelText(/Description/), "Funding history");
    fireEvent.change(within(row).getByLabelText(/Due date/), { target: { value: "2027-01-15" } });
    await user.click(within(row).getByRole("combobox", { name: "Linked entry" }));
    await user.click(await screen.findByRole("option", { name: /Quillfeather Labs/ }));
    expect(within(row).getByText(/From meeting: .* \(cannot be changed\)/)).toBeTruthy();
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    expect(sentBatch()[0]).toMatchObject({
      title: "Research Quillfeather", description: "Funding history", due_date: "2027-01-15", entity_id: quill.id, entity_kind: "company",
    });
  });

  it("starts with nothing selected when the meeting already has follow-ups", async () => {
    const meeting = meetingWith("- Email Teo\n- Book demo");
    const existing = followUp({ entity_id: noor.id, meeting_note_id: meeting.id, meeting_person_id: noor.id, title: "Something else" });
    setup(workspace({ people: [noor, teo], notes: [meeting], followUps: [existing] }));
    await openWorkflow();
    expect(inDialog().getByText(/already has 1 follow-up, so no suggestion was selected/)).toBeTruthy();
    expect(rows().every((r) => within(r).getByRole("checkbox").getAttribute("aria-checked") === "false")).toBe(true);
    expect(createButton().hasAttribute("disabled")).toBe(true);
  });

  it("with more than 50 suggestions selects none, explains the limit and keeps Select all predictable", async () => {
    const text = Array.from({ length: 52 }, (_, i) => `- Step ${i + 1}`).join("\n");
    fx.createFollowUps.mockImplementation(created);
    setup(scenario(text).data);
    await openWorkflow();
    expect(inDialog().getByText(/There are 52 suggestions, but at most 50/)).toBeTruthy();
    expect(inDialog().getByText("0 of 52 selected · at most 50 at a time")).toBeTruthy();
    const selectAll = inDialog().getByRole("button", { name: "Select all" });
    expect(selectAll.hasAttribute("disabled")).toBe(true);
    expect(inDialog().getByText(/select up to 50 individually/)).toBeTruthy();
    // Select 50 explicitly; the 51st is refused.
    for (const r of rows().slice(0, 50)) fireEvent.click(within(r).getByRole("checkbox"));
    expect(inDialog().getByText("50 of 52 selected · at most 50 at a time")).toBeTruthy();
    fireEvent.click(within(rows()[50]).getByRole("checkbox"));
    expect(within(rows()[50]).getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
    expect(inDialog().getByText(/At most 50 follow-ups can be created at a time/)).toBeTruthy();
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    expect(sentBatch()).toHaveLength(50);
    // After creating them, the remaining two fit: Select all works.
    await waitFor(() => expect(inDialog().getByText("0 of 2 selected · at most 50 at a time")).toBeTruthy());
    await user.click(inDialog().getByRole("button", { name: "Select all" }));
    expect(inDialog().getByText("2 of 2 selected · at most 50 at a time")).toBeTruthy();
  });

  it("validates before sending: the invalid row is expanded and its field focused; no id is sent", async () => {
    setup(scenario("- First\n- Second").data);
    await openWorkflow();
    const second = rows()[1];
    await user.clear(within(second).getByLabelText("Title"));
    await user.click(createButton());
    expect(fx.createFollowUps).not.toHaveBeenCalled();
    expect(await within(second).findByText("Required")).toBeTruthy();
    expect(document.activeElement).toBe(within(second).getByLabelText("Title"));
    expect(within(second).getByRole("button", { name: /Hide details/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("shows a too-long description as an error and never shortens it", async () => {
    const huge = `Summarize ${"long notes ".repeat(1000)}`.trim();
    setup(scenario(huge).data);
    await openWorkflow();
    const row = rows()[0];
    expect(within(row).getByRole("checkbox").getAttribute("aria-checked")).toBe("false"); // not selected by default
    expect(within(row).getByText(/Title shortened to 200 characters/)).toBeTruthy();
    expect(within(row).getByText(/Too long: 11,\d{3} characters, at most 10,000\. Shorten it/)).toBeTruthy();
    fireEvent.click(within(row).getByRole("checkbox"));
    await user.click(createButton());
    expect(fx.createFollowUps).not.toHaveBeenCalled();
    // The row opened on the invalid field, with the full text intact.
    const description = within(row).getByLabelText(/Description/) as HTMLTextAreaElement;
    await waitFor(() => expect(document.activeElement).toBe(description));
    expect(description.value).toBe(huge);
  });

  it("checked boxes in the notes are created as OPEN follow-ups", async () => {
    fx.createFollowUps.mockImplementation(created);
    setup(scenario("- [x] Already sent the deck").data);
    await openWorkflow();
    expect(inDialog().getByText(/Checked off in the meeting notes; it would still be created as open/)).toBeTruthy();
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    expect(sentBatch()[0]).not.toHaveProperty("is_completed");
    expect(sentBatch()[0].title).toBe("Already sent the deck");
  });

  it("a double click submits once and Close is refused while the request is in flight", async () => {
    const answer = deferred<unknown>();
    fx.createFollowUps.mockReturnValue(answer.promise);
    setup(scenario().data);
    await openWorkflow();
    const button = createButton();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(fx.createFollowUps).toHaveBeenCalledTimes(1);
    expect(inDialog().getByText(/Creating 2 follow-ups/)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(dialog()).toBeTruthy();
    expect(footerClose().hasAttribute("disabled")).toBe(true);
    await act(async () => answer.resolve(await created(sentBatch())));
  });

  it("maps the server's indexed errors to the right rows and keeps their ids", async () => {
    fx.createFollowUps.mockResolvedValueOnce(fail("invalid", "Check the fields.", { "1.title": "Rejected by the database" }));
    fx.createFollowUps.mockImplementation(created);
    setup(scenario("- First\n- Second").data);
    await openWorkflow();
    await user.click(createButton());
    const second = rows()[1];
    expect(await within(second).findByText("Rejected by the database")).toBeTruthy();
    expect(within(rows()[0]).queryByText("Rejected by the database")).toBeNull();
    expect(inDialog().getByText(/Nothing was created by this request/)).toBeTruthy();
    const firstIds = sentBatch(0).map((i) => i.id);
    await user.type(within(second).getByLabelText("Title"), " fixed");
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
    expect(sentBatch(1).map((i) => i.id)).toEqual(firstIds); // never replaced
    expect(sentBatch(1)[1].title).toBe("Second fixed");
  });
});

// --- Uncertain outcomes and reconciliation ------------------------------------------------

describe("uncertain batches and reconciliation", () => {
  async function uncertainBatch(text = "- One\n- Two\n- Three") {
    fx.createFollowUps.mockResolvedValueOnce(fail("unavailable", "No response from the database."));
    const s = setup(scenario(text).data);
    await openWorkflow();
    await user.click(createButton());
    await inDialog().findByText(/Not certain whether these 3 follow-ups were created/);
    return s;
  }

  it("freezes the exact payload; Retry re-sends it unchanged; a later rejection keeps the uncertainty", async () => {
    await uncertainBatch();
    for (const r of rows()) {
      expect(within(r).queryByRole("textbox")).toBeNull();
      expect(within(r).getByText("Sent – outcome open")).toBeTruthy();
      expect(within(r).getByRole("checkbox").hasAttribute("disabled")).toBe(true);
    }
    expect(inDialog().queryByRole("button", { name: /^Create/ })).toBeNull(); // no new batch meanwhile
    fx.createFollowUps.mockResolvedValueOnce(fail("validation", "Rejected this time"));
    await user.click(inDialog().getByRole("button", { name: "Retry unchanged" }));
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
    expect(sentBatch(1)).toEqual(sentBatch(0));
    expect(await inDialog().findByText(/Not certain whether these 3 follow-ups were created/)).toBeTruthy();
    expect(inDialog().getByText("Rejected this time")).toBeTruthy();
    expect(rows().every((r) => within(r).queryByRole("textbox") === null)).toBe(true);
  });

  it("all found by the check → created; workspace gets the authoritative rows", async () => {
    await uncertainBatch();
    fx.findFollowUps.mockImplementation(async (ids: string[]) => ({
      ok: true, data: sentBatch().filter((i) => ids.includes(i.id)).map((i) => stored(i)),
    }));
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect(await inDialog().findByText(/Created 3 follow-ups\. \(Confirmed by checking what exists\.\)/)).toBeTruthy();
    expect(fx.findFollowUps).toHaveBeenCalledWith(sentBatch().map((i) => i.id));
    expect(probe.data!.followUps).toHaveLength(3);
  });

  it("none found → the uncertainty stays and an unchanged retry is allowed", async () => {
    await uncertainBatch();
    fx.findFollowUps.mockResolvedValue({ ok: true, data: [] });
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect(await inDialog().findByText(/No accessible matching records were found\. That does not prove the request failed/)).toBeTruthy();
    expect(inDialog().getByText(/Not certain whether these 3 follow-ups were created/)).toBeTruthy();
    expect(inDialog().getByRole("button", { name: "Retry unchanged" })).toBeTruthy();
    expect(inDialog().queryByRole("button", { name: /Create missing|Create as new/ })).toBeNull();
  });

  it("a failed check keeps the frozen batch and enables neither missing items nor new ids", async () => {
    await uncertainBatch();
    fx.findFollowUps.mockResolvedValueOnce(fail("unavailable"));
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect(await inDialog().findByText(/The check did not complete/)).toBeTruthy();
    expect(inDialog().queryByRole("button", { name: /Create missing|Create as new/ })).toBeNull();
    fx.findFollowUps.mockRejectedValueOnce(new Error("offline"));
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect(await inDialog().findByText(/The check did not complete/)).toBeTruthy();
    expect(rows().every((r) => within(r).queryByRole("textbox") === null)).toBe(true);
  });

  it("partial results: matching, differing and missing are shown separately; differing records are not overwritten", async () => {
    await uncertainBatch();
    const [one, two, three] = sentBatch();
    const edited = stored(two, { title: "Two (edited elsewhere)" });
    fx.findFollowUps.mockResolvedValue({ ok: true, data: [stored(one), edited] });
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect(await inDialog().findByText(/This shows the current state, not which part of the request succeeded/)).toBeTruthy();
    expect(inDialog().getByText("Found as sent (1): “One”.")).toBeTruthy();
    expect(inDialog().getByText("Found with other content (1, left unchanged): “Two (edited elsewhere)”.")).toBeTruthy();
    expect(inDialog().getByText("Not found (1): “Three”.")).toBeTruthy();
    expect(within(rowNamed(/Two/)).getByText(/It was left unchanged/)).toBeTruthy();
    expect(fx.updateFollowUp).not.toHaveBeenCalled();
    expect(probe.data!.followUps.find((f) => f.id === two.id)!.title).toBe("Two (edited elsewhere)");
    void three;
  });

  it("creating the missing items needs confirmation, re-uses their ORIGINAL ids and content, and keeps the history", async () => {
    await uncertainBatch();
    const [one, , three] = sentBatch();
    fx.findFollowUps.mockResolvedValue({ ok: true, data: [stored(one), stored(sentBatch()[1])] });
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    await user.click(await inDialog().findByRole("button", { name: "Create missing (1)…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/new request, with the same ids and content/);
    expect(confirm.textContent).toMatch(/does not change the follow-ups that were found/);
    expect(confirm.textContent).toMatch(/created earlier and deleted since, it is created again/);
    fx.createFollowUps.mockImplementation(created);
    await user.click(within(confirm).getByRole("button", { name: "Create missing" }));
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
    expect(sentBatch(1)).toEqual([three]);
    expect(await inDialog().findByText("Created 1 missing follow-up.")).toBeTruthy();
    expect(inDialog().getByText("Found as sent (2): “One”, “Two”.")).toBeTruthy(); // history kept
  });

  it("the missing-item subset is itself retry-safe", async () => {
    await uncertainBatch();
    const [one, two, three] = sentBatch();
    fx.findFollowUps.mockResolvedValue({ ok: true, data: [stored(one), stored(two)] });
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    await user.click(await inDialog().findByRole("button", { name: "Create missing (1)…" }));
    fx.createFollowUps.mockResolvedValueOnce(fail("unavailable", "Lost again"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Create missing" }));
    expect(await inDialog().findByText(/Not certain whether these 1 missing follow-up were created/)).toBeTruthy();
    fx.createFollowUps.mockImplementation(created);
    await user.click(inDialog().getByRole("button", { name: "Retry unchanged" }));
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(3));
    expect(sentBatch(2)).toEqual([three]);
  });

  it("a follow-up whose meeting link was cleared (meeting deleted) counts as created", async () => {
    await uncertainBatch();
    fx.findFollowUps.mockImplementation(async () => ({
      ok: true, data: sentBatch().map((i) => stored(i, { meeting_note_id: null, meeting_person_id: null })),
    }));
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect((await inDialog().findAllByText(/Created 3 follow-ups/)).length).toBeGreaterThan(0);
    expect(inDialog().getByText(/lost the link to the meeting, because the meeting was deleted since/)).toBeTruthy();
  });

  it("after an id conflict, new ids are offered only after a completed check and an explicit warning", async () => {
    fx.createFollowUps.mockResolvedValueOnce(fail("id_conflict", "An id already belongs to another follow-up."));
    setup(scenario("- One\n- Two").data);
    await openWorkflow();
    await user.click(createButton());
    await inDialog().findByText(/An id of this batch belongs to a follow-up with other content/);
    expect(inDialog().queryByRole("button", { name: /Create as new/ })).toBeNull();
    fx.findFollowUps.mockResolvedValueOnce(fail("unavailable"));
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    await inDialog().findByText(/The check did not complete/);
    expect(inDialog().queryByRole("button", { name: /Create as new/ })).toBeNull();
    const firstIds = sentBatch().map((i) => i.id);
    fx.findFollowUps.mockResolvedValueOnce({ ok: true, data: [] });
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    await user.click(await inDialog().findByRole("button", { name: "Create as new follow-ups…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/new ids.*you will have two/);
    await user.click(within(confirm).getByRole("button", { name: "Make new drafts" }));
    // Editable drafts again; Create generates new ids.
    expect(within(rows()[0]).getByLabelText("Title")).toBeTruthy();
    fx.createFollowUps.mockImplementation(created);
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
    expect(sentBatch(1).map((i) => i.id).some((i) => firstIds.includes(i))).toBe(false);
  });

  it("a workspace refresh never resolves the uncertainty and keeps the frozen batch", async () => {
    const { refresh } = await uncertainBatch();
    const meeting = probe.data!.notes[0];
    // Even fresh data containing the rows does not count: only the check does.
    refresh(workspace({ people: [noor, teo, ada], companies: [quill], notes: [meeting], followUps: sentBatch().map((i) => stored(i)) }));
    expect(inDialog().getByText(/Not certain whether these 3 follow-ups were created/)).toBeTruthy();
    expect(inDialog().getByRole("button", { name: "Retry unchanged" })).toBeTruthy();
  });

  it("closing with an uncertain batch asks first, with uncertainty wording, then refreshes", async () => {
    const { registry } = await uncertainBatch();
    expect(registry.hasAnythingUnsaved()).toBe(true);
    await user.click(footerClose());
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/may already have been created/);
    expect(confirm.textContent).toMatch(/closing does not undo it/);
    await user.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    expect(dialog()).toBeTruthy();
    await user.click(footerClose());
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "After this meeting" })).toBeNull());
    expect(router.refresh).toHaveBeenCalled();
    expect(registry.hasAnythingUnsaved()).toBe(false);
  });
});

// --- Duplicates ---------------------------------------------------------------------------

describe("duplicate warnings", () => {
  it("matching follow-up from this meeting — even linked to another entry, and completed ones", async () => {
    const meeting = meetingWith("- Send the deck\n- Call Teo");
    const onTeo = followUp({ entity_id: teo.id, meeting_note_id: meeting.id, meeting_person_id: noor.id, title: "send the deck!" });
    const done = followUp({ entity_id: noor.id, meeting_note_id: meeting.id, meeting_person_id: noor.id, title: "Call Teo", is_completed: true });
    setup(workspace({ people: [noor, teo], notes: [meeting], followUps: [onTeo, done] }));
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Select all" }));
    const deck = rowNamed(/Send the deck/);
    expect(within(deck).getByText(/Matching follow-up from this meeting: “send the deck!” \(open, person Teo Brandt\)/)).toBeTruthy();
    expect(within(rowNamed(/Call Teo/)).getByText(/Matching follow-up from this meeting: “Call Teo” \(completed/)).toBeTruthy();
    expect(createButton().textContent).toMatch(/Create anyway \(2\)/);
  });

  it("possible duplicate on the linked entry, and within the batch", async () => {
    const meeting = meetingWith("- Send the deck\n- SEND the deck.");
    const open = followUp({ entity_id: noor.id, title: "Send the deck" });
    setup(workspace({ people: [noor, teo], notes: [meeting], followUps: [open] }));
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Select all" }));
    const [a, b] = rows();
    expect(within(a).getByText(/Open follow-up with the same title on the linked entry/)).toBeTruthy();
    expect(within(a).getByText(/Same title and linked entry as selected follow-up #2/)).toBeTruthy();
    expect(within(b).getByText(/Same title and linked entry as selected follow-up #1/)).toBeTruthy();
  });

  it("acknowledgement is needed again after a relevant edit; identical retries do not need it", async () => {
    const meeting = meetingWith("- Send the deck");
    const open = followUp({ entity_id: noor.id, title: "Send the deck" });
    fx.createFollowUps.mockResolvedValueOnce(fail("unavailable"));
    setup(workspace({ people: [noor, teo], notes: [meeting], followUps: [open] }));
    await openWorkflow();
    fireEvent.click(within(rows()[0]).getByRole("checkbox"));
    expect(createButton().textContent).toMatch(/Create anyway/);
    const title = within(rows()[0]).getByLabelText("Title");
    await user.type(title, " v2");
    expect(createButton().textContent).toMatch(/^Create 1 follow-up/);
    await user.type(title, "{Backspace}{Backspace}{Backspace}");
    expect(createButton().textContent).toMatch(/Create anyway/);
    // Linking it elsewhere removes the warning (another entry has no such follow-up).
    await user.click(within(rows()[0]).getByRole("button", { name: /Show details/ }));
    await user.click(within(rows()[0]).getByRole("combobox", { name: "Linked entry" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    expect(createButton().textContent).toMatch(/^Create 1 follow-up/);
    // Back to Noor: acknowledge by pressing "Create anyway"; the uncertain retry needs no new acknowledgement.
    await user.click(within(rows()[0]).getByRole("combobox", { name: "Linked entry" }));
    await user.click(await screen.findByRole("option", { name: /Noor Halvorsen/ }));
    await user.click(createButton());
    await inDialog().findByText(/Not certain whether these 1 follow-up were created/);
    fx.createFollowUps.mockImplementation(created);
    await user.click(inDialog().getByRole("button", { name: "Retry unchanged" }));
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
  });

  it("reopening the workflow after creating warns about the follow-ups created from this meeting", async () => {
    fx.createFollowUps.mockImplementation(created);
    setup(scenario("- Send the deck").data);
    await openWorkflow();
    await user.click(createButton());
    await inDialog().findAllByText("Created 1 follow-up.");
    await user.click(footerClose());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "After this meeting" })).toBeNull());
    await openWorkflow();
    expect(inDialog().getByText(/already has 1 follow-up/)).toBeTruthy();
    fireEvent.click(within(rows()[0]).getByRole("checkbox"));
    expect(within(rows()[0]).getByText(/Matching follow-up from this meeting: “Send the deck” \(open/)).toBeTruthy();
    // Intentional duplicates remain possible.
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
  });
});

// --- Referrers ------------------------------------------------------------------------------

describe("referrer thank-yous", () => {
  it("adds one thank-you row per referrer, linked to the referrer; repeated clicks add nothing", async () => {
    const rels = [
      relationship({ source_id: teo.id, target_id: noor.id, type_id: typeId("recommended") }),
      relationship({ source_id: teo.id, target_id: noor.id, type_id: typeId("introduced_me_to") }),
      relationship({ source_id: ada.id, target_id: noor.id, type_id: typeId("knows"), is_directed: false }),
    ];
    fx.createFollowUps.mockImplementation(created);
    setup(scenario(null, { relationships: rels }).data);
    await openWorkflow();
    const add = inDialog().getAllByRole("button", { name: /Add thank-you for/ });
    expect(add).toHaveLength(1); // one per person; "knows" is ignored
    expect(add[0].textContent).toMatch(/Teo Brandt.*recommended and introduced you to Noor Halvorsen/);
    await user.click(add[0]);
    await user.click(add[0]);
    expect(rows()).toHaveLength(1);
    expect(inDialog().getByText(/A thank-you for Teo Brandt is already in the list/)).toBeTruthy();
    const title = within(rows()[0]).getByLabelText("Title") as HTMLInputElement;
    expect(title.value).toBe("Thank Teo Brandt for recommending Noor Halvorsen");
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    expect(sentBatch()[0]).toMatchObject({ entity_id: teo.id, meeting_note_id: probe.data!.notes[0].id, meeting_person_id: noor.id });
  });

  it("is hidden when nobody recommended or introduced the person", async () => {
    setup(scenario().data);
    await openWorkflow();
    expect(inDialog().queryByText(/Thank the people who referred/)).toBeNull();
  });
});

// --- Mark as Met ------------------------------------------------------------------------------

describe("mark as Met", () => {
  it("uses the shared autosave controller and reports success only after the server confirmed it", async () => {
    const save = deferred<unknown>();
    entriesFx.updateEntry.mockReturnValue(save.promise);
    setup(scenario().data);
    await openWorkflow();
    expect(inDialog().getByText("Contacted")).toBeTruthy();
    await user.click(inDialog().getByRole("button", { name: "Mark as Met" }));
    expect(entriesFx.updateEntry).toHaveBeenCalledWith("person", noor.id, { contact_status: "met" });
    expect(inDialog().getByText(/Saving the status “Met”/)).toBeTruthy();
    expect(inDialog().queryByText(/marked as Met\./)).toBeNull();
    expect(inDialog().getByRole("button", { name: "Mark as Met" }).hasAttribute("disabled")).toBe(true);
    await act(async () => save.resolve({ ok: true, data: { ...noor, contact_status: "met", updated_at: "2026-12-03T12:00:00Z" } }));
    expect(await inDialog().findByText("Noor Halvorsen is now marked as Met.")).toBeTruthy();
    expect(inDialog().getByText("Noor Halvorsen marked as Met.")).toBeTruthy();
    expect(entriesFx.updateEntry).toHaveBeenCalledTimes(1);
    expect((probe.data!.people.find((p) => p.id === noor.id) as PersonRow).contact_status).toBe("met");
  });

  it("a failed update stays visible and recoverable although the draft already says Met", async () => {
    entriesFx.updateEntry.mockResolvedValueOnce(fail("unauthorized", "Your session has expired."));
    setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Mark as Met" }));
    expect(await inDialog().findByText(/The status “Met” was not saved: Your session has expired/)).toBeTruthy();
    expect(inDialog().getByText("Status “Met”: not saved.")).toBeTruthy();
    expect(inDialog().getByText(/unsaved change: Met/)).toBeTruthy();
    expect(inDialog().getByRole("link", { name: /Sign in again/ })).toBeTruthy();
    entriesFx.updateEntry.mockResolvedValueOnce({ ok: true, data: { ...noor, contact_status: "met", updated_at: "2026-12-03T12:00:00Z" } });
    await user.click(inDialog().getByRole("button", { name: "Retry: mark as Met" }));
    expect(await inDialog().findByText("Noor Halvorsen is now marked as Met.")).toBeTruthy();
  });

  it("never changes the status by itself; a person already Met gets no button", async () => {
    const met = { ...noor, contact_status: "met" as const };
    setup(workspace({ people: [met, teo], notes: [meetingWith("- x")] }));
    await openWorkflow();
    expect(inDialog().getByText("Noor Halvorsen is already marked as Met.")).toBeTruthy();
    expect(inDialog().queryByRole("button", { name: "Mark as Met" })).toBeNull();
    expect(entriesFx.updateEntry).not.toHaveBeenCalled();
  });
});

// --- Recommendations ----------------------------------------------------------------------------

describe("recommended contacts", () => {
  async function startRecording() {
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
  }

  it("records '<meeting person> recommended <person>' from this meeting; an existing person's status is kept", async () => {
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    setup(scenario().data);
    await openWorkflow();
    await startRecording();
    // People only.
    expect(screen.queryByRole("option", { name: /Quillfeather/ })).toBeNull();
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    expect(inDialog().getByText(/it does not mean an introduction has happened/)).toBeTruthy();
    expect(inDialog().getByText("Teo Brandt’s contact status is not changed.")).toBeTruthy();
    expect(inDialog().queryByRole("combobox", { name: "Relationship" })).toBeNull(); // type fixed
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
    expect(details.createRelationship.mock.calls[0][0]).toMatchObject({
      source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), is_directed: true,
      source_note_id: probe.data!.notes[0].id,
    });
    expect(entriesFx.createEntry).not.toHaveBeenCalled();
    expect(entriesFx.updateEntry).not.toHaveBeenCalled();
    const list = await inDialog().findByRole("list", { name: "Recommendations recorded from this meeting" });
    expect(within(list).getByText("Teo Brandt")).toBeTruthy();
    expect(inDialog().getByText("Recorded 1 recommendation: Teo Brandt.")).toBeTruthy();
  });

  it("a new person defaults to Recommended; after a relationship failure the created person is reused", async () => {
    const mila = person({ name: "Mila Novak", contact_status: "recommended" });
    entriesFx.createEntry.mockResolvedValue({ ok: true, data: mila });
    details.createRelationship.mockResolvedValueOnce(fail("retryable", "The change was not applied. Try again."));
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    setup(scenario().data);
    await openWorkflow();
    await startRecording();
    await user.type(screen.getByPlaceholderText("Search by name…"), "Mila Novak");
    await user.click(await screen.findByRole("option", { name: /New person “Mila Novak”/ }));
    expect(inDialog().getByRole("combobox", { name: "Contact status" }).textContent).toMatch(/Recommended/);
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    expect(await inDialog().findByText(/Created person “Mila Novak”\. The recommendation was not recorded\./)).toBeTruthy();
    expect(inDialog().getByText(/the person is not created again/)).toBeTruthy();
    expect(entriesFx.createEntry).toHaveBeenCalledWith("person", { name: "Mila Novak", contact_status: "recommended" });
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(2));
    expect(entriesFx.createEntry).toHaveBeenCalledTimes(1);
    expect(details.createRelationship.mock.calls[1][0]).toMatchObject({ source_id: noor.id, target_id: mila.id });
  });

  it("an uncertain relationship is never repeated blindly; a later matching record is reported as found, not as proof", async () => {
    details.createRelationship.mockRejectedValueOnce(new Error("offline"));
    const { refresh } = setup(scenario().data);
    await openWorkflow();
    await startRecording();
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    expect(await inDialog().findByText("Not certain whether the recommendation was recorded.")).toBeTruthy();
    expect(inDialog().queryByRole("button", { name: "Record recommendation" })).toBeNull();
    expect(details.createRelationship).toHaveBeenCalledTimes(1);
    await user.click(inDialog().getByRole("button", { name: "Reload to check" }));
    expect(router.refresh).toHaveBeenCalled();
    const meeting = probe.data!.notes[0];
    const recorded = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id });
    refresh(workspace({ people: [noor, teo, ada], companies: [quill], notes: [meeting], relationships: [recorded] }));
    await waitFor(() => expect(inDialog().queryByText("Not certain whether the recommendation was recorded.")).toBeNull());
    expect(inDialog().getByText(/Found 1 matching recommendation \(Teo Brandt\) after an uncertain attempt — it may have been recorded by that attempt or elsewhere/)).toBeTruthy();
    expect(inDialog().queryByText(/^Recorded \d recommendation/)).toBeNull();
    expect(inDialog().queryByText("recorded now")).toBeNull();
    expect(details.createRelationship).toHaveBeenCalledTimes(1);
  });

  it("a failed or stale refresh confirms nothing; 'Record again anyway' is described by the duplicate warning", async () => {
    const meeting = meetingWith("- x");
    // Known before sending (from elsewhere): never taken as confirmation.
    const before = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id });
    const base = workspace({ people: [noor, teo], notes: [meeting], relationships: [before] });
    details.createRelationship.mockResolvedValueOnce(fail("unknown", "Unexpected answer."));
    const { refresh } = setup(base);
    await openWorkflow();
    await startRecording();
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record anyway" }));
    await inDialog().findByText("Not certain whether the recommendation was recorded.");
    // Reload whose request failed (no new data) and a stale reload (only the known record).
    await user.click(inDialog().getByRole("button", { name: "Reload to check" }));
    refresh({ ...base, loadedAt: 2 });
    refresh(workspace({ people: [noor, teo], notes: [meeting], relationships: [before] }));
    expect(inDialog().getByText("Not certain whether the recommendation was recorded.")).toBeTruthy();
    expect(inDialog().queryByText(/Found \d matching recommendation/)).toBeNull();
    const again = inDialog().getByRole("button", { name: "Record again anyway" });
    const described = document.getElementById(again.getAttribute("aria-describedby")!)!;
    expect(described.textContent).toMatch(/Recording again without checking may create a duplicate/);
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    await user.click(again);
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(2));
  });

  it.each([
    ["the call never returned", () => entriesFx.createEntry.mockRejectedValueOnce(new Error("offline"))],
    ["an unknown answer", () => entriesFx.createEntry.mockResolvedValueOnce(fail("unavailable", "No response"))],
  ])("an uncertain person creation (%s) is not repeated without an explicit, warned choice", async (_, arrange) => {
    arrange();
    setup(scenario().data);
    await openWorkflow();
    await startRecording();
    await user.type(screen.getByPlaceholderText("Search by name…"), "Mila Novak");
    await user.click(await screen.findByRole("option", { name: /New person “Mila Novak”/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    expect(await inDialog().findByText("Not certain whether “Mila Novak” was created.")).toBeTruthy();
    expect(inDialog().queryByRole("button", { name: /^Record/ })).toBeNull();
    expect(inDialog().getByRole("button", { name: "Reload to check" })).toBeTruthy();
    // Submitting the form (Enter) does not create the person again.
    fireEvent.submit(inDialog().getByRole("button", { name: "Create “Mila Novak” anyway" }).closest("form")!);
    expect(entriesFx.createEntry).toHaveBeenCalledTimes(1);
    expect(details.createRelationship).not.toHaveBeenCalled();
    const anyway = inDialog().getByRole("button", { name: "Create “Mila Novak” anyway" });
    expect(document.getElementById(anyway.getAttribute("aria-describedby")!)!.textContent).toMatch(/may create a duplicate person/);
    const mila = person({ name: "Mila Novak", contact_status: "recommended" });
    entriesFx.createEntry.mockResolvedValueOnce({ ok: true, data: mila });
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    await user.click(anyway);
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
    expect(entriesFx.createEntry).toHaveBeenCalledTimes(2);
    expect(details.createRelationship.mock.calls[0][0]).toMatchObject({ source_id: noor.id, target_id: mila.id });
  });

  it("warns about the same recommendation from this meeting and from elsewhere; recording again is allowed", async () => {
    const meeting = meetingWith("- x");
    const here = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id });
    const elsewhere = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended") });
    details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
    setup(workspace({ people: [noor, teo], notes: [meeting], relationships: [here, elsewhere] }));
    await openWorkflow();
    await startRecording();
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    expect(inDialog().getByText("Already recorded from this meeting: Noor Halvorsen recommended Teo Brandt.")).toBeTruthy();
    expect(inDialog().getByText(/Already recorded once elsewhere/)).toBeTruthy();
    await user.click(inDialog().getByRole("button", { name: "Record anyway" }));
    await waitFor(() => expect(details.createRelationship).toHaveBeenCalledTimes(1));
  });
});

// --- Closing after recommendations (BUG-01) ---------------------------------------------------

describe("closing the workflow after recommendations (BUG-01)", () => {
  const recordOk = () => details.createRelationship.mockImplementation(async (input: object) => ({ ok: true, data: relationship(input) }));
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog", { name: "After this meeting" })).toBeNull());

  async function recordTeo() {
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Recorded 1 recommendation: Teo Brandt.");
  }

  it("after recording an existing person, Close closes without asking and nothing is left unfinished", async () => {
    recordOk();
    const { registry } = setup(scenario().data);
    await openWorkflow();
    await recordTeo();
    expect(inDialog().queryByRole("button", { name: "Record recommendation" })).toBeNull(); // form closed
    expect(footerClose().hasAttribute("disabled")).toBe(false);
    expect(registry.hasAnythingUnsaved()).toBe(false);
    await user.click(footerClose());
    await closed();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(probe.data!.relationships).toHaveLength(1); // saved data kept
    expect(details.createRelationship).toHaveBeenCalledTimes(1);
  });

  it("after recording an existing person, Escape closes without asking", async () => {
    recordOk();
    setup(scenario().data);
    await openWorkflow();
    await recordTeo();
    await user.keyboard("{Escape}");
    await closed();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("after recording a new person, the workflow can be dismissed; the person and relationship exist once", async () => {
    const mila = person({ name: "Mila Novak", contact_status: "recommended" });
    entriesFx.createEntry.mockResolvedValue({ ok: true, data: mila });
    recordOk();
    const { registry } = setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.type(screen.getByPlaceholderText("Search by name…"), "Mila Novak");
    await user.click(await screen.findByRole("option", { name: /New person “Mila Novak”/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Recorded 1 recommendation: Mila Novak.");
    expect(registry.hasAnythingUnsaved()).toBe(false);
    await user.keyboard("{Escape}");
    await closed();
    expect(entriesFx.createEntry).toHaveBeenCalledTimes(1);
    expect(details.createRelationship).toHaveBeenCalledTimes(1);
    expect(probe.data!.people.filter((p) => p.name === "Mila Novak")).toHaveLength(1);
  });

  it("after a relationship failure and a successful retry, the workflow closes; the person is created once", async () => {
    const mila = person({ name: "Mila Novak", contact_status: "recommended" });
    entriesFx.createEntry.mockResolvedValue({ ok: true, data: mila });
    details.createRelationship.mockResolvedValueOnce(fail("retryable", "The change was not applied. Try again."));
    recordOk();
    setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.type(screen.getByPlaceholderText("Search by name…"), "Mila Novak");
    await user.click(await screen.findByRole("option", { name: /New person “Mila Novak”/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText(/The recommendation was not recorded\./);
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Recorded 1 recommendation: Mila Novak.");
    await user.click(footerClose());
    await closed();
    expect(entriesFx.createEntry).toHaveBeenCalledTimes(1);
    expect(details.createRelationship).toHaveBeenCalledTimes(2);
  });

  it("after an uncertain outcome and a successful explicit retry, the workflow closes", async () => {
    details.createRelationship.mockRejectedValueOnce(new Error("offline"));
    recordOk();
    const { registry } = setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Not certain whether the recommendation was recorded.");
    await user.click(inDialog().getByRole("button", { name: "Record again anyway" }));
    await inDialog().findByText("Recorded 1 recommendation: Teo Brandt.");
    expect(registry.hasAnythingUnsaved()).toBe(false);
    await user.click(footerClose());
    await closed();
    expect(details.createRelationship).toHaveBeenCalledTimes(2);
  });

  it("while the request is in flight, Close is disabled and Escape is ignored; afterwards it closes", async () => {
    const answer = deferred<unknown>();
    details.createRelationship.mockReturnValueOnce(answer.promise);
    const { registry } = setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await waitFor(() => expect(footerClose().hasAttribute("disabled")).toBe(true));
    expect(registry.hasAnythingUnsaved()).toBe(true);
    await user.keyboard("{Escape}");
    expect(dialog()).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const meeting = probe.data!.notes[0];
    await act(async () => answer.resolve({ ok: true, data: relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id }) }));
    await inDialog().findByText("Recorded 1 recommendation: Teo Brandt.");
    expect(footerClose().hasAttribute("disabled")).toBe(false);
    expect(registry.hasAnythingUnsaved()).toBe(false);
    await user.keyboard("{Escape}");
    await closed();
  });

  it("an open recommendation form with a chosen person still asks before discarding", async () => {
    setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.keyboard("{Escape}");
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: /Keep/ }));
    expect(dialog()).toBeTruthy();
    expect(details.createRelationship).not.toHaveBeenCalled();
  });

  it("an unresolved uncertain outcome still asks before closing", async () => {
    details.createRelationship.mockRejectedValueOnce(new Error("offline"));
    const { registry } = setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Not certain whether the recommendation was recorded.");
    expect(footerClose().hasAttribute("disabled")).toBe(false);
    expect(registry.hasAnythingUnsaved()).toBe(true);
    await user.click(footerClose());
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(dialog()).toBeTruthy();
    expect(details.createRelationship).toHaveBeenCalledTimes(1);
  });

  it("reopening and cancelling the form after a success leaves the workflow closable; nothing is sent again", async () => {
    recordOk();
    setup(scenario().data);
    await openWorkflow();
    await recordTeo();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await user.click(footerClose());
    await closed();
    expect(details.createRelationship).toHaveBeenCalledTimes(1);
  });

  it("a matching record found while 'Record again anyway' is in flight does not close the form before its answer", async () => {
    details.createRelationship.mockRejectedValueOnce(new Error("offline"));
    const retry = deferred<unknown>();
    details.createRelationship.mockReturnValueOnce(retry.promise);
    const { refresh, registry } = setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Not certain whether the recommendation was recorded.");
    await user.click(inDialog().getByRole("button", { name: "Record again anyway" }));
    await waitFor(() => expect(footerClose().hasAttribute("disabled")).toBe(true));
    // A refresh during the retry shows a matching record (e.g. from the first attempt).
    const meeting = probe.data!.notes[0];
    const first = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id });
    refresh(workspace({ people: [noor, teo, ada], companies: [quill], notes: [meeting], relationships: [first] }));
    // The retry is still unresolved: the form stays, the workflow stays guarded.
    expect(inDialog().getByRole("button", { name: "Record again anyway" }).hasAttribute("disabled")).toBe(true);
    expect(footerClose().hasAttribute("disabled")).toBe(true);
    expect(inDialog().queryByText(/Found \d matching recommendation/)).toBeNull();
    await user.keyboard("{Escape}");
    expect(dialog()).toBeTruthy();
    // The retry's own answer decides: it recorded a (second, explicitly accepted) relationship.
    const second = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id });
    await act(async () => retry.resolve({ ok: true, data: second }));
    await inDialog().findByText("Recorded 1 recommendation: Teo Brandt.");
    expect(inDialog().queryByRole("button", { name: "Record again anyway" })).toBeNull(); // form closed after the answer
    expect(registry.hasAnythingUnsaved()).toBe(false);
    expect(details.createRelationship).toHaveBeenCalledTimes(2);
    await user.click(footerClose());
    await closed();
  });

  it("if the in-flight retry is uncertain again, the record found meanwhile is reported as found afterwards", async () => {
    details.createRelationship.mockRejectedValueOnce(new Error("offline"));
    const retry = deferred<unknown>();
    details.createRelationship.mockReturnValueOnce(retry.promise);
    const { refresh } = setup(scenario().data);
    await openWorkflow();
    await user.click(inDialog().getByRole("button", { name: "Record a recommended person" }));
    await user.click(inDialog().getByRole("combobox", { name: "Recommended person" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    await user.click(inDialog().getByRole("button", { name: "Record recommendation" }));
    await inDialog().findByText("Not certain whether the recommendation was recorded.");
    await user.click(inDialog().getByRole("button", { name: "Record again anyway" }));
    const meeting = probe.data!.notes[0];
    const first = relationship({ source_id: noor.id, target_id: teo.id, type_id: typeId("recommended"), source_note_id: meeting.id });
    refresh(workspace({ people: [noor, teo, ada], companies: [quill], notes: [meeting], relationships: [first] }));
    expect(inDialog().getByRole("button", { name: "Record again anyway" }).hasAttribute("disabled")).toBe(true);
    await act(async () => retry.resolve(fail("unavailable", "No response")));
    expect(await inDialog().findByText(/Found 1 matching recommendation \(Teo Brandt\)/)).toBeTruthy();
    expect(footerClose().hasAttribute("disabled")).toBe(false);
    await user.click(footerClose());
    await closed();
    expect(details.createRelationship).toHaveBeenCalledTimes(2);
  });
});

// --- Independent actions, refreshes, deletions ------------------------------------------------

// --- Manually added follow-ups ---------------------------------------------------------------

describe("manually added follow-ups", () => {
  /** Adds a manual row and fills it in like a user (title typed; description / due date optional). */
  async function addManual(title: string, opts: { description?: string; due?: string } = {}) {
    await user.click(inDialog().getByRole("button", { name: "Add follow-up" }));
    const row = rows().at(-1)!;
    await user.type(within(row).getByLabelText("Title"), title);
    if (opts.description) await user.type(within(row).getByLabelText(/Description/), opts.description);
    if (opts.due) fireEvent.change(within(row).getByLabelText(/Due date/), { target: { value: opts.due } });
    return row;
  }

  it("creates a manual follow-up in an otherwise empty workflow (no description, no due date)", async () => {
    fx.createFollowUps.mockImplementation(created);
    setup(scenario(null).data);
    await openWorkflow();
    await addManual("Send the intro email");
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    const [item] = sentBatch();
    expect(item).toMatchObject({
      title: "Send the intro email", description: null, due_date: null, entity_id: noor.id, entity_kind: "person",
      meeting_note_id: probe.data!.notes[0].id, meeting_person_id: noor.id,
    });
    await waitFor(() => expect(probe.data!.followUps.map((f) => f.id)).toEqual([item.id]));
    expect(within(rows()[0]).getByText("Created")).toBeTruthy();
  });

  it("creates a manual follow-up with description and due date alongside parsed suggestions", async () => {
    fx.createFollowUps.mockImplementation(created);
    setup(scenario("- Email Teo the pilot summary").data);
    await openWorkflow();
    await addManual("Prepare the budget", { description: "Two options", due: "2027-02-01" });
    expect(inDialog().getByText("2 of 2 selected · at most 50 at a time")).toBeTruthy();
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    expect(sentBatch().map((i) => [i.title, i.description, i.due_date])).toEqual([
      ["Email Teo the pilot summary", null, null],
      ["Prepare the budget", "Two options", "2027-02-01"],
    ]);
    await waitFor(() => expect(probe.data!.followUps).toHaveLength(2));
  });

  it("successive batches in one session: only the new drafts are sent, with fresh ids, and both are stored", async () => {
    fx.createFollowUps.mockImplementation(created);
    setup(scenario("- First suggestion").data);
    await openWorkflow();
    await user.click(createButton());
    await waitFor(() => expect(probe.data!.followUps).toHaveLength(1));
    const first = sentBatch(0);
    // Second batch: a manual follow-up.
    await addManual("Manual after the first batch", { due: "2027-03-01" });
    expect(inDialog().getByText("1 of 1 selected · at most 50 at a time")).toBeTruthy();
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(2));
    const second = sentBatch(1);
    expect(second.map((i) => i.title)).toEqual(["Manual after the first batch"]);
    expect(second[0].id).not.toBe(first[0].id);
    expect(second[0]).toMatchObject({ meeting_note_id: first[0].meeting_note_id, meeting_person_id: noor.id, due_date: "2027-03-01" });
    expect(sentBatch(0)).toEqual(first); // the earlier batch is unchanged
    await waitFor(() => expect(probe.data!.followUps.map((f) => f.id).sort()).toEqual([first[0].id, second[0].id].sort()));
    expect(rows().every((r) => within(r).queryByText("Created"))).toBe(true);
    // Third batch: two more manual ones.
    await addManual("Third A");
    await addManual("Third B", { description: "With details" });
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(3));
    const third = sentBatch(2);
    expect(third.map((i) => i.title)).toEqual(["Third A", "Third B"]);
    expect(new Set([...first, ...second, ...third].map((i) => i.id)).size).toBe(4);
    await waitFor(() => expect(probe.data!.followUps).toHaveLength(4));
  });

  it("a manual follow-up after a successful batch stays retry-safe (uncertain → identical retry)", async () => {
    fx.createFollowUps.mockImplementation(created);
    setup(scenario("- First").data);
    await openWorkflow();
    await user.click(createButton());
    await waitFor(() => expect(probe.data!.followUps).toHaveLength(1));
    await addManual("Manual uncertain");
    fx.createFollowUps.mockResolvedValueOnce(fail("unavailable"));
    await user.click(createButton());
    await inDialog().findByText(/Not certain whether these 1 follow-up were created/);
    await user.click(inDialog().getByRole("button", { name: "Retry unchanged" }));
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(3));
    expect(sentBatch(2)).toEqual(sentBatch(1));
    await waitFor(() => expect(probe.data!.followUps).toHaveLength(2));
  });

  it("an application-level failure of a manual follow-up is shown, never reported as created", async () => {
    fx.createFollowUps.mockResolvedValueOnce(fail("validation", "Check the fields.", { "0.title": "Rejected by the database" }));
    setup(scenario(null).data);
    await openWorkflow();
    const row = await addManual("Will be rejected");
    await user.click(createButton());
    expect(await within(row).findByText("Rejected by the database")).toBeTruthy();
    expect(inDialog().getByText(/Nothing was created by this request/)).toBeTruthy();
    expect(inDialog().queryByText(/^Created \d/)).toBeNull();
    expect(inDialog().getByText("Nothing saved yet.")).toBeTruthy();
    expect(probe.data!.followUps).toHaveLength(0);
  });
});

describe("independent actions and workspace changes", () => {
  it("a failed status update does not affect follow-ups that were created", async () => {
    fx.createFollowUps.mockImplementation(created);
    entriesFx.updateEntry.mockResolvedValue(fail("retryable", "The change was not applied."));
    setup(scenario().data);
    await openWorkflow();
    await user.click(createButton());
    await inDialog().findAllByText("Created 2 follow-ups.");
    await user.click(inDialog().getByRole("button", { name: "Mark as Met" }));
    await inDialog().findByText("Status “Met”: not saved.");
    expect(inDialog().getAllByText("Created 2 follow-ups.").length).toBeGreaterThan(0);
    expect(probe.data!.followUps).toHaveLength(2);
    expect(fx.createFollowUps).toHaveBeenCalledTimes(1);
  });

  it("a workspace refresh keeps edited drafts and selections", async () => {
    const { data } = scenario("- First\n- Second");
    const { refresh } = setup(data);
    await openWorkflow();
    await user.type(within(rows()[0]).getByLabelText("Title"), " (edited)");
    fireEvent.click(within(rows()[1]).getByRole("checkbox"));
    await user.click(inDialog().getByRole("button", { name: "Add follow-up" }));
    refresh({ ...data, loadedAt: 2 });
    expect((within(rows()[0]).getByLabelText("Title") as HTMLInputElement).value).toBe("First (edited)");
    expect(within(rows()[1]).getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
    expect(rows()).toHaveLength(3);
  });

  it("closing with changed drafts asks before discarding; the tab-close guard knows about them", async () => {
    const { registry } = setup(scenario().data);
    await openWorkflow();
    expect(registry.hasAnythingUnsaved()).toBe(false);
    await user.type(within(rows()[0]).getByLabelText("Title"), "!");
    expect(registry.hasAnythingUnsaved()).toBe(true);
    await user.keyboard("{Escape}");
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/Unsaved drafts and unfinished forms are discarded/);
    await user.click(within(confirm).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "After this meeting" })).toBeNull());
    expect(registry.hasAnythingUnsaved()).toBe(false);
  });

  it("an untouched workflow closes without asking", async () => {
    setup(scenario().data);
    await openWorkflow();
    await user.click(footerClose());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "After this meeting" })).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("when the meeting is deleted: no new submissions, the uncertain batch can still be checked", async () => {
    fx.createFollowUps.mockResolvedValueOnce(fail("unavailable"));
    const { data } = scenario("- One\n- Two");
    const { refresh } = setup(data);
    await openWorkflow();
    fireEvent.click(within(rows()[1]).getByRole("checkbox")); // keep "Two" as a draft
    await user.click(createButton());
    await inDialog().findByText(/Not certain whether these 1 follow-up were created/);
    refresh({ ...data, notes: [], loadedAt: 2 });
    expect(await inDialog().findByText(/This meeting no longer exists\. New follow-ups and recommendations cannot reference it/)).toBeTruthy();
    expect(inDialog().queryByRole("button", { name: "Record a recommended person" })).toBeNull();
    // Reconciliation remains possible; a cleared reference is not a failure.
    fx.findFollowUps.mockImplementation(async () => ({
      ok: true, data: sentBatch().map((i) => stored(i, { meeting_note_id: null, meeting_person_id: null })),
    }));
    await user.click(inDialog().getByRole("button", { name: "Check what was created" }));
    expect((await inDialog().findAllByText(/Created 1 follow-up\./)).length).toBeGreaterThan(0);
    // The remaining draft cannot be submitted any more.
    fireEvent.click(within(rowNamed(/Two/)).getByRole("checkbox"));
    expect(createButton().hasAttribute("disabled")).toBe(true);
    expect(fx.createFollowUps).toHaveBeenCalledTimes(1);
  });

  it("a meeting confirmed deleted by the server blocks further submissions and refreshes the data", async () => {
    fx.createFollowUps.mockResolvedValueOnce(fail("invalid", "The meeting no longer exists.", { "0.meeting_note_id": "Meeting not found" }));
    setup(scenario("- One").data);
    await openWorkflow();
    await user.click(createButton());
    expect(await inDialog().findByText(/This meeting no longer exists, so no new follow-ups can be created from it/)).toBeTruthy();
    expect(router.refresh).toHaveBeenCalled();
    expect(createButton().hasAttribute("disabled")).toBe(true);
  });

  it("a deleted destination entry is identified on its row and blocks submission until corrected", async () => {
    const { data } = scenario("- Call about the pilot");
    fx.createFollowUps.mockImplementation(created);
    const { refresh } = setup(data);
    await openWorkflow();
    const row = rows()[0];
    await user.click(within(row).getByRole("button", { name: /Show details/ }));
    await user.click(within(row).getByRole("combobox", { name: "Linked entry" }));
    await user.click(await screen.findByRole("option", { name: /Teo Brandt/ }));
    refresh({ ...data, people: [noor, ada], loadedAt: 2 });
    expect(await within(rows()[0]).findByText(/This entry no longer exists\. Choose another one\./)).toBeTruthy();
    await user.click(createButton());
    expect(fx.createFollowUps).not.toHaveBeenCalled();
    await user.click(within(rows()[0]).getByRole("combobox", { name: "Linked entry" }));
    await user.click(await screen.findByRole("option", { name: /Ada Quist/ }));
    await user.click(createButton());
    await waitFor(() => expect(fx.createFollowUps).toHaveBeenCalledTimes(1));
    expect(sentBatch()[0].entity_id).toBe(ada.id);
  });

  it("a destination deleted after an uncertain submission keeps the uncertainty", async () => {
    fx.createFollowUps.mockResolvedValueOnce(fail("unavailable"));
    const { data } = scenario("- One");
    const { refresh } = setup(data);
    await openWorkflow();
    await user.click(createButton());
    await inDialog().findByText(/Not certain whether these 1 follow-up were created/);
    refresh({ ...data, loadedAt: 2, people: [noor, teo, ada] });
    expect(inDialog().getByText(/Not certain whether these 1 follow-up were created/)).toBeTruthy();
    expect(inDialog().getByRole("button", { name: "Retry unchanged" })).toBeTruthy();
  });
});
