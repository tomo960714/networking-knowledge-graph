/**
 * Saving node positions: batching after drags, stale responses, failures,
 * deleted entries, chunking and validation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/actions/result";
import { AutosaveController } from "@/lib/autosave/controller";
import {
  MAX_POSITIONS_PER_SAVE, POSITION_SAVE_DELAY_MS, positionAutosaveOptions, toPositionRecord,
  type PositionRecord, type SendPositions,
} from "@/lib/graph/positions";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

type Call = { items: Parameters<SendPositions>[0]; resolve: (r: ActionResult<null>) => void; reject: (e: unknown) => void };

function controllable() {
  const calls: Call[] = [];
  const send = vi.fn<SendPositions>(
    (items) => new Promise((resolve, reject) => { calls.push({ items, resolve, reject }); }),
  );
  return { calls, send };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

const make = (initial: PositionRecord, send: SendPositions) =>
  new AutosaveController<PositionRecord>(positionAutosaveOptions(initial, send));
const at = (x: number, y: number, kind: "task" | "company" | "person" = "person") => ({ kind, x, y });
const valueOf = (c: AutosaveController<PositionRecord>, id: string) => c.getSnapshot().values[id];

describe("position saving", () => {
  it("converts loaded rows", () => {
    expect(toPositionRecord([{ entity_id: A, entity_kind: "company", owner_id: "u", x: 1, y: 2, updated_at: "t" }])).toEqual({
      [A]: { kind: "company", x: 1, y: 2 },
    });
  });

  it("batches drags within the delay into one request with only moved entries", async () => {
    const { calls, send } = controllable();
    const c = make({ [A]: at(0, 0), [B]: at(10, 10), [C]: at(20, 20) }, send);
    c.set(A, at(100, 100));
    await vi.advanceTimersByTimeAsync(POSITION_SAVE_DELAY_MS / 2);
    c.set(B, at(200, 200));
    await vi.advanceTimersByTimeAsync(POSITION_SAVE_DELAY_MS - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(calls[0].items).toEqual([
      { entity_id: A, entity_kind: "person", x: 100, y: 100 },
      { entity_id: B, entity_kind: "person", x: 200, y: 200 },
    ]);
    calls[0].resolve({ ok: true, data: null });
    await flush();
    expect(c.getSnapshot()).toMatchObject({ status: "saved", hasUnsaved: false });
  });

  it("a stale response never moves a node back; the newer position is sent next", async () => {
    const { calls, send } = controllable();
    const c = make({ [A]: at(0, 0) }, send);
    c.set(A, at(100, 100), { immediate: true });
    await flush();
    c.set(A, at(300, 300)); // dragged again while the first save is in flight
    calls[0].resolve({ ok: true, data: null });
    await flush();
    expect(valueOf(c, A)).toEqual(at(300, 300));
    await vi.advanceTimersByTimeAsync(POSITION_SAVE_DELAY_MS);
    expect(calls).toHaveLength(2);
    expect(calls[1].items).toEqual([{ entity_id: A, entity_kind: "person", x: 300, y: 300 }]);
    calls[1].resolve({ ok: true, data: null });
    await flush();
    expect(valueOf(c, A)).toEqual(at(300, 300));
    expect(c.hasUnsaved()).toBe(false);
  });

  it("keeps the current layout when a save fails, and retries", async () => {
    const { calls, send } = controllable();
    const c = make({ [A]: at(0, 0) }, send);
    c.set(A, at(50, 60), { immediate: true });
    await flush();
    calls[0].reject(new TypeError("Failed to fetch"));
    await flush();
    expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind: "network" }, hasUnsaved: true });
    expect(valueOf(c, A)).toEqual(at(50, 60));
    expect(c.isNetworkFailure()).toBe(true);

    void c.retry();
    await flush();
    expect(calls[1].items).toEqual([{ entity_id: A, entity_kind: "person", x: 50, y: 60 }]);
    calls[1].resolve({ ok: true, data: null });
    await flush();
    expect(c.getSnapshot()).toMatchObject({ status: "saved", hasUnsaved: false });
  });

  it("reports server and session failures without losing positions", async () => {
    const { calls, send } = controllable();
    const c = make({}, send);
    c.set(A, at(1, 2), { immediate: true });
    await flush();
    calls[0].resolve({ ok: false, kind: "unauthorized", message: "Signed out" });
    await flush();
    expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind: "unauthorized" } });
    expect(valueOf(c, A)).toEqual(at(1, 2));
    void c.retry();
    await flush();
    calls[1].resolve({ ok: false, kind: "unknown", message: "Boom" });
    await flush();
    expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind: "server" } });
  });

  it("drops unsaved positions of deleted entries", async () => {
    const { calls, send } = controllable();
    const c = make({}, send);
    c.set(A, at(1, 1));
    c.set(B, at(2, 2));
    c.discard([A]);
    await vi.advanceTimersByTimeAsync(POSITION_SAVE_DELAY_MS);
    expect(calls[0].items.map((i) => i.entity_id)).toEqual([B]);
    calls[0].resolve({ ok: true, data: null });
    await flush();

    // Discarding the only draft after a failure clears the failure.
    c.set(C, at(3, 3), { immediate: true });
    await flush();
    calls[1].reject(new Error("offline"));
    await flush();
    expect(c.getSnapshot().status).toBe("failed");
    c.discard([C]);
    expect(c.getSnapshot()).toMatchObject({ status: "saved", failure: null, hasUnsaved: false });
    c.discard(["unknown-id"]); // no-op
  });

  it("splits very large saves into chunks", async () => {
    const { calls, send } = controllable();
    const c = make({}, send);
    const count = MAX_POSITIONS_PER_SAVE + 20;
    for (let i = 0; i < count; i++) c.set(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, at(i, i));
    void c.flush();
    await flush();
    expect(calls[0].items).toHaveLength(MAX_POSITIONS_PER_SAVE);
    calls[0].resolve({ ok: true, data: null });
    await flush();
    expect(calls[1].items).toHaveLength(20);
    calls[1].resolve({ ok: true, data: null });
    await flush();
    expect(c.hasUnsaved()).toBe(false);
  });

  it("holds back invalid positions locally", async () => {
    const { calls, send } = controllable();
    const c = make({}, send);
    c.set(A, at(Number.NaN, 0));
    c.set(B, at(2e9, 0));
    c.set(C, at(5, 5));
    await vi.advanceTimersByTimeAsync(POSITION_SAVE_DELAY_MS);
    expect(calls[0].items.map((i) => i.entity_id)).toEqual([C]);
    calls[0].resolve({ ok: true, data: null });
    await flush();
    expect(Object.keys(c.getSnapshot().fieldErrors).sort()).toEqual([A, B].sort());
  });
});
