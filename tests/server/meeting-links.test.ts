/**
 * Relationship ↔ meeting links through the Server Actions: authentication
 * first, no browser-supplied ownership, validation before any query, and the
 * database's "meeting of the source person" rule reported on the field.
 * Supabase is mocked; the rule itself is tested against Postgres in tests/db.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const auth = { getClaims: vi.fn() };
const from = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth, from }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";

const signedIn = () => auth.getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } }, error: null });
const signedOut = () => auth.getClaims.mockResolvedValue({ data: null, error: new Error("no session") });

const JANE = "00000000-0000-4000-8000-0000000000a1";
const JOHN = "00000000-0000-4000-8000-0000000000a2";
const ACME = "00000000-0000-4000-8000-0000000000a3";
const MEETING = "00000000-0000-4000-8000-0000000000b1";
const REL = "00000000-0000-4000-8000-0000000000c1";
const recommendation = {
  source_id: JANE, source_kind: "person", target_id: JOHN, target_kind: "person",
  type_id: "00000000-0000-4000-8000-0000000000d1", confidence: "confirmed", source_note_id: MEETING,
};
const current = { id: REL, type_id: recommendation.type_id, custom_label: null };

/** A Supabase query chain ending in .single() that resolves to `result`. */
function chain(result: { data: unknown; error: unknown }) {
  const calls: Record<string, unknown[]> = {};
  const q: Record<string, unknown> = {};
  for (const m of ["insert", "update", "eq", "select"]) {
    q[m] = (...args: unknown[]) => { calls[m] = args; return q; };
  }
  q.single = async () => result;
  return { q, calls };
}

const fkError = {
  code: "23503",
  message: 'insert or update on table "relationships" violates foreign key constraint "relationships_source_note_fkey"',
  details: "", hint: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  from.mockImplementation(() => {
    throw new Error("database must not be touched");
  });
});

describe("relationship meeting links", () => {
  it("require authentication", async () => {
    signedOut();
    const { createRelationship, updateRelationship } = await import("@/app/actions/details");
    expect(await createRelationship(recommendation)).toMatchObject({ ok: false, kind: "unauthorized" });
    expect(await updateRelationship(current, { source_note_id: MEETING })).toMatchObject({ ok: false, kind: "unauthorized" });
    expect(from).not.toHaveBeenCalled();
  });

  it("reject browser-supplied ownership and invalid references before any query", async () => {
    signedIn();
    const { createRelationship, updateRelationship } = await import("@/app/actions/details");
    expect(await createRelationship({ ...recommendation, owner_id: "someone-else" })).toMatchObject({
      ok: false, kind: "validation", fieldErrors: { owner_id: "Unknown field" },
    });
    expect(await updateRelationship(current, { owner_id: "someone-else" })).toMatchObject({ ok: false, kind: "validation" });
    expect(await updateRelationship(current, { source_note_id: "not-a-uuid" })).toMatchObject({
      ok: false, kind: "validation", fieldErrors: { source_note_id: expect.any(String) },
    });
    // Only a person can own meetings, so a company source cannot reference one.
    expect(
      await createRelationship({ ...recommendation, source_id: ACME, source_kind: "company", target_kind: "person", type_id: null, custom_label: "x" }),
    ).toMatchObject({ ok: false, kind: "validation", fieldErrors: { source_note_id: expect.any(String) } });
    // Endpoints cannot be changed through an update.
    expect(await updateRelationship(current, { source_id: JOHN })).toMatchObject({ ok: false, kind: "validation" });
    expect(from).not.toHaveBeenCalled();
  });

  it("creates a recommendation with its meeting, keeping source and target as given", async () => {
    signedIn();
    const { q, calls } = chain({ data: { id: REL, ...recommendation }, error: null });
    from.mockReturnValue(q);
    const { createRelationship } = await import("@/app/actions/details");
    expect(await createRelationship(recommendation)).toMatchObject({ ok: true, data: { source_id: JANE, target_id: JOHN } });
    expect(from).toHaveBeenCalledWith("relationships");
    expect(calls.insert[0]).toMatchObject({ source_id: JANE, target_id: JOHN, source_note_id: MEETING });
  });

  it("creates a relationship without a meeting", async () => {
    signedIn();
    const { q, calls } = chain({ data: { id: REL }, error: null });
    from.mockReturnValue(q);
    const { createRelationship } = await import("@/app/actions/details");
    expect(await createRelationship({ ...recommendation, source_note_id: null })).toMatchObject({ ok: true });
    expect(calls.insert[0]).toMatchObject({ source_note_id: null });
  });

  it("changes and clears only the meeting reference", async () => {
    signedIn();
    const { updateRelationship } = await import("@/app/actions/details");
    for (const value of [MEETING, null]) {
      const { q, calls } = chain({ data: { id: REL, source_note_id: value }, error: null });
      from.mockReturnValue(q);
      expect(await updateRelationship(current, { source_note_id: value })).toMatchObject({ ok: true });
      expect(calls.update[0]).toEqual({ source_note_id: value });
      expect(calls.eq).toEqual(["id", REL]);
    }
  });

  it("reports another person's (or another user's) meeting, or an ordinary note, on the field", async () => {
    signedIn();
    const { q } = chain({ data: null, error: fkError });
    from.mockReturnValue(q);
    const { updateRelationship } = await import("@/app/actions/details");
    expect(await updateRelationship(current, { source_note_id: MEETING })).toMatchObject({
      ok: false, kind: "invalid", fieldErrors: { source_note_id: "Choose a meeting with the source person" },
    });
  });
});
