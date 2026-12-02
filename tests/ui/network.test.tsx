// @vitest-environment jsdom
/**
 * The network page in jsdom: collapsing, grouped relationships, Focused
 * Network, search, filters, position saving and empty states.
 * Drag gestures, zoom and connecting by dragging need a real browser and are
 * covered by the browser tests (e2e/graph.spec.ts) and manual testing.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodePositionRow } from "@/lib/db/database.types";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, person, relationship, renderWithProviders, task, workspace } from "./helpers";

// --- browser APIs React Flow needs (per React Flow's testing guide) ----------
beforeAll(() => {
  class ResizeObserverMock {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
  class DOMMatrixReadOnlyMock {
    m22 = 1;
  }
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = DOMMatrixReadOnlyMock;
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get() { return parseFloat(this.style.height) || 50; } },
    offsetWidth: { configurable: true, get() { return parseFloat(this.style.width) || 200; } },
  });
  (SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () =>
    ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect;
});

// --- app mocks ---------------------------------------------------------------
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/network",
}));
vi.mock("@/components/workspace/use-selection", async () => {
  const { useState } = await import("react");
  return { useSelection: () => useState<string | null>(null), useRevealedNote: () => [null, () => {}] };
});
const graphActions = { saveNodePositions: vi.fn() };
vi.mock("@/app/actions/graph", () => graphActions);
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

const { NetworkScreen } = await import("@/components/network/network-view");
const { TooltipProvider } = await import("@/components/ui/tooltip");

beforeEach(() => {
  window.localStorage.clear();
  for (const fn of [graphActions.saveNodePositions, ...Object.values(entries), ...Object.values(details)]) fn.mockReset();
  graphActions.saveNodePositions.mockResolvedValue({ ok: true, data: null });
});

const rel = (s: { id: string; kind: string }, t: { id: string; kind: string }, p: Parameters<typeof relationship>[0] = {}) =>
  relationship({ source_id: s.id, source_kind: s.kind as never, target_id: t.id, target_kind: t.kind as never, ...p });

function fixture() {
  const root = task({ name: "Root task" });
  const sub = task({ name: "Subtask one", parent_id: root.id });
  const acme = company({ name: "Acme", interest_level: "high" });
  const anna = person({ name: "Anna", contact_status: "met" });
  const bob = person({ name: "Bob" });
  const carl = person({ name: "Carl" });
  const data = workspace({
    tasks: [root, sub],
    companies: [acme],
    people: [anna, bob, carl],
    relationships: [
      rel(anna, acme, { type_id: "type-works_at", custom_label: null, confidence: "confirmed" }),
      rel(anna, sub, { type_id: "type-has_expertise_in", custom_label: null }),
      rel(anna, bob, { type_id: "type-recommended", custom_label: null, description: "Met at a conference" }),
      rel(bob, anna, { type_id: "type-introduced_me_to", custom_label: null, confidence: "indicated" }),
      rel(bob, carl, { type_id: "type-knows", custom_label: null, is_directed: false }),
    ],
  });
  return { data, root, sub, acme, anna, bob, carl };
}

const positionsFor = (data: WorkspaceData): NodePositionRow[] =>
  [...data.tasks, ...data.companies, ...data.people].map((e, i) => ({
    entity_id: e.id, entity_kind: e.kind, owner_id: "u", x: i * 300, y: 0, updated_at: "t",
  }));

const node = (name: string) => screen.queryByText(name, { selector: ".react-flow__node p" });

function renderNetwork(data: WorkspaceData, positions = positionsFor(data)) {
  return renderWithProviders(<TooltipProvider><NetworkScreen positions={positions} /></TooltipProvider>, data);
}

describe("network graph", () => {
  it("renders every entry and the empty state", async () => {
    const f = fixture();
    renderNetwork(f.data);
    for (const name of ["Root task", "Subtask one", "Acme", "Anna", "Bob", "Carl"]) expect(node(name)).not.toBeNull();
  });

  it("shows an empty-network message", () => {
    renderNetwork(workspace(), []);
    expect(screen.getByText("Your network is empty.")).toBeTruthy();
  });

  it("collapses a task into count badges without changing data, and expands it again", async () => {
    const f = fixture();
    renderNetwork(f.data);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Root task", hidden: true }));
    await waitFor(() => expect(node("Subtask one")).toBeNull());
    expect(screen.getByText(/1 hidden subtask · 1 hidden connection/)).toBeTruthy();
    expect(node("Anna")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Root task", hidden: true }));
    await waitFor(() => expect(node("Subtask one")).not.toBeNull());
    expect(entries.updateEntry).not.toHaveBeenCalled();
    expect(details.updateRelationship).not.toHaveBeenCalled();
  });

  it("groups several relationships between two people and lists each one when selected", async () => {
    const f = fixture();
    renderNetwork(f.data);
    const group = await screen.findByRole("button", { name: "2 relationships – show all", hidden: true });
    fireEvent.click(group);
    const panel = await screen.findByRole("region", { name: "Relationships" });
    expect(within(panel).getByText("Recommended")).toBeTruthy();
    expect(within(panel).getByText("Introduced me to")).toBeTruthy();
    expect(within(panel).getByText("Anna → Bob")).toBeTruthy();
    expect(within(panel).getByText("Bob → Anna")).toBeTruthy();
    expect(within(panel).getByText("Indicated")).toBeTruthy();
    expect(within(panel).getByText("Met at a conference")).toBeTruthy();
  });

  it("Focused Network: depth 1 by default, switchable to 2", async () => {
    const f = fixture();
    renderNetwork(f.data);
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Focused" }));
    expect(screen.getByText("Choose an entry to focus on.")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Full network" }));
    fireEvent.doubleClick(node("Carl")!); // double-click focuses (and switches to Focused)
    await waitFor(() => expect(screen.getByRole("radio", { name: "Focused" }).getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(node("Anna")).toBeNull());
    expect(node("Carl")).not.toBeNull();
    expect(node("Bob")).not.toBeNull();
    await user.click(screen.getByRole("radio", { name: "Depth 2" }));
    await waitFor(() => expect(node("Anna")).not.toBeNull());
    expect(node("Acme")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Full network" }));
    await waitFor(() => expect(node("Acme")).not.toBeNull());
  });

  it("search highlights matches and opens the chosen entry", async () => {
    const f = fixture();
    renderNetwork(f.data);
    const user = userEvent.setup();
    await user.type(screen.getByRole("combobox", { name: "Search the network" }), "acm");
    const list = screen.getByRole("listbox");
    await user.click(within(list).getByRole("button", { name: /Acme/ }));
    expect(await screen.findByRole("region", { name: "Company details" })).toBeTruthy();
    const acmeNode = node("Acme")!.closest(".react-flow__node")!;
    expect(acmeNode.querySelector(".ring-yellow-400")).not.toBeNull();
  });

  it("strict and contextual filtering", async () => {
    const f = fixture();
    renderNetwork(f.data);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("checkbox", { name: "Companies" }));
    await waitFor(() => expect(node("Anna")).toBeNull());
    expect(node("Acme")).not.toBeNull();
    await user.click(screen.getByRole("radio", { name: "Matches + linked" }));
    await waitFor(() => expect(node("Anna")).not.toBeNull());
    expect(node("Bob")).toBeNull();
    expect(screen.getByText(/Filtered \(contextual\)/)).toBeTruthy();
  });

  it("saves generated positions for new entries once, in one batch", async () => {
    const f = fixture();
    renderNetwork(f.data, []);
    await waitFor(() => expect(graphActions.saveNodePositions).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const sent = graphActions.saveNodePositions.mock.calls[0][0] as { entity_id: string }[];
    expect(sent.map((p) => p.entity_id).sort()).toEqual(
      [f.root, f.sub, f.acme, f.anna, f.bob, f.carl].map((e) => e.id).sort(),
    );
    await act(() => new Promise((r) => setTimeout(r, 900)));
    expect(graphActions.saveNodePositions).toHaveBeenCalledTimes(1);
  });

  it("does not write anything when every entry already has a saved position", async () => {
    const f = fixture();
    renderNetwork(f.data);
    await act(() => new Promise((r) => setTimeout(r, 900)));
    expect(graphActions.saveNodePositions).not.toHaveBeenCalled();
  });

  it("saves a keyboard move (arrow keys) of the selected node", async () => {
    const f = fixture();
    renderNetwork(f.data);
    const wrapper = node("Acme")!.closest<HTMLElement>(".react-flow__node")!;
    fireEvent.click(wrapper);
    fireEvent.keyDown(wrapper, { key: "ArrowRight" });
    await waitFor(() => expect(graphActions.saveNodePositions).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const [saved] = graphActions.saveNodePositions.mock.calls[0][0] as { entity_id: string; x: number; y: number }[];
    const before = positionsFor(f.data).find((p) => p.entity_id === f.acme.id)!;
    expect(saved).toMatchObject({ entity_id: f.acme.id, x: before.x + 5, y: before.y });
  });

  it("opens the details panel when a focused node is chosen with Enter (keyboard)", async () => {
    const f = fixture();
    renderNetwork(f.data);
    const wrapper = node("Acme")!.closest<HTMLElement>(".react-flow__node")!;
    wrapper.focus();
    fireEvent.keyDown(wrapper, { key: "Enter" });
    expect(await screen.findByRole("region", { name: "Company details" })).toBeTruthy();
    // Enter on the collapse button only toggles the task, it does not open the panel.
    const toggle = screen.getByRole("button", { name: "Collapse Root task", hidden: true });
    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(screen.queryByRole("region", { name: "Task details" })).toBeNull();
  });

  it("shows a failed layout save with Retry and keeps the layout", async () => {
    const f = fixture();
    graphActions.saveNodePositions.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderNetwork(f.data, []);
    expect(await screen.findByText("Offline – not saved", {}, { timeout: 3000 })).toBeTruthy();
    expect(node("Anna")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(graphActions.saveNodePositions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Offline – not saved")).toBeNull());
  });
});

describe("graph editing dialogs", () => {
  it("connect dialog after a drag is prefilled with both entries and the drag direction", async () => {
    const { ConnectDialog } = await import("@/components/network/connect-dialog");
    const f = fixture();
    const created = relationship({ source_id: f.carl.id, target_id: f.acme.id, target_kind: "company" });
    details.createRelationship.mockResolvedValue({ ok: true, data: created });
    const onCreated = vi.fn();
    const onClose = vi.fn();
    renderWithProviders(<ConnectDialog sourceId={f.carl.id} targetId={f.acme.id} onClose={onClose} onCreated={onCreated} />, f.data);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "New connection" });
    expect(within(dialog).getByRole("combobox", { name: "Connect to" }).textContent).toContain("Acme");
    expect(within(dialog).getByText("Direction: Carl → Acme")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add connection" }));
    expect(details.createRelationship).toHaveBeenCalledWith(expect.objectContaining({
      source_id: f.carl.id, target_id: f.acme.id, type_id: "type-works_at",
    }));
    expect(onCreated).toHaveBeenCalledWith(created);
    expect(onClose).toHaveBeenCalled();
  });

  it("quick-create lets the user choose among the kinds that can be connected", async () => {
    const { CreateEntryDialog } = await import("@/components/entries/create-entry-dialog");
    const created = company({ name: "Globex" });
    entries.createEntry.mockResolvedValue({ ok: true, data: created });
    const onCreated = vi.fn();
    renderWithProviders(
      <CreateEntryDialog kind="task" kindOptions={["task", "company", "person"]} open onOpenChange={() => {}} onCreated={onCreated} />,
      workspace(),
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Company" }));
    expect(screen.getByRole("heading", { name: "New company" })).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), "Globex");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(entries.createEntry).toHaveBeenCalledWith("company", { name: "Globex" });
    expect(onCreated).toHaveBeenCalledWith(created);
  });
});
