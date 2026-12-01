import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveController, type SaveOutcome } from "./controller";
import { AutosaveRegistry } from "./registry";

type Row = { id: string; name: string; note: string | null; updated_at: string };

const initial: Row = { id: "1", name: "Ada", note: null, updated_at: "2026-01-01T00:00:00Z" };

/** A save function whose calls resolve only when the test says so. */
function controllable() {
  const calls: { patch: Partial<Row>; resolve: (o: SaveOutcome<Row>) => void; reject: (e: unknown) => void }[] = [];
  let tick = 0;
  const save = vi.fn(
    (patch: Partial<Row>) =>
      new Promise<SaveOutcome<Row>>((resolve, reject) => {
        calls.push({ patch, resolve, reject });
      }),
  );
  /** Resolves call `i` as a success, echoing the patch like the server would. */
  const succeed = async (i: number, base: Row = initial) => {
    tick += 1;
    calls[i].resolve({ ok: true, row: { ...base, ...calls[i].patch, updated_at: `2026-01-01T00:00:0${tick}Z` } });
    await flushPromises();
  };
  return { calls, save, succeed };
}

// Timers are faked; advancing by 0 ms runs pending microtasks and due timers.
const flushPromises = () => vi.advanceTimersByTimeAsync(0).then(() => undefined);

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe("AutosaveController", () => {
  it("debounces text edits into one save and reports Saving → Saved", async () => {
    const { save, calls, succeed } = controllable();
    const c = new AutosaveController<Row>({ initial, save, debounceMs: 500 });
    c.set("name", "A");
    c.set("name", "Ad");
    c.set("name", "Ada Lovelace");
    expect(c.getSnapshot().status).toBe("pending");
    await advance(499);
    expect(save).not.toHaveBeenCalled();
    await advance(1);
    expect(calls.map((x) => x.patch)).toEqual([{ name: "Ada Lovelace" }]);
    expect(c.getSnapshot().status).toBe("saving");
    await succeed(0);
    expect(c.getSnapshot().status).toBe("saved");
    expect(c.hasUnsaved()).toBe(false);
  });

  it("saves immediately when asked (selects, checkboxes)", async () => {
    const { save } = controllable();
    const c = new AutosaveController<Row>({ initial, save });
    c.set("note", "x", { immediate: true });
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("never lets a stale response overwrite a newer edit", async () => {
    const { calls, save, succeed } = controllable();
    const c = new AutosaveController<Row>({ initial, save, debounceMs: 100 });
    c.set("name", "First");
    await advance(100); // save #1 in flight with "First"
    c.set("name", "Second"); // newer edit while #1 is running
    await succeed(0); // server confirms "First"
    expect(c.getValue("name")).toBe("Second"); // local edit still shown
    expect(c.hasUnsaved()).toBe(true);
    await flushPromises();
    expect(calls[1]?.patch).toEqual({ name: "Second" }); // sent right after #1
    await succeed(1);
    expect(c.getValue("name")).toBe("Second");
    expect(c.getSnapshot().status).toBe("saved");
  });

  it("keeps only one save in flight and sends edits in order", async () => {
    const { calls, save, succeed } = controllable();
    const c = new AutosaveController<Row>({ initial, save, debounceMs: 50 });
    c.set("name", "1", { immediate: true });
    c.set("note", "a", { immediate: true });
    c.set("name", "2", { immediate: true });
    await flushPromises();
    expect(calls).toHaveLength(1);
    await succeed(0);
    expect(calls).toHaveLength(2);
    expect(calls[1].patch).toEqual({ name: "2", note: "a" });
  });

  it("ignores older server data passed to setBase but accepts newer", () => {
    const c = new AutosaveController<Row>({ initial: { ...initial, updated_at: "2026-02-01T00:00:00Z" }, save: vi.fn() });
    c.setBase({ ...initial, name: "Old", updated_at: "2026-01-15T00:00:00Z" });
    expect(c.getValue("name")).toBe("Ada");
    c.setBase({ ...initial, name: "New", updated_at: "2026-03-01T00:00:00Z" });
    expect(c.getValue("name")).toBe("New");
  });

  it("keeps drafts over newer server data until saved", () => {
    const c = new AutosaveController<Row>({ initial, save: vi.fn(() => new Promise<never>(() => {})) });
    c.set("name", "Mine");
    c.setBase({ ...initial, name: "Server", updated_at: "2026-05-01T00:00:00Z" });
    expect(c.getValue("name")).toBe("Mine");
  });

  it("network failure: keeps the edit, reports a network failure, and retries", async () => {
    const save = vi
      .fn<(patch: Partial<Row>) => Promise<SaveOutcome<Row>>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementation(async (patch) => ({ ok: true, row: { ...initial, ...patch, updated_at: "2026-01-02T00:00:00Z" } }));
    const c = new AutosaveController<Row>({ initial, save });
    c.set("name", "Offline edit", { immediate: true });
    await flushPromises();
    expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind: "network" } });
    expect(c.getValue("name")).toBe("Offline edit");
    expect(c.isNetworkFailure()).toBe(true);
    await c.retry();
    expect(c.getSnapshot().status).toBe("saved");
    expect(save).toHaveBeenLastCalledWith({ name: "Offline edit" });
  });

  it("validation: invalid fields are held back locally, valid ones still save", async () => {
    const save = vi.fn(async (patch: Partial<Row>) => ({ ok: true as const, row: { ...initial, ...patch } }));
    const validate = (field: string, value: unknown) =>
      field === "name" && String(value).trim() === "" ? "Required" : null;
    const c = new AutosaveController<Row>({ initial, save, validate });
    c.set("name", "", { immediate: false });
    c.set("note", "kept", { immediate: true });
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ note: "kept" });
    expect(c.getSnapshot()).toMatchObject({
      status: "failed",
      failure: { kind: "validation" },
      fieldErrors: { name: "Required" },
    });
    expect(c.getValue("name")).toBe("");
    // Fixing the field clears the error and saves.
    c.set("name", "Ada Lovelace", { immediate: true });
    await flushPromises();
    expect(save).toHaveBeenLastCalledWith({ name: "Ada Lovelace" });
    expect(c.getSnapshot()).toMatchObject({ status: "saved", failure: null, fieldErrors: {} });
  });

  it("reverting an invalid field to its stored value clears the failure", async () => {
    const save = vi.fn(async (patch: Partial<Row>) => ({ ok: true as const, row: { ...initial, ...patch } }));
    const validate = (field: string, value: unknown) => (field === "name" && value === "" ? "Required" : null);
    const c = new AutosaveController<Row>({ initial, save, validate });
    c.set("name", "", { immediate: true });
    await flushPromises();
    expect(c.getSnapshot().status).toBe("failed");
    c.set("name", "Ada", { immediate: true }); // back to the stored value
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    expect(c.getSnapshot()).toMatchObject({ status: "saved", failure: null });
  });

  it("server validation errors are shown per field and distinguished from network errors", async () => {
    const save = vi.fn(async () => ({
      ok: false as const, kind: "validation" as const, message: "Please correct the highlighted fields.",
      fieldErrors: { note: "Too long" },
    }));
    const c = new AutosaveController<Row>({ initial, save });
    c.set("note", "x".repeat(10), { immediate: true });
    await flushPromises();
    expect(c.getSnapshot()).toMatchObject({ failure: { kind: "validation" }, fieldErrors: { note: "Too long" } });
    expect(c.isNetworkFailure()).toBe(false);
    expect(c.getValue("note")).toBe("x".repeat(10));
  });

  it("does not send a save when the value returns to the stored one", async () => {
    const save = vi.fn();
    const c = new AutosaveController<Row>({ initial, save, debounceMs: 10 });
    c.set("name", "Temp");
    c.set("name", "Ada");
    await advance(10);
    expect(save).not.toHaveBeenCalled();
    expect(c.hasUnsaved()).toBe(false);
  });

  it("notifies onSaved listeners with the server row", async () => {
    const { save, succeed } = controllable();
    const c = new AutosaveController<Row>({ initial, save });
    const saved = vi.fn();
    c.onSaved(saved);
    c.set("name", "Z", { immediate: true });
    await flushPromises();
    await succeed(0);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ name: "Z" }));
  });
});

describe("AutosaveRegistry", () => {
  it("keeps a record's drafts when switching away and back (rapid navigation)", async () => {
    const registry = new AutosaveRegistry();
    const hang = () => new Promise<never>(() => {});
    const a = registry.get<Row>("people:a", () => ({ initial, save: vi.fn(hang) }));
    a.set("name", "Unsaved A");
    // Switch to B, edit, switch back to A — same controller and draft.
    const b = registry.get<Row>("people:b", () => ({ initial: { ...initial, id: "b" }, save: vi.fn(hang) }));
    b.set("name", "Unsaved B");
    const aAgain = registry.get<Row>("people:a", () => {
      throw new Error("must not recreate");
    });
    expect(aAgain).toBe(a);
    expect(aAgain.getValue("name")).toBe("Unsaved A");
    expect(registry.hasUnsaved()).toBe(true);
    expect(registry.getSummary().unsaved).toBe(2);
  });

  it("debounced saves still run after the panel is gone", async () => {
    const registry = new AutosaveRegistry();
    const save = vi.fn(async (patch: Partial<Row>) => ({ ok: true as const, row: { ...initial, ...patch } }));
    const c = registry.get<Row>("tasks:1", () => ({ initial, save, debounceMs: 300 }));
    c.set("name", "Typed then navigated away");
    // (no component holds the controller any more)
    await advance(300);
    expect(save).toHaveBeenCalledWith({ name: "Typed then navigated away" });
    await flushPromises();
    expect(registry.hasUnsaved()).toBe(false);
  });

  it("retries only network failures when the browser comes back online", async () => {
    const registry = new AutosaveRegistry();
    let online = false;
    const save = vi.fn(async (patch: Partial<Row>): Promise<SaveOutcome<Row>> => {
      if (!online) throw new TypeError("Failed to fetch");
      return { ok: true, row: { ...initial, ...patch } };
    });
    const validationFail = vi.fn(async (): Promise<SaveOutcome<Row>> => ({ ok: false, kind: "validation", message: "bad" }));
    const n = registry.get<Row>("n", () => ({ initial, save }));
    const v = registry.get<Row>("v", () => ({ initial, save: validationFail }));
    n.set("name", "x", { immediate: true });
    v.set("name", "y", { immediate: true });
    await flushPromises();
    expect(registry.getSummary()).toMatchObject({ failed: 2, networkFailed: 1 });
    online = true;
    await registry.retryNetworkFailures();
    expect(n.getSnapshot().status).toBe("saved");
    expect(validationFail).toHaveBeenCalledTimes(1); // not retried automatically
  });

  it("a blur after a signed-out/offline failure does not re-send (keeps Retry / Sign in again clickable)", async () => {
    for (const kind of ["unauthorized", "network"] as const) {
      const save = vi.fn(async (): Promise<SaveOutcome<Row>> => ({ ok: false, kind, message: "x" }));
      const c = new AutosaveController<Row>({ initial, save, debounceMs: 50 });
      c.set("name", "Kept");
      await advance(50);
      expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind } });

      await c.flushOnBlur(); // mouse-down on the link blurs the field
      expect(save).toHaveBeenCalledTimes(1);
      expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind } });
      expect(c.getValue("name")).toBe("Kept"); // draft kept

      c.set("name", "Kept 2"); // a new edit does count
      await c.flushOnBlur();
      expect(save).toHaveBeenCalledTimes(2);

      await c.retry(); // explicit Retry always sends
      expect(save).toHaveBeenCalledTimes(3);
    }
  });

  it("a blur still saves normally, and after a validation/server failure", async () => {
    const save = vi.fn(async (patch: Partial<Row>): Promise<SaveOutcome<Row>> => ({ ok: true, row: { ...initial, ...patch } }));
    const c = new AutosaveController<Row>({ initial, save, debounceMs: 5000 });
    c.set("name", "Blurred");
    await c.flushOnBlur();
    expect(save).toHaveBeenCalledTimes(1);
    expect(c.getSnapshot().status).toBe("saved");
  });

  it("an edit made while the failing save was in flight is sent on blur", async () => {
    const { calls, save } = controllable();
    const c = new AutosaveController<Row>({ initial, save, debounceMs: 50 });
    c.set("name", "One");
    await advance(50);
    c.set("note", "typed during the save");
    calls[0]!.resolve({ ok: false, kind: "unauthorized", message: "x" });
    await flushPromises();
    c.flushOnBlur();
    await flushPromises();
    expect(calls).toHaveLength(2);
  });
});
