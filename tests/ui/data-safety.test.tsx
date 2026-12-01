// @vitest-environment jsdom
/**
 * Data safety: save-before-sign-out, session recovery, discard
 * confirmations for unfinished forms, and the registry bookkeeping behind them.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SaveOutcome } from "@/lib/autosave/controller";
import { AutosaveRegistry } from "@/lib/autosave/registry";
import { company, person, renderWithProviders, workspace } from "./helpers";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));
const auth = { signOut: vi.fn(), signIn: vi.fn() };
vi.mock("@/app/actions/auth", () => auth);
const entries = { createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn() };
const details = {
  createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), createRelationship: vi.fn(),
  updateRelationship: vi.fn(), deleteRelationship: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(),
  deleteTag: vi.fn(), addTagToEntity: vi.fn(), removeTagFromEntity: vi.fn(),
};
vi.mock("@/app/actions/entries", () => entries);
vi.mock("@/app/actions/details", () => details);

const { SignOutButton } = await import("@/components/auth/sign-out-button");
const { SaveStatus } = await import("@/components/autosave/save-status");
const { CreateEntryDialog } = await import("@/components/entries/create-entry-dialog");
const { ConnectionsTab } = await import("@/components/connections/connections-tab");

type Row = { id: string; name: string; updated_at: string };
const row: Row = { id: "r1", name: "Old", updated_at: "2026-01-01T00:00:00Z" };

/** A registry with one record whose save resolves to `outcome` (or rejects). */
function registryWith(save: (patch: Partial<Row>) => Promise<SaveOutcome<Row>>) {
  const registry = new AutosaveRegistry();
  const controller = registry.get<Row>("rec:r1", () => ({ initial: row, save }));
  return { registry, controller };
}
const ok = async (patch: Partial<Row>): Promise<SaveOutcome<Row>> => ({ ok: true, row: { ...row, ...patch, updated_at: "2026-01-02T00:00:00Z" } });

beforeEach(() => {
  for (const fn of [...Object.values(auth), ...Object.values(entries), ...Object.values(details)]) fn.mockReset();
});

describe("sign-out protection", () => {
  it("signs out immediately when nothing is unsaved", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SignOutButton />, workspace(), new AutosaveRegistry());
    await user.click(screen.getByRole("button", { name: /Sign out/ }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
  });

  it("saves a pending edit first, then signs out", async () => {
    const save = vi.fn(ok);
    const { registry, controller } = registryWith(save);
    controller.set("name", "Typed just before signing out"); // still waiting for the autosave delay
    const user = userEvent.setup();
    renderWithProviders(<SignOutButton />, workspace(), registry);
    await user.click(screen.getByRole("button", { name: /Sign out/ }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({ name: "Typed just before signing out" });
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(auth.signOut.mock.invocationCallOrder[0]);
  });

  it("explains unsaved changes (offline) and lets me stay; nothing is discarded", async () => {
    const { registry, controller } = registryWith(async () => { throw new TypeError("Failed to fetch"); });
    controller.set("name", "Offline edit");
    const user = userEvent.setup();
    renderWithProviders(<SignOutButton />, workspace(), registry);
    await user.click(screen.getByRole("button", { name: /Sign out/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    expect(dialog.textContent).toMatch(/1 item has changes that are not saved/);
    expect(dialog.textContent).toMatch(/offline/);
    await user.click(screen.getByRole("button", { name: "Stay signed in" }));
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(controller.getValue("name")).toBe("Offline edit");
    expect(controller.hasUnsaved()).toBe(true);
  });

  it("signs out only after explicit confirmation when changes cannot be saved (expired session)", async () => {
    const { registry, controller } = registryWith(async () => ({ ok: false, kind: "unauthorized", message: "expired" }));
    controller.set("name", "Edit");
    const user = userEvent.setup();
    renderWithProviders(<SignOutButton />, workspace(), registry);
    await user.click(screen.getByRole("button", { name: /Sign out/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/session has expired/);
    await user.click(screen.getByRole("button", { name: "Discard and sign out" }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
  });

  it("counts open forms with typed input", async () => {
    const registry = new AutosaveRegistry();
    registry.setUnfinishedForm("form-1", true);
    const user = userEvent.setup();
    renderWithProviders(<SignOutButton />, workspace(), registry);
    await user.click(screen.getByRole("button", { name: /Sign out/ }));
    expect((await screen.findByRole("alertdialog")).textContent).toMatch(/1 form is still open with typed input/);
  });
});

describe("session recovery", () => {
  it("a signed-out failure offers Retry and 'Sign in again' in a new tab", () => {
    renderWithProviders(
      <SaveStatus snapshot={{ status: "failed", failure: { kind: "unauthorized", message: "x" }, values: {}, fieldErrors: {}, hasUnsaved: true } as never} onRetry={() => {}} />,
      workspace(),
    );
    const link = screen.getByRole("link", { name: /Sign in again \(new tab\)/ });
    expect(link.getAttribute("href")).toBe("/reauthenticated");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("retries signed-out and offline failures when the tab regains focus, keeping drafts until saved", async () => {
    let signedIn = false;
    const save = vi.fn(async (patch: Partial<Row>): Promise<SaveOutcome<Row>> =>
      signedIn ? ok(patch) : { ok: false, kind: "unauthorized", message: "expired" });
    const { registry, controller } = registryWith(save);
    renderWithProviders(<span />, workspace(), registry);
    await act(() => controller.flush().then(() => controller.set("name", "Keep me", { immediate: true })));
    await waitFor(() => expect(controller.getSnapshot().failure?.kind).toBe("unauthorized"));
    expect(controller.getValue("name")).toBe("Keep me");

    signedIn = true; // signed in again in another tab
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(controller.getSnapshot().status).toBe("saved"));
    expect(controller.hasUnsaved()).toBe(false);
  });

  it("does not retry validation or server failures on focus", async () => {
    const save = vi.fn(async (): Promise<SaveOutcome<Row>> => ({ ok: false, kind: "server", message: "boom" }));
    const { registry, controller } = registryWith(save);
    renderWithProviders(<span />, workspace(), registry);
    await act(async () => { controller.set("name", "x", { immediate: true }); });
    await waitFor(() => expect(controller.getSnapshot().status).toBe("failed"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("warns before closing the tab when a form holds typed input", () => {
    const registry = new AutosaveRegistry();
    renderWithProviders(<span />, workspace(), registry);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    registry.setUnfinishedForm("f", true);
    const again = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(true);
  });
});

describe("unfinished forms", () => {
  it("an untouched create dialog closes without asking", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<CreateEntryDialog kind="company" open onOpenChange={onOpenChange} onCreated={() => {}} />, workspace());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before discarding a typed name (Cancel or Escape); Keep editing keeps it", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    const { registry } = renderWithProviders(
      <CreateEntryDialog kind="company" open onOpenChange={onOpenChange} onCreated={() => {}} />,
      workspace({ companies: [company({ name: "Acme" })] }),
    );
    await user.type(screen.getByLabelText("Name"), "Globex");
    expect(registry.hasAnythingUnsaved()).toBe(true);
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("alertdialog", { name: "Discard the new company?" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Globex");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(entries.createEntry).not.toHaveBeenCalled();
  });

  it("asks before discarding a started connection; an untouched one cancels at once", async () => {
    const ada = person({ name: "Ada" });
    const acme = company({ name: "Acme" });
    const user = userEvent.setup();
    renderWithProviders(<ConnectionsTab self={{ id: ada.id, kind: "person", name: "Ada" }} />, workspace({ people: [ada], companies: [acme] }));

    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Connect to" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add connection" }));
    await user.click(screen.getByRole("combobox", { name: "Connect to" }));
    await user.click(await screen.findByRole("option", { name: "Acme" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Discard the new connection?" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("combobox", { name: "Connect to" }).textContent).toContain("Acme");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("combobox", { name: "Connect to" })).toBeNull();
    expect(details.createRelationship).not.toHaveBeenCalled();
  });
});

describe("registry bookkeeping", () => {
  it("summarises unsaved records, forms and failure reasons", async () => {
    const { registry, controller } = registryWith(async () => { throw new TypeError("Failed to fetch"); });
    expect(registry.unsavedDetails()).toEqual({ records: 0, forms: 0, offline: false, signedOut: false });
    controller.set("name", "x", { immediate: true });
    await waitFor(() => expect(controller.getSnapshot().status).toBe("failed"));
    registry.setUnfinishedForm("a", true);
    registry.setUnfinishedForm("b", true);
    registry.setUnfinishedForm("b", false);
    expect(registry.unsavedDetails()).toEqual({ records: 1, forms: 1, offline: true, signedOut: false });
    expect(registry.getSummary()).toMatchObject({ failed: 1, networkFailed: 1, signedOut: 0 });
  });
});
