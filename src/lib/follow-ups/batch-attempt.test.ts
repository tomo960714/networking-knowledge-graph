/**
 * The batch creation state machine: frozen payloads, sticky uncertainty,
 * authoritative reconciliation (all / none / some found, differing records,
 * cleared meeting links), missing-item subsets with the original ids, and
 * replacement drafts only after a conflict AND a completed read.
 */
import { describe, expect, it } from "vitest";
import type { FollowUpRow } from "@/lib/db/database.types";
import type { FollowUpCreateInput } from "@/lib/validation/follow-ups";
import {
  blocksNewBatch, canCheckAttempt, canRetryAttempt, confirmedRows, frozenIds, mayHaveCreated, missingItems,
  receiveAttemptCheck, receiveAttemptResult, reconcileItems, replaceableItems, retryAttempt, startAttempt,
  startAttemptCheck, supersede, type BatchAttempt,
} from "./batch-attempt";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PERSON = id(900);
const MEETING = id(901);
const item = (n: number, p: Partial<FollowUpCreateInput> = {}): FollowUpCreateInput => ({
  id: id(n), entity_id: PERSON, entity_kind: "person", title: `Step ${n}`, description: null, due_date: null,
  meeting_note_id: MEETING, meeting_person_id: PERSON, ...p,
});
const stored = (i: FollowUpCreateInput, p: Partial<FollowUpRow> = {}): FollowUpRow => ({
  ...i, owner_id: "u", is_completed: false, completed_at: null, meeting_note_kind: "meeting",
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", ...p,
});
const fail = (kind: string, message = kind) => ({ ok: false as const, kind: kind as never, message });
const ok = (rows: FollowUpRow[]) => ({ ok: true as const, data: rows });
const items = [item(1), item(2), item(3)];

const uncertain = (): BatchAttempt => receiveAttemptResult(startAttempt(1, items), fail("unavailable"));
const checked = (a: BatchAttempt, rows: FollowUpRow[]) => receiveAttemptCheck(startAttemptCheck(a), ok(rows));

describe("sending and answers", () => {
  it("success confirms every item with the database rows", () => {
    const a = receiveAttemptResult(startAttempt(1, items), ok(items.map((i) => stored(i))));
    expect(a.status).toBe("created");
    expect(confirmedRows(a).map((r) => r.id)).toEqual(items.map((i) => i.id));
    expect(frozenIds(a)).toEqual([]);
    expect(blocksNewBatch([a])).toBe(false);
  });

  it("a lost answer or a call that never returned makes the outcome uncertain and freezes the items", () => {
    for (const result of ["network" as const, fail("unavailable"), fail("unknown"), fail("not_found")]) {
      const a = receiveAttemptResult(startAttempt(1, items), result);
      expect(a.status).toBe("uncertain");
      expect(a.uncertain).toBe(true);
      expect(frozenIds(a)).toEqual(items.map((i) => i.id));
      expect(blocksNewBatch([a])).toBe(true);
      expect(mayHaveCreated([a])).toBe(true);
    }
  });

  it("a definitive rejection of a first request is editable again (ids are the caller's)", () => {
    for (const kind of ["validation", "invalid", "retryable", "unauthorized"]) {
      const a = receiveAttemptResult(startAttempt(1, items), fail(kind));
      expect(a.status).toBe("rejected");
      expect(frozenIds(a)).toEqual([]);
      expect(blocksNewBatch([a])).toBe(false);
    }
    expect(receiveAttemptResult(startAttempt(1, items), fail("unauthorized")).failure).toMatchObject({ signIn: true, retrySame: true });
  });

  it("Retry re-sends exactly the same frozen payload", () => {
    const a = uncertain();
    expect(canRetryAttempt(a)).toBe(true);
    const again = retryAttempt(a);
    expect(again.status).toBe("pending");
    expect(again.items).toBe(a.items);
    expect(again.sends).toBe(2);
  });

  it("uncertainty is sticky: a later definitive rejection does not resolve it", () => {
    let a = uncertain();
    for (const kind of ["validation", "invalid", "retryable", "unauthorized"]) {
      a = receiveAttemptResult(retryAttempt(a), fail(kind));
      expect(a.status).toBe("uncertain");
      expect(a.uncertain).toBe(true);
    }
  });

  it("an id conflict locks the attempt; retry is offered only after a read found nothing", () => {
    const a = receiveAttemptResult(startAttempt(1, items), fail("id_conflict"));
    expect(a).toMatchObject({ status: "conflict", conflicted: true });
    expect(canRetryAttempt(a)).toBe(false);
    expect(replaceableItems(a)).toEqual([]); // never before a completed read
    const none = checked(a, []);
    expect(none.check).toBe("none_found");
    expect(canRetryAttempt(none)).toBe(true);
    // After that retry fails definitively, the conflict stays.
    expect(receiveAttemptResult(retryAttempt(none), fail("retryable")).status).toBe("conflict");
  });

  it("ignores answers when nothing is pending", () => {
    const a = uncertain();
    expect(receiveAttemptResult(a, ok([]))).toBe(a);
  });
});

describe("authoritative check", () => {
  it("is offered for uncertain and conflict attempts only, once at a time", () => {
    expect(canCheckAttempt(startAttempt(1, items))).toBe(false);
    expect(canCheckAttempt(uncertain())).toBe(true);
    expect(canCheckAttempt(startAttemptCheck(uncertain()))).toBe(false);
  });

  it("all found with the submitted content → created", () => {
    const a = checked(uncertain(), items.map((i) => stored(i)));
    expect(a).toMatchObject({ status: "created", uncertain: false, check: "done" });
    expect(confirmedRows(a)).toHaveLength(3);
  });

  it("completed since does not count as different (completion is not submitted content)", () => {
    const a = checked(uncertain(), items.map((i) => stored(i, { is_completed: true, completed_at: "2026-12-02T00:00:00Z" })));
    expect(a.status).toBe("created");
  });

  it("none found → still uncertain; an unchanged retry stays possible", () => {
    const a = checked(uncertain(), []);
    expect(a).toMatchObject({ status: "uncertain", uncertain: true, check: "none_found" });
    expect(canRetryAttempt(a)).toBe(true);
    expect(missingItems(a)).toEqual([]); // nothing to offer as "missing" without a partial result
  });

  it("a failed check changes nothing and authorizes neither missing items nor replacement ids", () => {
    for (const result of ["network" as const, fail("unavailable"), fail("unauthorized")]) {
      const conflict = receiveAttemptResult(startAttempt(1, items), fail("id_conflict"));
      const a = receiveAttemptCheck(startAttemptCheck(conflict), result);
      expect(a).toMatchObject({ status: "conflict", check: "failed" });
      expect(missingItems(a)).toEqual([]);
      expect(replaceableItems(a)).toEqual([]);
      const u = receiveAttemptCheck(startAttemptCheck(uncertain()), result);
      expect(u).toMatchObject({ status: "uncertain", uncertain: true, check: "failed" });
    }
  });

  it("an answer with a record that was not requested is unusable", () => {
    const a = checked(uncertain(), [stored(item(77))]);
    expect(a.check).toBe("failed");
    expect(a.status).toBe("uncertain");
  });

  it("some found: matching, differing and missing are reported separately — not as a partial commit", () => {
    const edited = stored(items[1], { title: "Step 2 (edited elsewhere)" });
    const a = checked(uncertain(), [stored(items[0]), edited]);
    expect(a.status).toBe("reconciled");
    expect(a.reconciliation!.matching.map((r) => r.id)).toEqual([items[0].id]);
    expect(a.reconciliation!.differing).toEqual([{ sent: items[1], row: edited }]);
    expect(a.reconciliation!.missing).toEqual([items[2]]);
    // The missing one is still unresolved (never created, or created and deleted since).
    expect(a.uncertain).toBe(true);
    expect(frozenIds(a)).toEqual([items[2].id]);
    expect(confirmedRows(a).map((r) => r.id)).toEqual([items[0].id]);
    // A differing record is never offered for overwriting or recreation without a conflict.
    expect(replaceableItems(a)).toEqual([]);
    expect(blocksNewBatch([a])).toBe(false);
    expect(mayHaveCreated([a])).toBe(true);
  });

  it("a cleared meeting link (meeting deleted) still counts as created, not as failure", () => {
    const cleared = items.map((i) => stored(i, { meeting_note_id: null, meeting_person_id: null }));
    const a = checked(uncertain(), cleared);
    expect(a.status).toBe("created");
    expect(a.reconciliation!.clearedMeeting).toEqual(items.map((i) => i.id));
  });

  it("all ids found but one differs → reconciled, never created; the differing record is not counted as confirmed", () => {
    const edited = stored(items[2], { due_date: "2027-02-01" });
    const a = checked(uncertain(), [stored(items[0]), stored(items[1]), edited]);
    expect(a.status).toBe("reconciled");
    expect(a.uncertain).toBe(false); // every id exists: nothing is left to resend
    expect(a.reconciliation!.differing).toEqual([{ sent: items[2], row: edited }]);
    expect(a.reconciliation!.missing).toEqual([]);
    expect(confirmedRows(a).map((r) => r.id)).toEqual([items[0].id, items[1].id]);
    expect(missingItems(a)).toEqual([]);
    expect(replaceableItems(a)).toEqual([]); // no conflict: no fresh ids
    expect(mayHaveCreated([a])).toBe(false);
  });

  it("a cleared meeting link does not hide a difference in another field", () => {
    const r = reconcileItems(items, [
      stored(items[0], { meeting_note_id: null, meeting_person_id: null }),
      stored(items[1], { meeting_note_id: null, meeting_person_id: null, title: "Changed" }),
    ]);
    expect(r!.matching.map((m) => m.id)).toEqual([items[0].id]);
    expect(r!.clearedMeeting).toEqual([items[0].id]);
    expect(r!.differing.map((d) => d.sent.id)).toEqual([items[1].id]);
    expect(r!.missing).toEqual([items[2]]);
  });

  it("a different meeting (not cleared) is a difference", () => {
    const r = reconcileItems([item(1)], [stored(item(1), { meeting_note_id: id(555) })]);
    expect(r!.differing).toHaveLength(1);
  });
});

describe("missing items and replacement drafts", () => {
  const partial = () => checked(uncertain(), [stored(items[0])]);

  it("missing items keep their original ids and content in a new attempt; the original stays in history", () => {
    const parent = partial();
    const missing = missingItems(parent);
    expect(missing).toEqual([items[1], items[2]]);
    const child = startAttempt(2, missing, "missing", parent.seq);
    const history = supersede(parent, missing.map((i) => i.id));
    expect(child.items.map((i) => i.id)).toEqual([items[1].id, items[2].id]);
    expect(child.items).toEqual([items[1], items[2]]);
    expect(missingItems(history)).toEqual([]);
    expect(history.reconciliation!.missing).toHaveLength(2); // the record of what was found stays
    expect(frozenIds(history)).toEqual([]);
    expect(frozenIds(child)).toEqual([items[1].id, items[2].id]);
  });

  it("the subset attempt is retry-safe like any other", () => {
    const child = receiveAttemptResult(startAttempt(2, missingItems(partial()), "missing", 1), "network");
    expect(child.status).toBe("uncertain");
    const again = retryAttempt(child);
    expect(again.items).toEqual(child.items);
    expect(receiveAttemptResult(again, fail("retryable")).status).toBe("uncertain");
  });

  it("after an id conflict and a completed read: missing and differing items may become new drafts", () => {
    const conflict = receiveAttemptResult(startAttempt(1, items), fail("id_conflict"));
    const edited = stored(items[1], { title: "Changed" });
    const a = checked(conflict, [stored(items[0]), edited]);
    expect(a.status).toBe("reconciled");
    expect(replaceableItems(a).map((i) => i.id)).toEqual([items[2].id, items[1].id]);
    expect(replaceableItems(supersede(a, [items[2].id, items[1].id]))).toEqual([]);
  });

  it("after a conflict whose read found nothing: every item may become a new draft", () => {
    const a = checked(receiveAttemptResult(startAttempt(1, items), fail("id_conflict")), []);
    expect(replaceableItems(a)).toEqual(items);
  });

  it("without a conflict, replacement is never offered", () => {
    expect(replaceableItems(checked(uncertain(), []))).toEqual([]);
    expect(replaceableItems(partial())).toEqual([]);
  });
});
