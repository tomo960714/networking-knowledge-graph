/**
 * SEC-02 regression: what a database error can reveal through a Server
 * Action result. Unexpected PostgreSQL / PostgREST errors carry row values,
 * other accounts' ids and constraint internals in `message`, `details` and
 * `hint`; none of that may reach the ActionResult the browser receives.
 * Application-authored messages (our own triggers) stay readable.
 *
 * The error mapping itself is unchanged; this pins its current behaviour.
 * All identifiers, names and row values below are fictional.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { fromPostgrestError } from "@/lib/db/errors";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ userId: "00000000-0000-4000-8000-0000000000aa", email: null, db: {} }),
}));
const { runAction } = await import("@/lib/actions/run");

const OWN_ROW = "00000000-0000-4000-8000-000000000101";
const OTHER_ACCOUNT = "00000000-0000-4000-8000-0000000009ff";
const OTHER_ROW = "00000000-0000-4000-8000-000000000999";
const ROW_VALUE = "Mila Quorvex";
const SECRETISH = "Private note about Quorvex";

const pg = (code: string, message: string, details: string, hint = ""): PostgrestError =>
  ({ code, message, details, hint, name: "PostgrestError" }) as PostgrestError;

/** Unexpected database errors, shaped like PostgreSQL / PostgREST report them. */
const UNEXPECTED: [label: string, error: PostgrestError][] = [
  ["check violation with the failing row", pg("23514",
    'new row for relation "people" violates check constraint "people_name_check"',
    `Failing row contains (${OWN_ROW}, ${OTHER_ACCOUNT}, person, ${ROW_VALUE}, ${SECRETISH}).`)],
  ["foreign key violation naming another account's row", pg("23503",
    'insert or update on table "relationships" violates foreign key constraint "relationships_target_fkey"',
    `Key (target_id, target_kind, owner_id)=(${OTHER_ROW}, person, ${OTHER_ACCOUNT}) is not present in table "entities".`)],
  ["restrict on delete with the referencing table", pg("23001",
    'update or delete on table "people" violates RESTRICT setting of foreign key constraint "follow_ups_entity_fkey" on table "follow_ups"',
    `Key (id)=(${OWN_ROW}) is referenced from table "follow_ups".`)],
  ["not-null violation with the failing row", pg("23502",
    'null value in column "name" of relation "people" violates not-null constraint',
    `Failing row contains (${OWN_ROW}, ${OTHER_ACCOUNT}, null, ${SECRETISH}).`)],
  ["unique violation revealing an existing id", pg("23505",
    'duplicate key value violates unique constraint "node_positions_pkey"',
    `Key (entity_id)=(${OTHER_ROW}) already exists.`)],
  ["follow-up id conflict naming the id", pg("23505",
    `A different record already uses follow-up id ${OTHER_ROW}`, `Owned by ${OTHER_ACCOUNT}`)],
  ["invalid text representation echoing input", pg("22P02",
    `invalid input syntax for type uuid: "${ROW_VALUE}"`, "", `Check ${SECRETISH}`)],
  ["row-level security refusal", pg("42501",
    'new row violates row-level security policy for table "notes"', `Failing row contains (${OTHER_ROW}, ${SECRETISH}).`)],
  ["unexpected internal error with a hint", pg("XX000",
    `internal error while reading ${OTHER_ROW}`, `relation "public.notes" row ${ROW_VALUE}`, `Inspect owner ${OTHER_ACCOUNT}`)],
  ["code-less gateway answer", pg("", `upstream said ${ROW_VALUE}`, `${OTHER_ACCOUNT}`, `${SECRETISH}`)],
];

const FORBIDDEN = [OWN_ROW, OTHER_ACCOUNT, OTHER_ROW, ROW_VALUE, SECRETISH, "Failing row", "Key (", '"people"', '"notes"', "_fkey", "_pkey", "_check"];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("database error exposure through Server Action results (SEC-02)", () => {
  it.each(UNEXPECTED)("%s: no message, details, hint, row value or id reaches the result", async (_, error) => {
    const result = await runAction(async () => {
      throw fromPostgrestError(error, 400);
    });
    expect(result.ok).toBe(false);
    expect(Object.keys(result).sort().filter((k) => k !== "fieldErrors")).toEqual(["kind", "message", "ok"]);
    const sent = JSON.stringify(result);
    expect(sent).not.toContain(error.message);
    if (error.details) expect(sent).not.toContain(error.details);
    if (error.hint) expect(sent).not.toContain(error.hint);
    for (const text of FORBIDDEN) expect(sent, text).not.toContain(text);
  });

  it("an unexpected non-database error is generic and only its type is logged", async () => {
    const raw = Object.assign(new Error(`boom ${ROW_VALUE}`), { details: `Failing row contains (${OTHER_ROW})`, hint: SECRETISH });
    const result = await runAction(async () => {
      throw raw;
    });
    expect(result).toEqual({ ok: false, kind: "unknown", message: "Something went wrong. Please try again." });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    for (const text of [ROW_VALUE, OTHER_ROW, SECRETISH]) expect(logged).not.toContain(text);
  });

  it("application-authored messages stay readable; their details and hints are still not sent", async () => {
    const cases: [PostgrestError, string][] = [
      [pg("23514", "Task hierarchy cycle: a task cannot be placed under itself or one of its subtasks",
        `Failing row contains (${OWN_ROW}, ${ROW_VALUE}).`, SECRETISH),
        "Task hierarchy cycle: a task cannot be placed under itself or one of its subtasks"],
      [pg("23514", 'Relationship type "Mentor" does not apply to person → company', `Failing row contains (${OTHER_ROW}).`),
        'Relationship type "Mentor" does not apply to person → company'],
      [pg("23503", "Unknown relationship type", `Key (type_id)=(${OTHER_ROW}) owned by ${OTHER_ACCOUNT}`),
        "Unknown relationship type"],
    ];
    for (const [error, message] of cases) {
      const result = await runAction(async () => {
        throw fromPostgrestError(error, 400);
      });
      expect(result).toEqual({ ok: false, kind: "invalid", message });
      const sent = JSON.stringify(result);
      for (const text of [OWN_ROW, OTHER_ROW, OTHER_ACCOUNT, ROW_VALUE, SECRETISH, "Failing row"]) expect(sent, text).not.toContain(text);
    }
  });
});
