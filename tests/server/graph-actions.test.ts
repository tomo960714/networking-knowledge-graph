/**
 * The node-position Server Action: verifies the user before any data access,
 * rejects browser-supplied owner ids and malformed input. Supabase is mocked.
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
const ID = "00000000-0000-4000-8000-000000000001";
const valid = { entity_id: ID, entity_kind: "person", x: 10.5, y: -3 };

beforeEach(() => {
  vi.clearAllMocks();
  from.mockImplementation(() => {
    throw new Error("database must not be touched");
  });
});

describe("saveNodePositions", () => {
  it("refuses signed-out calls without touching the database", async () => {
    signedOut();
    const { saveNodePositions } = await import("@/app/actions/graph");
    expect(await saveNodePositions([valid])).toMatchObject({ ok: false, kind: "unauthorized" });
    expect(from).not.toHaveBeenCalled();
  });

  it("rejects an owner_id supplied by the browser and invalid values before any query", async () => {
    signedIn();
    const { saveNodePositions } = await import("@/app/actions/graph");
    expect(await saveNodePositions([{ ...valid, owner_id: "someone-else" }])).toMatchObject({
      ok: false, kind: "validation", fieldErrors: { owner_id: "Unknown field" },
    });
    expect(await saveNodePositions([{ ...valid, x: Number.POSITIVE_INFINITY }])).toMatchObject({ ok: false, kind: "validation" });
    expect(await saveNodePositions([{ ...valid, entity_kind: "planet" }])).toMatchObject({ ok: false, kind: "validation" });
    expect(await saveNodePositions("nope")).toMatchObject({ ok: false, kind: "validation" });
    expect(await saveNodePositions([null])).toMatchObject({ ok: false, kind: "validation" });
    expect(await saveNodePositions(Array.from({ length: 501 }, () => valid))).toMatchObject({ ok: false, kind: "validation" });
    expect(from).not.toHaveBeenCalled();
  });

  it("upserts with the verified user's client (owner set by the database)", async () => {
    signedIn();
    const upsert = vi.fn(async () => ({ error: null }));
    from.mockReturnValue({ upsert });
    const { saveNodePositions } = await import("@/app/actions/graph");
    expect(await saveNodePositions([valid])).toEqual({ ok: true, data: null });
    expect(from).toHaveBeenCalledWith("node_positions");
    expect(upsert).toHaveBeenCalledWith([valid], { onConflict: "entity_id" });
  });

  it("does nothing for an empty list", async () => {
    signedIn();
    const { saveNodePositions } = await import("@/app/actions/graph");
    expect(await saveNodePositions([])).toEqual({ ok: true, data: null });
    expect(from).not.toHaveBeenCalled();
  });
});
