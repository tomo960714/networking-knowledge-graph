// @vitest-environment jsdom
/**
 * Details panel: autosave states, network vs validation failures, retry,
 * stale-response protection and keeping drafts across entry switches.
 */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { company, person, renderWithProviders, task, workspace } from "./helpers";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/companies",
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

const { DetailsPanel } = await import("@/components/entries/details-panel");

const echo = (row: object) => async (_kind: string, _id: string, patch: object) => ({
  ok: true, data: { ...row, ...patch, updated_at: new Date().toISOString() },
});

beforeEach(() => {
  updateEntry.mockReset();
});

describe("details panel autosave", () => {
  it("saves an edited field after a pause and shows Saving → Saved", async () => {
    const acme = company({ name: "Acme" });
    let release!: () => void;
    updateEntry.mockImplementation(async (k: string, id: string, patch: object) => {
      await new Promise<void>((r) => (release = r));
      return echo(acme)(k, id, patch);
    });
    const user = userEvent.setup();
    renderWithProviders(<DetailsPanel kind="company" row={acme} onClose={() => {}} onSelect={() => {}} />, workspace({ companies: [acme] }));

    await user.type(screen.getByLabelText("Industry"), "Fintech");
    await waitFor(() => expect(updateEntry).toHaveBeenCalledWith("company", acme.id, { industry: "Fintech" }), { timeout: 2000 });
    expect(screen.getAllByText("Saving…").length).toBeGreaterThan(0);
    await act(async () => release());
    await screen.findByText("Saved");
  });

  it("network failure keeps the typed value, says Offline, and Retry saves it", async () => {
    const acme = company({ name: "Acme" });
    updateEntry.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockImplementation(echo(acme));
    const user = userEvent.setup();
    renderWithProviders(<DetailsPanel kind="company" row={acme} onClose={() => {}} onSelect={() => {}} />, workspace({ companies: [acme] }));

    const field = screen.getByLabelText("Location");
    await user.type(field, "Budapest");
    await user.tab(); // blur saves immediately
    await screen.findByText("Offline – not saved");
    expect((field as HTMLInputElement).value).toBe("Budapest");

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Saved");
    expect(updateEntry).toHaveBeenLastCalledWith("company", acme.id, { location: "Budapest" });
  });

  it("validation errors are shown on the field and nothing invalid is sent", async () => {
    const ada = person({ name: "Ada" });
    updateEntry.mockImplementation(echo(ada));
    const user = userEvent.setup();
    renderWithProviders(<DetailsPanel kind="person" row={ada} onClose={() => {}} onSelect={() => {}} />, workspace({ people: [ada] }));

    await user.type(screen.getByLabelText("LinkedIn"), "not a url");
    await user.tab();
    await screen.findByText("Not saved – check fields");
    expect(screen.getByText(/valid web address/i)).toBeTruthy();
    expect(updateEntry).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(); // fix the field instead
  });

  it("shows a server-side failure (e.g. task cycle) without losing the edit", async () => {
    const root = task({ name: "Root" });
    updateEntry.mockResolvedValue({ ok: false, kind: "invalid", message: "Task hierarchy cycle" });
    const user = userEvent.setup();
    renderWithProviders(<DetailsPanel kind="task" row={root} onClose={() => {}} onSelect={() => {}} />, workspace({ tasks: [root] }));
    const field = screen.getByLabelText("Description");
    await user.type(field, "x");
    await user.tab();
    await screen.findByText("Not saved – check fields");
    expect((field as HTMLTextAreaElement).value).toBe("x");
  });

  it("a slow response does not overwrite newer typing, then the newer value is saved", async () => {
    const acme = company({ name: "Acme" });
    const releases: (() => void)[] = [];
    updateEntry.mockImplementation(async (k: string, id: string, patch: object) => {
      await new Promise<void>((r) => releases.push(r));
      return echo(acme)(k, id, patch);
    });
    const user = userEvent.setup();
    renderWithProviders(<DetailsPanel kind="company" row={acme} onClose={() => {}} onSelect={() => {}} />, workspace({ companies: [acme] }));

    const field = screen.getByLabelText("Industry") as HTMLInputElement;
    await user.type(field, "Fin");
    await user.tab(); // save #1: "Fin" (held open)
    await waitFor(() => expect(updateEntry).toHaveBeenCalledTimes(1));
    await user.type(field, "tech"); // newer edit while #1 is in flight
    await act(async () => releases[0]());
    expect(field.value).toBe("Fintech"); // not reset to "Fin"
    await user.tab();
    await waitFor(() => expect(updateEntry).toHaveBeenCalledTimes(2));
    expect(updateEntry.mock.calls[1][2]).toEqual({ industry: "Fintech" });
    await act(async () => releases[1]());
    await screen.findByText("Saved");
  });

  it("keeps an unsaved draft when switching to another entry and back", async () => {
    const a = company({ name: "Alpha" });
    const b = company({ name: "Beta" });
    updateEntry.mockImplementation(() => new Promise(() => {})); // never completes
    const user = userEvent.setup();
    const data = workspace({ companies: [a, b] });
    const { registry, rerender } = renderWithProviders(
      <DetailsPanel key={a.id} kind="company" row={a} onClose={() => {}} onSelect={() => {}} />, data,
    );
    await user.type(screen.getByLabelText("Location"), "Vienna");

    const { AutosaveProvider } = await import("@/components/autosave/autosave-provider");
    const { WorkspaceProvider } = await import("@/components/workspace/workspace-provider");
    const wrap = (row: typeof a) => (
      <AutosaveProvider registry={registry}>
        <WorkspaceProvider initial={data}>
          <DetailsPanel key={row.id} kind="company" row={row} onClose={() => {}} onSelect={() => {}} />
        </WorkspaceProvider>
      </AutosaveProvider>
    );
    rerender(wrap(b)); // rapid switch to Beta
    expect((screen.getByLabelText("Location") as HTMLInputElement).value).toBe("");
    rerender(wrap(a)); // and back to Alpha
    expect((screen.getByLabelText("Location") as HTMLInputElement).value).toBe("Vienna");
    expect(registry.hasUnsaved()).toBe(true);
  });
});
