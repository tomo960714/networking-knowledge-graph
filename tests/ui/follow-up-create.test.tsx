// @vitest-environment jsdom
/**
 * Creating a follow-up from an entry's Overview: validation, double
 * submission, every failure kind, uncertain outcomes (payload and id kept),
 * reconciliation through an authenticated read (never through workspace
 * data), id conflicts, "Save as new", duplicate warnings, discarding and
 * workspace refreshes. All names are fictional.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { WorkspaceProvider, useWorkspace } from "@/components/workspace/workspace-provider";
import { AutosaveRegistry } from "@/lib/autosave/registry";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { FollowUpCreateInput } from "@/lib/validation/follow-ups";
import type { WorkspaceData } from "@/lib/workspace/types";
import { followUp, person, workspace } from "./helpers";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
const fx = vi.hoisted(() => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));
vi.mock("@/app/actions/follow-ups", () => fx);
vi.mock("@/app/actions/entries", () => ({
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));

const { FollowUpsSection } = await import("@/components/follow-ups/follow-ups-section");

const ada = person({ name: "Ada Example" });
const ADA = { id: ada.id, kind: "person" as const, name: ada.name };
const T = "2026-12-02T10:00:00Z";
const stored = (p: FollowUpCreateInput, extra: Partial<FollowUpRow> = {}): FollowUpRow => ({
  ...p, owner_id: "u", is_completed: false, completed_at: null, meeting_note_kind: "meeting",
  created_at: T, updated_at: T, ...extra,
});
const failure = (kind: string, message = `${kind} message`, fieldErrors?: Record<string, string>) =>
  ({ ok: false, kind, message, fieldErrors });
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

function setup(data: WorkspaceData = workspace({ people: [ada] })) {
  const registry = new AutosaveRegistry();
  const ui = (d: WorkspaceData) => (
    <AutosaveProvider registry={registry}>
      <WorkspaceProvider initial={d}>
        <FollowUpsSection entity={ADA} />
        <Probe />
      </WorkspaceProvider>
    </AutosaveProvider>
  );
  const result = render(ui(data));
  return { registry, refresh: (d: WorkspaceData) => result.rerender(ui(d)) };
}

const user = userEvent.setup();
const sent = (call = 0) => fx.createFollowUp.mock.calls[call][0] as FollowUpCreateInput;
const title = () => screen.getByLabelText("Title") as HTMLInputElement;
const button = (name: string | RegExp) => within(screen.getByRole("dialog")).getByRole("button", { name });

async function startCreating(text = "Send portfolio link") {
  await user.click(screen.getByRole("button", { name: "Add follow-up" }));
  await user.type(title(), text);
}

/** Leaves the dialog with an uncertain outcome (no answer from the server). */
async function uncertainAttempt() {
  fx.createFollowUp.mockResolvedValueOnce(failure("unavailable", "No response from the database."));
  await startCreating();
  await user.click(button("Create"));
  await screen.findByText("Not certain whether this follow-up was saved.");
}

beforeEach(() => {
  for (const f of Object.values(fx)) f.mockReset();
  router.refresh.mockReset();
  probe.data = null;
});

describe("creating", () => {
  it("validates the title before sending anything", async () => {
    setup();
    await user.click(screen.getByRole("button", { name: "Add follow-up" }));
    await user.click(button("Create"));
    expect(await screen.findByText("Required")).toBeTruthy();
    expect(title().getAttribute("aria-invalid")).toBe("true");
    expect(fx.createFollowUp).not.toHaveBeenCalled();
  });

  it("sends one normalized payload with a generated id and shows the server's row", async () => {
    fx.createFollowUp.mockImplementation(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    const { registry } = setup();
    await startCreating("  Send portfolio link  ");
    fireEvent.change(screen.getByLabelText(/Due date/), { target: { value: "2099-01-15" } });
    expect(registry.hasAnythingUnsaved()).toBe(true);
    await user.click(button("Create"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({
      entity_id: ada.id, entity_kind: "person", title: "Send portfolio link", description: null, due_date: "2099-01-15",
      meeting_note_id: null, meeting_person_id: null,
    });
    expect(sent().id).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByText("Send portfolio link")).toBeTruthy();
    expect(screen.getByText(/added to Upcoming/)).toBeTruthy();
    expect(registry.hasAnythingUnsaved()).toBe(false);
  });

  it("double-clicking Save submits only once", async () => {
    const answer = deferred<unknown>();
    fx.createFollowUp.mockReturnValue(answer.promise);
    setup();
    await startCreating();
    const form = screen.getByRole("dialog").querySelector("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1);
    expect(button("Saving…").hasAttribute("disabled")).toBe(true);
    // Escape does not close the dialog while a request is in flight.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => answer.resolve({ ok: true, data: stored(sent()) }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("server validation errors keep the input editable and the id", async () => {
    fx.createFollowUp
      .mockResolvedValueOnce(failure("validation", "Please check the highlighted fields.", { title: "Must be at most 200 characters" }))
      .mockImplementationOnce(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    setup();
    await startCreating();
    await user.click(button("Create"));
    expect(await screen.findByText("Must be at most 200 characters")).toBeTruthy();
    expect(title().readOnly).toBe(false);
    await user.type(title(), " soon");
    await user.click(button("Create"));
    await waitFor(() => expect(fx.createFollowUp).toHaveBeenCalledTimes(2));
    expect(sent(1).id).toBe(sent(0).id);
    expect(sent(1).title).toBe("Send portfolio link soon");
  });

  it("a retryable failure offers Retry with the same id and payload", async () => {
    fx.createFollowUp
      .mockResolvedValueOnce(failure("retryable", "The database was busy and the change was not applied."))
      .mockImplementationOnce(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    setup();
    await startCreating();
    await user.click(button("Create"));
    expect(await screen.findByText(/was busy/)).toBeTruthy();
    await user.click(button("Retry"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(1)).toEqual(sent(0));
  });

  it("session recovery: the input is kept, sign-in opens in a new tab, Retry re-sends the same request", async () => {
    fx.createFollowUp
      .mockResolvedValueOnce(failure("unauthorized", "Your session has expired. Nothing was saved."))
      .mockImplementationOnce(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    const { registry } = setup();
    await startCreating();
    await user.click(button("Create"));
    const link = await screen.findByRole("link", { name: /Sign in again/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(title().value).toBe("Send portfolio link");
    expect(registry.hasAnythingUnsaved()).toBe(true);
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1); // no automatic retry
    await user.click(button("Retry"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(1)).toEqual(sent(0));
  });

  it("a confirmed deleted entry closes the form and explains why", async () => {
    fx.createFollowUp.mockResolvedValueOnce(failure("invalid", "The linked entry no longer exists.", { entity_id: "Choose an existing entry" }));
    setup();
    await startCreating();
    await user.click(button("Create"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.refresh).toHaveBeenCalled();
  });
});

describe("uncertain outcomes", () => {
  it("locks the payload; Retry re-sends it unchanged; a later definitive rejection keeps it uncertain", async () => {
    setup();
    await uncertainAttempt();
    expect(title().readOnly).toBe(true);
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /^Create/ })).toBeNull();

    fx.createFollowUp.mockResolvedValueOnce(failure("retryable", "The database was busy and the change was not applied."));
    await user.click(button("Retry"));
    await waitFor(() => expect(fx.createFollowUp).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Not certain whether this follow-up was saved.")).toBeTruthy();
    expect(title().readOnly).toBe(true);
    expect(sent(1)).toEqual(sent(0));

    fx.createFollowUp.mockImplementationOnce(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    await user.click(button("Retry"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(2)).toEqual(sent(0));
  });

  it("a network failure of the call itself is uncertain too", async () => {
    fx.createFollowUp.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    setup();
    await startCreating();
    await user.click(button("Create"));
    expect(await screen.findByText("Not certain whether this follow-up was saved.")).toBeTruthy();
    expect(button("Retry")).toBeTruthy();
  });

  it("refreshed workspace data showing the same id does NOT resolve the attempt", async () => {
    const { refresh } = setup();
    await uncertainAttempt();
    refresh(workspace({ people: [ada], followUps: [stored(sent())] }));
    expect(await screen.findByText("Send portfolio link", { selector: "li p" })).toBeTruthy();
    expect(screen.getByText("Not certain whether this follow-up was saved.")).toBeTruthy();
    expect(button("Retry")).toBeTruthy();
    expect(screen.queryByText("Possible duplicate")).toBeNull();
  });

  it("Check: a matching record resolves the attempt and reveals the follow-up", async () => {
    setup();
    await uncertainAttempt();
    fx.findFollowUp.mockImplementationOnce(async (id: string) => ({ ok: true, data: stored(sent(), { id }) }));
    await user.click(button("Check whether it was saved"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fx.findFollowUp).toHaveBeenCalledWith(sent().id);
    expect(probe.data!.followUps.map((f) => f.id)).toEqual([sent().id]);
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1);
  });

  it("Check: nothing accessible does not claim failure; Retry keeps the original id", async () => {
    setup();
    await uncertainAttempt();
    fx.findFollowUp.mockResolvedValueOnce({ ok: true, data: null });
    await user.click(button("Check whether it was saved"));
    expect(await screen.findByText(/does not prove the earlier request failed/)).toBeTruthy();
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Save as new/ })).toBeNull();
    fx.createFollowUp.mockImplementationOnce(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    await user.click(button("Retry"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(1)).toEqual(sent(0));
  });

  it("discarding asks with explicit uncertainty wording and reloads the data", async () => {
    setup();
    await uncertainAttempt();
    await user.click(button("Discard…"));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/may already have been saved/);
    await user.click(within(confirm).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.refresh).toHaveBeenCalled();
  });
});

describe("id conflicts", () => {
  async function conflictAttempt() {
    fx.createFollowUp.mockResolvedValueOnce(failure("id_conflict", "A follow-up with the same id but different content already exists."));
    await startCreating();
    await user.click(button("Create"));
    await screen.findByText("A follow-up with this id already exists with different content.");
  }

  it("a failed check cannot enable a replacement id", async () => {
    setup();
    await conflictAttempt();
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Save as new/ })).toBeNull();
    fx.findFollowUp.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(button("Check whether it was saved"));
    expect(await screen.findByText(/check did not complete/)).toBeTruthy();
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Save as new/ })).toBeNull();
    fx.findFollowUp.mockResolvedValueOnce(failure("unavailable"));
    await user.click(button("Check whether it was saved"));
    await waitFor(() => expect(fx.findFollowUp).toHaveBeenCalledTimes(2));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Save as new/ })).toBeNull();
  });

  it("a differing record is shown, never overwritten; a new id needs the explicit Save as new", async () => {
    setup();
    await conflictAttempt();
    const existing = stored(sent(), { title: "Send portfolio link (edited)", is_completed: true, completed_at: T });
    fx.findFollowUp.mockResolvedValueOnce({ ok: true, data: existing });
    await user.click(button("Check whether it was saved"));
    expect(await screen.findByText(/Found a follow-up with this id: “Send portfolio link \(edited\)”/)).toBeTruthy();
    expect(fx.updateFollowUp).not.toHaveBeenCalled();
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1);
    expect(probe.data!.followUps).toEqual([existing]); // revealed as stored, unchanged

    await user.click(button("Save as new…"));
    expect(screen.getByText("This will be saved as a separate, new follow-up.")).toBeTruthy();
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1); // nothing sent until the user confirms
    expect(title().readOnly).toBe(false);
    fx.createFollowUp.mockImplementationOnce(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    await user.click(button("Create"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(1).id).not.toBe(sent(0).id);
    expect(sent(1).title).toBe(sent(0).title);
  });

  it("Edit existing opens the found follow-up for editing (explicitly)", async () => {
    setup();
    await conflictAttempt();
    const existing = stored(sent(), { title: "Send portfolio link (edited)" });
    fx.findFollowUp.mockResolvedValueOnce({ ok: true, data: existing });
    await user.click(button("Check whether it was saved"));
    await user.click(await screen.findByRole("button", { name: "Edit existing" }));
    expect(await screen.findByRole("heading", { name: "Edit follow-up" })).toBeTruthy();
    expect(title().value).toBe("Send portfolio link (edited)");
    expect(fx.updateFollowUp).not.toHaveBeenCalled();
  });

  it("nothing accessible after a conflict: Retry (same id) and Save as new are both offered", async () => {
    setup();
    await conflictAttempt();
    fx.findFollowUp.mockResolvedValueOnce({ ok: true, data: null });
    await user.click(button("Check whether it was saved"));
    expect(await screen.findByText(/may belong to a record you cannot see/)).toBeTruthy();
    expect(button("Retry")).toBeTruthy();
    expect(button("Save as new…")).toBeTruthy();
  });
});

describe("duplicate warnings", () => {
  const existing = [
    followUp({ entity_id: ada.id, title: "Send portfolio link" }),
    followUp({ entity_id: ada.id, title: "Book coffee chat" }),
    followUp({ entity_id: ada.id, title: "Share case study", is_completed: true, completed_at: T }),
  ];

  it("warns for an open follow-up with the same normalized title and allows creating anyway", async () => {
    fx.createFollowUp.mockImplementation(async (p: FollowUpCreateInput) => ({ ok: true, data: stored(p) }));
    setup(workspace({ people: [ada], followUps: existing }));
    await startCreating("send PORTFOLIO-link");
    expect(screen.getByText("Possible duplicate")).toBeTruthy();
    await user.click(button("Create anyway"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fx.createFollowUp).toHaveBeenCalledTimes(1);
  });

  it("ignores completed follow-ups and titles without letters or digits", async () => {
    setup(workspace({ people: [ada], followUps: [...existing, followUp({ entity_id: ada.id, title: "!!!" })] }));
    await startCreating("Share case study");
    expect(screen.queryByText("Possible duplicate")).toBeNull();
    await user.clear(title());
    await user.type(title(), "?!");
    expect(screen.queryByText("Possible duplicate")).toBeNull();
  });

  it("the acknowledgement belongs to that title: a retry keeps it, a changed title asks again", async () => {
    fx.createFollowUp.mockResolvedValueOnce(failure("retryable", "The database was busy and the change was not applied."));
    setup(workspace({ people: [ada], followUps: existing }));
    await startCreating("Send portfolio link");
    await user.click(button("Create anyway"));
    expect(await screen.findByText(/was busy/)).toBeTruthy();
    expect(button("Retry")).toBeTruthy(); // same title: already acknowledged
    await user.clear(title());
    await user.type(title(), "Book coffee chat");
    expect(button("Create anyway")).toBeTruthy();
  });
});

describe("discarding and refreshes", () => {
  it("asks before discarding a changed draft and keeps it on Keep editing", async () => {
    setup();
    await startCreating();
    await user.keyboard("{Escape}");
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/has not been saved yet/);
    await user.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    expect(title().value).toBe("Send portfolio link");
  });

  it("an untouched dialog closes at once", async () => {
    setup();
    await user.click(screen.getByRole("button", { name: "Add follow-up" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("a workspace refresh while the request is pending keeps the attempt", async () => {
    const answer = deferred<unknown>();
    fx.createFollowUp.mockReturnValueOnce(answer.promise);
    const { refresh } = setup();
    await startCreating();
    await user.click(button("Create"));
    const other = followUp({ entity_id: ada.id, title: "Book coffee chat" });
    refresh(workspace({ people: [ada], followUps: [other] }));
    expect(button("Saving…")).toBeTruthy();
    expect(title().value).toBe("Send portfolio link");
    await act(async () => answer.resolve({ ok: true, data: stored(sent()) }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(probe.data!.followUps.map((f) => f.title).sort()).toEqual(["Book coffee chat", "Send portfolio link"]);
  });
});
