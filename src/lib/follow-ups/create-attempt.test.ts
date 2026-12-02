import { describe, expect, it } from "vitest";
import type { ActionResult } from "@/lib/actions/result";
import type { FollowUpRow } from "@/lib/db/database.types";
import {
  canCheck, canSaveAsNew, editValues, initialCreation, isLocked, mayHaveBeenSaved, prepareSubmission,
  receiveCheck, receiveResult, saveAsNew, startCheck, type CreationState,
} from "./create-attempt";

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const ENTITY = "00000000-0000-4000-8000-0000000000e1";
const link = { entity_id: ENTITY, entity_kind: "person" as const };
const T = "2026-12-02T10:00:00Z";

let ids: string[] = [];
const makeId = () => {
  const next = ids.shift();
  if (!next) throw new Error("unexpected id generation");
  return next;
};

const typed = (title = "Send portfolio link", extra: Partial<CreationState["values"]> = {}) =>
  editValues(initialCreation(), { title, description: "", due_date: "", ...extra });

const rowFor = (s: CreationState, p: Partial<FollowUpRow> = {}): FollowUpRow => ({
  ...s.sent!, description: s.sent!.description, owner_id: "u", is_completed: false, completed_at: null,
  meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});
const fail = (kind: Extract<ActionResult<unknown>, { ok: false }>["kind"], fieldErrors?: Record<string, string>) =>
  ({ ok: false, kind, message: `${kind} message`, fieldErrors }) as const;

/** Submits and returns the pending state (asserting something is sent). */
function send(s: CreationState) {
  const p = prepareSubmission(s, link, makeId);
  if (!p.ok) throw new Error("nothing sent");
  return p;
}

describe("first submission", () => {
  it("generates the id once, normalizes and freezes the payload", () => {
    ids = [ID_A];
    const p = send(typed("  Send portfolio link  ", { description: "  ", due_date: "2026-12-09" }));
    expect(p.state).toMatchObject({ status: "pending", id: ID_A });
    expect(p.payload).toEqual({
      id: ID_A, ...link, title: "Send portfolio link", description: null, due_date: "2026-12-09",
      meeting_note_id: null, meeting_person_id: null,
    });
    expect(isLocked(p.state)).toBe(true);
  });

  it("invalid input sends nothing and does not consume an id", () => {
    ids = [];
    const p = prepareSubmission(typed("   "), link, makeId);
    expect(p.ok).toBe(false);
    expect(p.state.id).toBeNull();
    expect(p.state.failure?.fieldErrors.title).toBe("Required");
  });

  it("a second submission while pending sends nothing (double click)", () => {
    ids = [ID_A];
    const p = send(typed());
    expect(prepareSubmission(p.state, link, makeId).ok).toBe(false);
  });

  it("success: created with the server's row", () => {
    ids = [ID_A];
    const p = send(typed());
    const done = receiveResult(p.state, { ok: true, data: rowFor(p.state) });
    expect(done).toMatchObject({ status: "created", uncertain: false });
    expect(prepareSubmission(done, link, makeId).ok).toBe(false);
  });
});

describe("definitive rejections keep the id", () => {
  it.each(["validation", "invalid", "retryable", "unauthorized"] as const)("%s: editable, same id on the next submission", (kind) => {
    ids = [ID_A];
    const p = send(typed());
    const rejected = receiveResult(p.state, fail(kind));
    expect(rejected.status).toBe("rejected");
    expect(isLocked(rejected)).toBe(false);
    expect(mayHaveBeenSaved(rejected)).toBe(false);
    const edited = editValues(rejected, { ...rejected.values, title: "Send portfolio link today" });
    expect(edited.status).toBe("draft");
    const again = send(edited);
    expect(again.payload.id).toBe(ID_A); // no new id
    expect(again.payload.title).toBe("Send portfolio link today");
  });

  it("unauthorized offers sign-in and a retry of the same request", () => {
    ids = [ID_A];
    const rejected = receiveResult(send(typed()).state, fail("unauthorized"));
    expect(rejected.failure).toMatchObject({ signIn: true, retrySame: true });
  });
});

describe("uncertain outcomes", () => {
  it.each([["network"], ["unavailable"], ["unknown"]] as const)("%s: locked, Retry re-sends the identical payload", (kind) => {
    ids = [ID_A];
    const p = send(typed());
    const uncertain = receiveResult(p.state, kind === "network" ? "network" : fail(kind));
    expect(uncertain).toMatchObject({ status: "uncertain", uncertain: true });
    expect(isLocked(uncertain)).toBe(true);
    expect(mayHaveBeenSaved(uncertain)).toBe(true);
    // Typing changes nothing while locked.
    expect(editValues(uncertain, { title: "Changed", description: "", due_date: "" })).toBe(uncertain);
    const retry = send(uncertain);
    expect(retry.payload).toBe(p.payload);
  });

  it("a definitive rejection of a later retry keeps the attempt uncertain and locked", () => {
    ids = [ID_A];
    const uncertain = receiveResult(send(typed()).state, "network");
    for (const kind of ["retryable", "unauthorized", "invalid", "validation"] as const) {
      const after = receiveResult(send(uncertain).state, fail(kind));
      expect(after).toMatchObject({ status: "uncertain", uncertain: true });
      expect(isLocked(after)).toBe(true);
      expect(send(after).payload.id).toBe(ID_A);
    }
  });

  it("a successful retry resolves it with the server's row", () => {
    ids = [ID_A];
    const uncertain = receiveResult(send(typed()).state, "network");
    const done = receiveResult(send(uncertain).state, { ok: true, data: rowFor(uncertain) });
    expect(done).toMatchObject({ status: "created", uncertain: false });
  });
});

describe("checking whether it was saved", () => {
  const uncertainState = () => {
    ids = [ID_A];
    return receiveResult(send(typed()).state, "network");
  };

  it("a matching record resolves the attempt as created", () => {
    const s = startCheck(uncertainState());
    const done = receiveCheck(s, { ok: true, data: rowFor(s, { is_completed: true, completed_at: T }) });
    expect(done).toMatchObject({ status: "created", uncertain: false });
    expect(done.created?.id).toBe(ID_A);
  });

  it("a failed check (error or no answer) resolves nothing and cannot enable a new id", () => {
    for (const result of ["network", fail("unavailable"), fail("unauthorized")] as const) {
      const s = receiveCheck(startCheck(uncertainState()), result);
      expect(s).toMatchObject({ status: "uncertain", uncertain: true, check: "failed" });
      expect(canSaveAsNew(s)).toBe(false);
      expect(saveAsNew(s)).toBe(s);
    }
  });

  it("no accessible record does not prove failure: still uncertain, Retry with the same id and payload", () => {
    const before = uncertainState();
    const s = receiveCheck(startCheck(before), { ok: true, data: null });
    expect(s).toMatchObject({ status: "uncertain", uncertain: true, check: "not_found" });
    expect(canSaveAsNew(s)).toBe(false);
    expect(send(s).payload).toBe(before.sent);
  });

  it("a different record with the id becomes a conflict; it is shown, never overwritten", () => {
    const s = startCheck(uncertainState());
    const other = rowFor(s, { title: "Send portfolio link (edited)" });
    const conflict = receiveCheck(s, { ok: true, data: other });
    expect(conflict).toMatchObject({ status: "conflict", check: "different", found: other });
    expect(isLocked(conflict)).toBe(true);
    expect(canCheck(conflict)).toBe(false);
    expect(canSaveAsNew(conflict)).toBe(true);
  });

  it("only an authoritative read applies: an answer arriving when no check runs is ignored", () => {
    const s = uncertainState();
    expect(receiveCheck(s, { ok: true, data: rowFor(s) })).toBe(s);
  });
});

describe("id conflicts", () => {
  const conflictState = () => {
    ids = [ID_A];
    return receiveResult(send(typed()).state, fail("id_conflict"));
  };

  it("is locked and needs a check before anything else", () => {
    const s = conflictState();
    expect(s).toMatchObject({ status: "conflict", check: "idle" });
    expect(isLocked(s)).toBe(true);
    expect(mayHaveBeenSaved(s)).toBe(true);
    expect(canSaveAsNew(s)).toBe(false);
    expect(canCheck(s)).toBe(true);
  });

  it("after a completed check, a new id is generated only through the explicit Save as new", () => {
    const checked = receiveCheck(startCheck(conflictState()), { ok: true, data: null });
    expect(checked).toMatchObject({ status: "conflict", check: "not_found" });
    expect(send(checked).payload.id).toBe(ID_A); // Retry keeps the original id
    const fresh = saveAsNew(checked);
    expect(fresh).toMatchObject({ status: "draft", id: null, sent: null, uncertain: false });
    expect(fresh.values).toEqual({ title: "Send portfolio link", description: "", due_date: "" });
    ids = [ID_B];
    expect(send(fresh).payload.id).toBe(ID_B);
  });
});

describe("duplicate acknowledgement", () => {
  it("is stored with the submission that acknowledged it", () => {
    ids = [ID_A];
    const p = prepareSubmission(typed(), link, makeId, "ack-key");
    expect(p.ok && p.state.ackKey).toBe("ack-key");
  });
});
