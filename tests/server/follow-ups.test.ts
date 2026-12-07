/**
 * Follow-up Server Actions and data access with a mocked Supabase client:
 * authentication first, validation before any query, the exact RPC and
 * update/delete calls, retry-safe creation, and error mapping.
 *
 * These tests prove the application's side of the contract only. The
 * database rules (create_follow_ups(), completion trigger, keys, RLS) are
 * tested against Postgres in tests/db/follow-ups.test.ts; the hosted API
 * path (PostgREST RPC with real sessions) is NOT verified by these mocks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/actions/result";
import type { FollowUpRow } from "@/lib/db/database.types";
import { TOKEN_REJECTED_MESSAGE } from "@/lib/db/errors";
import { followUpCreateFailure } from "@/lib/follow-ups/create-outcome";

vi.mock("server-only", () => ({}));
const auth = { getClaims: vi.fn() };
const from = vi.fn();
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth, from, rpc }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";

const signedIn = () => auth.getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } }, error: null });
const signedOut = () => auth.getClaims.mockResolvedValue({ data: null, error: new Error("no session") });

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FU1 = uuid(1);
const FU2 = uuid(2);
const BRIGHTWAVE = uuid(101); // fictional company
const NIKO = uuid(102); // fictional person
const MEETING = uuid(103); // a meeting with Niko

const item = { id: FU1, entity_id: BRIGHTWAVE, entity_kind: "company", title: "Send Brightwave the pilot summary" };
const payload = { ...item, description: null, due_date: null, meeting_note_id: null, meeting_person_id: null };
const row = (p: Partial<FollowUpRow> = {}): FollowUpRow => ({
  ...payload, entity_kind: "company", owner_id: "user-1", is_completed: false, completed_at: null,
  meeting_note_kind: "meeting", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", ...p,
});

const pgError = (code: string, message: string) => ({ code, message, details: "", hint: "" });
const NETWORK = pgError("", "TypeError: fetch failed");
/** What supabase-js returns when the request failed before any response. */
const LOST = { data: null, error: NETWORK, status: 0 };

/** An update/delete query chain; records every call and resolves to `result`. */
function chain(result: { data: unknown; error: unknown; status?: number }) {
  const calls: Record<string, unknown[]> = {};
  const q: Record<string, unknown> = {};
  for (const m of ["update", "delete", "eq", "in", "select"]) {
    q[m] = (...args: unknown[]) => { calls[m] = args; return q; };
  }
  q.single = async () => { calls.single = []; return result; };
  q.maybeSingle = async () => { calls.maybeSingle = []; return result; };
  q.then = (resolve: (v: unknown) => void) => resolve(result); // delete(...).select("id") is awaited directly
  return { q, calls };
}

const actions = () => import("@/app/actions/follow-ups");

beforeEach(() => {
  vi.clearAllMocks();
  const untouched = () => { throw new Error("database must not be touched"); };
  from.mockImplementation(untouched);
  rpc.mockImplementation(untouched);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("authentication", () => {
  it("every follow-up action refuses signed-out calls without touching the database", async () => {
    signedOut();
    const a = await actions();
    const results = await Promise.all([
      a.createFollowUp(item),
      a.createFollowUps([item]),
      a.updateFollowUp(FU1, { title: "x" }),
      a.relinkFollowUp(FU1, { entity_id: NIKO, entity_kind: "person" }),
      a.completeFollowUp(FU1),
      a.reopenFollowUp(FU1),
      a.deleteFollowUp(FU1),
      a.findFollowUp(FU1),
      a.findFollowUps([FU1, FU2]),
    ]);
    for (const result of results) {
      expect(result).toEqual({ ok: false, kind: "unauthorized", message: SESSION_EXPIRED_MESSAGE });
    }
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", "Not signed in", SESSION_EXPIRED_MESSAGE],
    // A rejected token is not proof of an expired session (clock, configuration):
    // same recovery (sign in again), but the message does not claim expiry.
    ["PGRST303", "JWT expired", TOKEN_REJECTED_MESSAGE],
    ["PGRST302", "Anonymous access is disabled", TOKEN_REJECTED_MESSAGE],
    ["PGRST301", "JWT could not be decoded", TOKEN_REJECTED_MESSAGE],
  ])("an authentication failure during the request (%s) offers sign-in again", async (code, message, expected) => {
    signedIn();
    rpc.mockResolvedValue({ data: null, error: pgError(code, message), status: 401 });
    const a = await actions();
    const result = await a.createFollowUp(item);
    expect(result).toEqual({ ok: false, kind: "unauthorized", message: expected });
    expect(followUpCreateFailure(result as Extract<typeof result, { ok: false }>)).toMatchObject({
      created: "no", signIn: true, retrySame: true,
    });

    const { q } = chain({ data: null, error: pgError(code, message) });
    from.mockReturnValue(q);
    expect(await a.completeFollowUp(FU1)).toMatchObject({ ok: false, kind: "unauthorized", message: expected });
  });

  it("a gateway rejection without a database code (e.g. an invalid API key) is not a lost response", async () => {
    signedIn();
    rpc.mockResolvedValue({ data: null, error: { message: "Invalid API key" }, status: 401 });
    const { createFollowUp } = await actions();
    const result = await createFollowUp(item);
    expect(result).toMatchObject({ ok: false, kind: "unknown", message: "The server rejected the request. Nothing was saved." });
    expect(JSON.stringify(result)).not.toContain("API key");
  });
});

describe("validation happens before any query", () => {
  it.each<[string, (a: Awaited<ReturnType<typeof actions>>) => Promise<unknown>, string]>([
    ["owner_id on create", (a) => a.createFollowUp({ ...item, owner_id: "someone-else" }), "owner_id"],
    ["completed_at on create", (a) => a.createFollowUp({ ...item, completed_at: "2026-01-01T00:00:00Z" }), "completed_at"],
    ["is_completed on create", (a) => a.createFollowUp({ ...item, is_completed: true }), "is_completed"],
    ["created_at on create", (a) => a.createFollowUp({ ...item, created_at: "2026-01-01" }), "created_at"],
    ["missing id on create", (a) => a.createFollowUp({ ...item, id: undefined }), "id"],
    ["blank title", (a) => a.createFollowUp({ ...item, title: "   " }), "title"],
    ["invalid due date", (a) => a.createFollowUp({ ...item, due_date: "2025-02-29" }), "due_date"],
    ["half a meeting reference", (a) => a.createFollowUp({ ...item, meeting_note_id: MEETING }), "meeting_person_id"],
    ["duplicate ids in a batch", (a) => a.createFollowUps([item, { ...item, title: "Again" }]), "1.id"],
    ["51 items", (a) => a.createFollowUps(Array.from({ length: 51 }, (_, i) => ({ ...item, id: uuid(500 + i) }))), "items"],
    ["empty batch", (a) => a.createFollowUps([]), "items"],
    ["meeting change on update", (a) => a.updateFollowUp(FU1, { meeting_note_id: MEETING }), "meeting_note_id"],
    ["re-link through update", (a) => a.updateFollowUp(FU1, { entity_id: NIKO }), "entity_id"],
    ["completion through update", (a) => a.updateFollowUp(FU1, { is_completed: true }), "is_completed"],
    ["completed_at through update", (a) => a.updateFollowUp(FU1, { completed_at: null }), "completed_at"],
    ["empty update", (a) => a.updateFollowUp(FU1, {}), "_"],
    ["invalid kind on re-link", (a) => a.relinkFollowUp(FU1, { entity_id: NIKO, entity_kind: "note" }), "entity_kind"],
    ["invalid id on update", (a) => a.updateFollowUp("nope", { title: "x" }), "id"],
    ["invalid id on complete", (a) => a.completeFollowUp("nope"), "id"],
    ["invalid id on reopen", (a) => a.reopenFollowUp(42), "id"],
    ["invalid id on delete", (a) => a.deleteFollowUp(null), "id"],
  ])("rejects %s", async (_name, call, field) => {
    signedIn();
    const result = await call(await actions());
    expect(result).toMatchObject({ ok: false, kind: "validation", fieldErrors: { [field]: expect.any(String) } });
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("creation through create_follow_ups()", () => {
  it("creates one follow-up with one RPC call, sending the client id and normalized values", async () => {
    signedIn();
    const stored = row({ title: "Send Brightwave the pilot summary" });
    rpc.mockResolvedValue({ data: [stored], error: null });
    const { createFollowUp } = await actions();
    const result = await createFollowUp({ ...item, title: `  ${item.title}  `, description: "" });
    expect(result).toEqual({ ok: true, data: stored });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("create_follow_ups", { p_items: [payload] });
    expect(from).not.toHaveBeenCalled(); // no separate insert
  });

  it("creates a batch atomically with a single RPC call, in request order", async () => {
    signedIn();
    const second = {
      id: FU2, entity_id: NIKO, entity_kind: "person", title: "Ask Niko for an introduction",
      due_date: "2027-01-15", meeting_note_id: MEETING, meeting_person_id: NIKO,
    };
    const rows = [row(), row({ ...second, entity_kind: "person", description: null })];
    rpc.mockResolvedValue({ data: rows, error: null });
    const { createFollowUps } = await actions();
    expect(await createFollowUps([item, second])).toEqual({ ok: true, data: rows });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1]).toEqual({ p_items: [payload, { ...second, description: null }] });
  });

  it("a retry after a lost response resends the identical payload and returns the stored rows", async () => {
    signedIn();
    const meanwhileCompleted = row({ is_completed: true, completed_at: "2026-12-01T11:00:00Z" });
    rpc
      .mockResolvedValueOnce(LOST)
      .mockResolvedValueOnce({ data: [meanwhileCompleted], error: null })
      .mockResolvedValueOnce({ data: [meanwhileCompleted], error: null });
    const { createFollowUp } = await actions();

    const first = await createFollowUp(item);
    expect(first).toMatchObject({ ok: false, kind: "unavailable" });
    expect(followUpCreateFailure(first as Extract<typeof first, { ok: false }>)).toEqual({
      created: "unknown", retrySame: true, signIn: false, fixInput: false, reload: false,
    });

    const retry = await createFollowUp(item);
    const again = await createFollowUp(item);
    expect(retry).toEqual({ ok: true, data: meanwhileCompleted }); // authoritative current state
    expect(again).toEqual(retry); // idempotent
    expect(rpc).toHaveBeenCalledTimes(3);
    const sent = rpc.mock.calls.map((c) => c[1]);
    expect(sent[1]).toEqual(sent[0]); // same id, same values: no regenerated UUIDs
    expect(sent[2]).toEqual(sent[0]);
    expect(sent[0].p_items[0].id).toBe(FU1);
  });

  it("a batch retry with existing records returns all of them in request order", async () => {
    signedIn();
    const rows = [row(), row({ id: FU2, title: "Second" })];
    rpc.mockResolvedValue({ data: rows, error: null });
    const { createFollowUps } = await actions();
    const items = [item, { ...item, id: FU2, title: "Second" }];
    expect(await createFollowUps(items)).toEqual({ ok: true, data: rows });
    expect(await createFollowUps(items)).toEqual({ ok: true, data: rows });
    expect(rpc.mock.calls[0][1]).toEqual(rpc.mock.calls[1][1]);
  });

  it("an edited item reusing an id is an id conflict, not a successful retry", async () => {
    signedIn();
    rpc.mockResolvedValue({
      data: null,
      error: pgError("23505", `A different record already uses follow-up id ${FU1}`),
    });
    const { createFollowUp } = await actions();
    const result = await createFollowUp({ ...item, title: "Edited after a lost response" });
    expect(result).toMatchObject({ ok: false, kind: "id_conflict" });
    expect(JSON.stringify(result)).not.toContain(FU1); // the raw database message is not passed on
    expect(followUpCreateFailure(result as Extract<typeof result, { ok: false }>)).toMatchObject({
      created: "no", retrySame: false, reload: true,
    });
  });

  it.each(["40001", "40P01"])("a rolled-back transaction (%s) is reported as retryable", async (code) => {
    signedIn();
    rpc.mockResolvedValue({ data: null, error: pgError(code, "could not serialize access due to concurrent update") });
    const { createFollowUps } = await actions();
    const result = await createFollowUps([item]);
    expect(result).toMatchObject({ ok: false, kind: "retryable" });
    expect(followUpCreateFailure(result as Extract<typeof result, { ok: false }>)).toMatchObject({ created: "no", retrySame: true });
  });

  it("accepts the rows in any order, matched by id, and returns them in request order", async () => {
    signedIn();
    const first = row();
    const second = row({ id: FU2, title: "Second" });
    rpc.mockResolvedValue({ data: [second, { ...first, id: FU1.toUpperCase() }], error: null });
    const { createFollowUps } = await actions();
    const result = await createFollowUps([item, { ...item, id: FU2, title: "Second" }]);
    expect(result).toMatchObject({ ok: true, data: [{ title: first.title }, { id: FU2 }] });
  });

  it.each<[string, unknown]>([
    ["no payload", null],
    ["a non-list payload", { id: FU1 }],
    ["no rows", []],
    ["fewer rows than requested", [row()]],
    ["more rows than requested", [row(), row({ id: FU2 }), row({ id: uuid(77) })]],
    ["an unexpected id", [row({ id: uuid(77) }), row({ id: FU2 })]],
    ["a duplicate id", [row(), row()]],
    ["a row without an id", [row(), { title: "x" }]],
    ["a malformed row", [row(), null]],
  ])("an incomplete or malformed answer (%s) is an unknown outcome, never success or 'nothing created'", async (_name, data) => {
    signedIn();
    rpc.mockResolvedValue({ data, error: null, status: 200 });
    const { createFollowUps } = await actions();
    const result = await createFollowUps([item, { ...item, id: FU2 }]);
    expect(result).toMatchObject({ ok: false, kind: "unavailable" });
    expect(followUpCreateFailure(result as Extract<typeof result, { ok: false }>)).toEqual({
      created: "unknown", retrySame: true, signIn: false, fixInput: false, reload: false,
    });
  });

  it.each([
    ["no response (status 0)", 0],
    ["a gateway timeout (504)", 504],
    ["an unreadable successful response", 201],
  ])("a code-less failure after %s is an unknown outcome", async (_name, status) => {
    signedIn();
    rpc.mockResolvedValue({ data: null, error: { message: "<html>Gateway</html>" }, status });
    const { createFollowUp } = await actions();
    expect(await createFollowUp(item)).toMatchObject({ ok: false, kind: "unavailable" });
  });

  it("after an unknown outcome the retry sends the same ids even if it then meets an edited record", async () => {
    signedIn();
    rpc
      .mockResolvedValueOnce(LOST) // committed, response lost; the user then edits the follow-up elsewhere
      .mockResolvedValueOnce({ data: null, error: pgError("23505", `A different record already uses follow-up id ${FU1}`) });
    const { createFollowUp } = await actions();
    expect(await createFollowUp(item)).toMatchObject({ kind: "unavailable" });
    const retry = await createFollowUp(item);
    expect(retry).toMatchObject({ ok: false, kind: "id_conflict" });
    expect((retry as { message: string }).message).toMatch(/earlier attempt may have saved it/);
    expect(rpc.mock.calls[1][1]).toEqual(rpc.mock.calls[0][1]);
  });

  it("reports an invalid linked entry and an invalid meeting on their fields", async () => {
    signedIn();
    const { createFollowUp } = await actions();
    rpc.mockResolvedValueOnce({
      data: null,
      error: pgError("23503", 'insert or update on table "follow_ups" violates foreign key constraint "follow_ups_entity_fkey"'),
    });
    expect(await createFollowUp(item)).toMatchObject({ ok: false, kind: "invalid", fieldErrors: { entity_id: expect.any(String) } });
    // e.g. an ordinary note, another person's meeting, or another user's meeting
    rpc.mockResolvedValueOnce({
      data: null,
      error: pgError("23503", 'insert or update on table "follow_ups" violates foreign key constraint "follow_ups_meeting_fkey"'),
    });
    const withMeeting = { ...item, meeting_note_id: MEETING, meeting_person_id: NIKO };
    const result = await createFollowUp(withMeeting);
    expect(result).toMatchObject({ ok: false, kind: "invalid", fieldErrors: { meeting_note_id: expect.any(String) } });
    expect(followUpCreateFailure(result as Extract<typeof result, { ok: false }>)).toMatchObject({ created: "no", fixInput: true });
  });

  it("an unexpected exception becomes a generic failure, logged by type only", async () => {
    signedIn();
    rpc.mockRejectedValue(new RangeError(`secret ${item.title}`));
    const { createFollowUp } = await actions();
    const result = await createFollowUp(item);
    expect(result).toEqual({ ok: false, kind: "unknown", message: "Something went wrong. Please try again." });
    expect(console.error).toHaveBeenCalledWith(expect.any(String), "RangeError");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(item.title);
  });
});

describe("edits, completion and deletion", () => {
  it("updates only the given fields and returns the stored row", async () => {
    signedIn();
    const stored = row({ title: "Renamed", due_date: "2027-03-01" });
    const { q, calls } = chain({ data: stored, error: null });
    from.mockReturnValue(q);
    const { updateFollowUp } = await actions();
    expect(await updateFollowUp(FU1, { title: " Renamed ", due_date: "2027-03-01" })).toEqual({ ok: true, data: stored });
    expect(from).toHaveBeenCalledWith("follow_ups");
    expect(calls.update).toEqual([{ title: "Renamed", due_date: "2027-03-01" }]);
    expect(calls.eq).toEqual(["id", FU1]);
    expect(calls.single).toBeDefined(); // exactly one row must have been updated
  });

  it("re-links to another entry, keeping the originating meeting", async () => {
    signedIn();
    const stored = row({ entity_id: NIKO, entity_kind: "person", meeting_note_id: MEETING, meeting_person_id: NIKO });
    const { q, calls } = chain({ data: stored, error: null });
    from.mockReturnValue(q);
    const { relinkFollowUp } = await actions();
    expect(await relinkFollowUp(FU1, { entity_id: NIKO, entity_kind: "person" })).toEqual({ ok: true, data: stored });
    expect(calls.update).toEqual([{ entity_id: NIKO, entity_kind: "person" }]);
  });

  it("reports a re-link to a missing or inaccessible entry on the entity field", async () => {
    signedIn();
    const { q } = chain({
      data: null,
      error: pgError("23503", 'insert or update on table "follow_ups" violates foreign key constraint "follow_ups_entity_fkey"'),
    });
    from.mockReturnValue(q);
    const { relinkFollowUp } = await actions();
    expect(await relinkFollowUp(FU1, { entity_id: NIKO, entity_kind: "person" })).toMatchObject({
      ok: false, kind: "invalid", fieldErrors: { entity_id: expect.any(String) },
    });
  });

  it("completes and reopens without sending a completion time; the database's time is returned", async () => {
    signedIn();
    const { completeFollowUp, reopenFollowUp } = await actions();
    const completed = row({ is_completed: true, completed_at: "2026-12-02T08:15:00.123456+00:00" });
    const done = chain({ data: completed, error: null });
    from.mockReturnValue(done.q);
    expect(await completeFollowUp(FU1)).toEqual({ ok: true, data: completed });
    expect(done.calls.update).toEqual([{ is_completed: true }]);

    const reopened = row();
    const open = chain({ data: reopened, error: null });
    from.mockReturnValue(open.q);
    expect(await reopenFollowUp(FU1)).toEqual({ ok: true, data: reopened });
    expect(open.calls.update).toEqual([{ is_completed: false }]);
  });

  it.each(["updateFollowUp", "relinkFollowUp", "completeFollowUp", "reopenFollowUp"] as const)(
    "%s of a missing follow-up (deleted elsewhere or hidden by RLS) is not a success",
    async (name) => {
      signedIn();
      const { q } = chain({ data: null, error: pgError("PGRST116", "JSON object requested, multiple (or no) rows returned") });
      from.mockReturnValue(q);
      const a = await actions();
      const call = {
        updateFollowUp: () => a.updateFollowUp(FU1, { title: "x" }),
        relinkFollowUp: () => a.relinkFollowUp(FU1, { entity_id: NIKO, entity_kind: "person" }),
        completeFollowUp: () => a.completeFollowUp(FU1),
        reopenFollowUp: () => a.reopenFollowUp(FU1),
      }[name];
      expect(await call()).toEqual({
        ok: false, kind: "not_found", message: "This follow-up no longer exists or is not accessible. Reload the page.",
      });
    },
  );

  it("deletes and verifies that a row was deleted", async () => {
    signedIn();
    const { deleteFollowUp } = await actions();
    const hit = chain({ data: [{ id: FU1 }], error: null });
    from.mockReturnValue(hit.q);
    expect(await deleteFollowUp(FU1)).toEqual({ ok: true, data: null });
    expect(hit.calls.eq).toEqual(["id", FU1]);
    expect(hit.calls.select).toEqual(["id"]);

    const miss = chain({ data: [], error: null });
    from.mockReturnValue(miss.q);
    expect(await deleteFollowUp(FU1)).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("a lost response on an edit is reported as an unknown outcome", async () => {
    signedIn();
    const { q } = chain({ data: null, error: NETWORK, status: 0 });
    from.mockReturnValue(q);
    const { updateFollowUp } = await actions();
    expect(await updateFollowUp(FU1, { title: "x" })).toMatchObject({ ok: false, kind: "unavailable" });
  });
});

describe("findFollowUp (reconciling an uncertain creation)", () => {
  it("returns the follow-up with that id, or null when the user has none", async () => {
    signedIn();
    const a = await actions();
    const found = chain({ data: row(), error: null, status: 200 });
    from.mockReturnValueOnce(found.q);
    expect(await a.findFollowUp(FU1)).toEqual({ ok: true, data: row() });
    expect(found.calls.eq).toEqual(["id", FU1]);
    expect(found.calls.maybeSingle).toEqual([]);

    from.mockReturnValueOnce(chain({ data: null, error: null, status: 200 }).q);
    expect(await a.findFollowUp(FU1)).toEqual({ ok: true, data: null });
  });

  it("a failed or unreadable read is an error, never 'not found'", async () => {
    signedIn();
    const a = await actions();
    from.mockReturnValueOnce(chain({ data: null, error: { message: "", code: "", details: "", hint: "" }, status: 0 }).q);
    expect(await a.findFollowUp(FU1)).toMatchObject({ ok: false, kind: "unavailable" });
    from.mockReturnValueOnce(chain({ data: null, error: pgError("PGRST303", "JWT expired"), status: 401 }).q);
    expect(await a.findFollowUp(FU1)).toMatchObject({ ok: false, kind: "unauthorized" });
    from.mockReturnValueOnce(chain({ data: { id: NIKO }, error: null, status: 200 }).q);
    expect(await a.findFollowUp(FU1)).toMatchObject({ ok: false, kind: "unavailable" });
  });

  it("validates the id before any query", async () => {
    signedIn();
    const a = await actions();
    expect(await a.findFollowUp("not-a-uuid")).toMatchObject({ ok: false, kind: "validation" });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("findFollowUps (reconciling an uncertain batch creation)", () => {
  it("reads all requested ids in ONE query with an id filter and returns the found rows in request order", async () => {
    signedIn();
    const a = await actions();
    const found = chain({ data: [row({ id: FU2 }), row({ id: FU1 })], error: null, status: 200 });
    from.mockReturnValueOnce(found.q);
    const result = await a.findFollowUps([FU1, FU2.toUpperCase()]);
    expect(result).toEqual({ ok: true, data: [row({ id: FU1 }), row({ id: FU2 })] });
    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith("follow_ups");
    expect(found.calls.select).toEqual(["*"]);
    expect(found.calls.in).toEqual(["id", [FU1, FU2]]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("missing (or other users') ids are simply absent; an empty answer is a successful empty result", async () => {
    signedIn();
    const a = await actions();
    from.mockReturnValueOnce(chain({ data: [row({ id: FU2 })], error: null, status: 200 }).q);
    expect(await a.findFollowUps([FU1, FU2])).toEqual({ ok: true, data: [row({ id: FU2 })] });
    from.mockReturnValueOnce(chain({ data: [], error: null, status: 200 }).q);
    expect(await a.findFollowUps([FU1, FU2])).toEqual({ ok: true, data: [] });
  });

  it("a failed or unreadable read is an error, never an empty result", async () => {
    signedIn();
    const a = await actions();
    const answers = [
      { data: null, error: { message: "", code: "", details: "", hint: "" }, status: 0 }, // lost
      { data: null, error: null, status: 200 }, // no payload
      { data: { id: FU1 }, error: null, status: 200 }, // not a list
      { data: [row(), row()], error: null, status: 200 }, // duplicate
      { data: [row({ id: NIKO })], error: null, status: 200 }, // not requested
      { data: [{ title: "no id" }], error: null, status: 200 }, // malformed
      { data: [null], error: null, status: 200 },
    ];
    for (const answer of answers) {
      from.mockReturnValueOnce(chain(answer).q);
      expect(await a.findFollowUps([FU1, FU2])).toMatchObject({ ok: false, kind: "unavailable" });
    }
    from.mockReturnValueOnce(chain({ data: null, error: pgError("PGRST303", "JWT expired"), status: 401 }).q);
    expect(await a.findFollowUps([FU1])).toMatchObject({ ok: false, kind: "unauthorized" });
    from.mockReturnValueOnce(chain({ data: null, error: pgError("42501", "permission denied"), status: 401 }).q);
    expect(await a.findFollowUps([FU1])).toMatchObject({ ok: false, kind: "unauthorized" });
  });

  it("validates the ids before any query: 1–50, valid, no repeats", async () => {
    signedIn();
    const a = await actions();
    for (const bad of [[], [FU1, FU1.toUpperCase()], ["not-a-uuid"], Array.from({ length: 51 }, (_, i) => uuid(i + 1)), FU1, null]) {
      expect(await a.findFollowUps(bad)).toMatchObject({ ok: false, kind: "validation" });
    }
    expect(from).not.toHaveBeenCalled();
  });
});

describe("followUpCreateFailure", () => {
  const fail = (kind: string) => ({ ok: false as const, kind: kind as never, message: "" });

  it.each([
    ["validation", { created: "no", retrySame: false, fixInput: true }],
    ["invalid", { created: "no", retrySame: false, fixInput: true }],
    ["not_found", { created: "unknown", retrySame: true }], // creation never produces it definitively
    ["id_conflict", { created: "no", retrySame: false, reload: true }],
    ["unauthorized", { created: "no", retrySame: true, signIn: true }],
    ["retryable", { created: "no", retrySame: true }],
    ["unavailable", { created: "unknown", retrySame: true }],
    ["unknown", { created: "unknown", retrySame: true }],
  ])("%s", (kind, expected) => {
    expect(followUpCreateFailure(fail(kind))).toMatchObject(expected);
  });

  it("a rejected action call (network) may have created the follow-ups", () => {
    expect(followUpCreateFailure("network")).toEqual({
      created: "unknown", retrySame: true, signIn: false, fixInput: false, reload: false,
    });
  });
});
