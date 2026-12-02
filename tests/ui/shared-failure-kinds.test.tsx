// @vitest-environment jsdom
/**
 * Regression tests: the shared failure kinds added with follow-ups
 * (id_conflict, retryable, unavailable) and the token-rejection message,
 * as seen by EXISTING features — autosave of entries, notes, relationships
 * and graph positions, and the save-status indicator. They must keep the
 * manual Retry behaviour (no automatic retries), keep drafts, and never
 * show a session-expired or field error for an unrelated failure.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toSaveOutcome } from "@/components/autosave/autosave-provider";
import { SaveStatus } from "@/components/autosave/save-status";
import type { ActionErrorKind, ActionResult } from "@/lib/actions/result";
import { SAVE_UNAVAILABLE_MESSAGE, type SaveOutcome } from "@/lib/autosave/controller";
import { AutosaveRegistry } from "@/lib/autosave/registry";
import { TOKEN_REJECTED_MESSAGE } from "@/lib/db/errors";
import { positionAutosaveOptions } from "@/lib/graph/positions";

type Row = { id: string; name: string; updated_at: string };
const initial: Row = { id: "e1", name: "Copperleaf Studio", updated_at: "2026-01-01T00:00:00Z" };
const failure = (kind: ActionErrorKind, message = `${kind} message`): ActionResult<Row> => ({ ok: false, kind, message });

describe("toSaveOutcome with the new kinds", () => {
  it.each(["retryable", "unavailable", "id_conflict", "unknown"] as const)("%s is a server failure (manual Retry)", (kind) => {
    expect(toSaveOutcome(failure(kind))).toMatchObject({ ok: false, kind: "server" });
  });

  it("an unknown outcome gets a message that keeps the edits and does not claim nothing was saved", () => {
    expect(toSaveOutcome(failure("unavailable"))).toMatchObject({ message: SAVE_UNAVAILABLE_MESSAGE });
    expect(SAVE_UNAVAILABLE_MESSAGE).toMatch(/not certain/);
    expect(SAVE_UNAVAILABLE_MESSAGE).toMatch(/edits are kept/);
  });

  it("existing mappings are unchanged", () => {
    expect(toSaveOutcome(failure("validation"))).toMatchObject({ kind: "validation" });
    expect(toSaveOutcome(failure("invalid"))).toMatchObject({ kind: "validation" });
    expect(toSaveOutcome(failure("conflict"))).toMatchObject({ kind: "validation" });
    expect(toSaveOutcome(failure("unauthorized", TOKEN_REJECTED_MESSAGE))).toEqual({
      ok: false, kind: "unauthorized", message: TOKEN_REJECTED_MESSAGE, fieldErrors: undefined,
    });
    expect(toSaveOutcome(failure("retryable", "busy"))).toMatchObject({ message: "busy" });
  });
});

describe("autosave keeps drafts and never retries the new kinds automatically", () => {
  it.each(["retryable", "unavailable", "id_conflict"] as const)("%s: failed, draft kept, only a manual Retry re-sends", async (kind) => {
    const registry = new AutosaveRegistry();
    let attempt = 0;
    const save = vi.fn(async (patch: Partial<Row>): Promise<SaveOutcome<Row>> =>
      ++attempt === 1 ? toSaveOutcome(failure(kind)) : { ok: true, row: { ...initial, ...patch, updated_at: "2026-01-02T00:00:00Z" } },
    );
    const c = registry.get<Row>("entry:e1", () => ({ initial, save }));
    c.set("name", "Copperleaf Studios", { immediate: true }); // sends once
    await vi.waitFor(() => expect(c.getSnapshot().status).toBe("failed"));
    expect(c.getSnapshot()).toMatchObject({ status: "failed", failure: { kind: "server" }, hasUnsaved: true });
    expect(c.getValue("name")).toBe("Copperleaf Studios");

    // Coming back online, or returning to the tab, does not re-send.
    await registry.retryNetworkFailures();
    await registry.retryRecoverable();
    expect(save).toHaveBeenCalledTimes(1);
    // (Leaving a field after a server failure re-sends the same values — the
    // controller's existing behaviour for every "server" failure; autosave
    // patches are idempotent.)

    await c.retry(); // the user's Retry
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toEqual({ name: "Copperleaf Studios" }); // the same edit, nothing else
    expect(c.getSnapshot()).toMatchObject({ status: "saved", hasUnsaved: false });
  });

  it("a rejected token is offered sign-in again (and retried on return) like an expired session", async () => {
    const registry = new AutosaveRegistry();
    const save = vi.fn(async (): Promise<SaveOutcome<Row>> => toSaveOutcome(failure("unauthorized", TOKEN_REJECTED_MESSAGE)));
    const c = registry.get<Row>("entry:e1", () => ({ initial, save }));
    c.set("name", "x", { immediate: true });
    await vi.waitFor(() => expect(c.getSnapshot().status).toBe("failed"));
    expect(save).toHaveBeenCalledTimes(1);
    expect(registry.getSummary()).toMatchObject({ signedOut: 1 });
    // One retry per return to the tab — never a loop on its own.
    await registry.retryRecoverable();
    expect(save).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(2);
    expect(c.getValue("name")).toBe("x");
  });

  it("graph positions map the new kinds to a server failure with manual Retry", async () => {
    for (const kind of ["retryable", "unavailable", "id_conflict"] as const) {
      const send = vi.fn(async (): Promise<ActionResult<null>> => ({ ok: false, kind, message: "m" }));
      const options = positionAutosaveOptions({}, send);
      const outcome = await options.save({ "00000000-0000-4000-8000-000000000001": { kind: "person", x: 1, y: 2 } });
      expect(outcome).toMatchObject({ ok: false, kind: "server" });
      if (kind === "unavailable") expect(outcome).toMatchObject({ message: SAVE_UNAVAILABLE_MESSAGE });
    }
  });
});

describe("save status indicator", () => {
  const snapshot = (kind: "server" | "unauthorized", message: string) => ({
    status: "failed" as const, failure: { kind, message }, fieldErrors: {}, values: {}, hasUnsaved: true,
  });

  it("an unknown outcome shows Save failed with Retry and no sign-in link", () => {
    render(<SaveStatus snapshot={snapshot("server", SAVE_UNAVAILABLE_MESSAGE)} onRetry={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("Save failed");
    expect(screen.getByRole("alert").getAttribute("title")).toBe(SAVE_UNAVAILABLE_MESSAGE);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("a rejected token shows Retry and Sign in again, with a message that does not claim expiry", () => {
    render(<SaveStatus snapshot={snapshot("unauthorized", TOKEN_REJECTED_MESSAGE)} onRetry={() => {}} />);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /sign in again/i })).toBeTruthy();
    expect(TOKEN_REJECTED_MESSAGE).not.toMatch(/expired/i);
  });
});
