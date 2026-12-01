/**
 * Runs the hosted verification scripts against the local PGlite database,
 * so they are known to be valid SQL and to detect real problems before the
 * user runs them in the Supabase SQL Editor.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, make, migrationFiles, type Db } from "./helpers";

const VERIFY_SCHEMA = readFileSync(
  join(process.cwd(), "supabase", "verification", "01_verify_schema.sql"),
  "utf8",
);
const VERIFY_INTEGRITY = readFileSync(
  join(process.cwd(), "supabase", "verification", "02_verify_integrity.sql"),
  "utf8",
);

const script = (name: string) => readFileSync(join(process.cwd(), "supabase", "verification", name), "utf8");
const VERIFY_FOLLOW_UPS_SCHEMA = script("11_verify_follow_ups_schema.sql");
const VERIFY_FOLLOW_UPS_INTEGRITY = script("12_verify_follow_ups_integrity.sql");

/** An integrity script always aborts; return its result message. */
async function runIntegrity(db: Db, sql = VERIFY_INTEGRITY): Promise<string> {
  try {
    await db.exec(sql);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("integrity script did not abort");
}

/** Row counts of every table the scripts could touch. */
async function snapshot(db: Db) {
  const tables = [
    "auth.users", "public.entities", "public.tasks", "public.companies", "public.people",
    "public.notes", "public.relationship_types", "public.relationships", "public.tags",
    "public.entity_tags", "public.node_positions", "public.follow_ups",
  ];
  const counts: Record<string, unknown> = {};
  for (const t of tables) {
    counts[t] = (await db.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n;
  }
  counts["tasks content"] = (await db.query("select id, name, parent_id, updated_at from public.tasks order by id")).rows;
  return counts;
}

type CheckRow = { check_name: string; status: "PASS" | "FAIL"; details: string };

async function verify(db: Db, sql = VERIFY_SCHEMA): Promise<CheckRow[]> {
  const results = await db.exec(sql);
  return results[results.length - 1].rows as CheckRow[];
}

const failures = (rows: CheckRow[]) => rows.filter((r) => r.status === "FAIL").map((r) => r.check_name);

describe("01_verify_schema.sql", () => {
  it("reports 19 checks, all PASS, on a correctly migrated database", async () => {
    const rows = await verify(await createTestDb());
    expect(rows).toHaveLength(19);
    expect(failures(rows)).toEqual([]);
  });

  it("detects disabled RLS, anon grants and TRUNCATE grants", async () => {
    const db = await createTestDb();
    await db.exec(`
      alter table public.tags disable row level security;
      grant select on public.people to anon;
      grant truncate on public.tasks to authenticated;
    `);
    const rows = await verify(db);
    expect(failures(rows)).toEqual([
      "Row Level Security enabled on all 10 tables",
      "anon has NO privileges on any table",
      "authenticated: no TRUNCATE / REFERENCES / TRIGGER (TRUNCATE bypasses RLS)",
    ]);
    expect(rows.find((r) => r.check_name.startsWith("anon"))?.details).toBe("people:SELECT");
  });

  it("detects a missing policy, a disabled trigger and an executable trigger function", async () => {
    const db = await createTestDb();
    await db.exec(`
      drop policy notes_owner_all on public.notes;
      alter table public.tasks disable trigger tasks_prevent_cycle;
      grant execute on function public.create_entity_for_row() to authenticated;
    `);
    expect(failures(await verify(db))).toEqual([
      "Exactly the 13 expected policies",
      "Trigger functions not executable by anon or authenticated",
      "All 18 triggers present and enabled",
    ]);
  });
});

describe("02_verify_integrity.sql", () => {
  it("reports 38 passed, 0 failed", async () => {
    const message = await runIntegrity(await createTestDb());
    expect(message).toMatch(/^VERIFICATION FINISHED: 38 passed, 0 failed\./);
    expect(message).not.toMatch(/FAIL/);
  });

  it("leaves no rows behind and does not touch existing data", async () => {
    const db = await createTestDb();
    // Pre-existing "real" data owned by a real user.
    const owner = await createUser(db);
    await asUser(db, owner, async (tx) => {
      const root = await make.task(tx, "Real task");
      await make.task(tx, "Real subtask", root);
      const p = await make.person(tx, "Real person");
      await make.relationship(tx, [p, "person"], [root, "task"]);
    });
    const before = await snapshot(db);
    await runIntegrity(db);
    expect(await snapshot(db)).toEqual(before);
  });

  it("reports a FAIL if deleting a relationship type in use unexpectedly succeeds", async () => {
    const db = await createTestDb();
    // Local simulation only: remove the protection so the delete goes through.
    await db.exec("alter table public.relationships drop constraint relationships_type_id_fkey");
    const message = await runIntegrity(db);
    expect(message).not.toMatch(/ 0 failed/);
    expect(message).toContain(
      "FAIL  Relationship type: custom type in use cannot be deleted — expected error 23503|23001 but the statement succeeded",
    );
    // Knock-on effect: once the type is gone, the next check on it fails too.
    expect(message).toContain("FAIL  Relationship type: direction of a type in use cannot change");
  });

  it("reports a FAIL when a rule is missing", async () => {
    const db = await createTestDb();
    await db.exec("alter table public.tasks disable trigger tasks_prevent_cycle");
    const message = await runIntegrity(db);
    expect(message).toMatch(/37 passed, 1 failed/);
    expect(message).toMatch(/FAIL {2}Task: cannot move under its own descendant \(cycle\)/);
  });
});

describe("11_verify_follow_ups_schema.sql", () => {
  it("reports 21 checks, all PASS, after both migrations", async () => {
    const rows = await verify(await createTestDb(), VERIFY_FOLLOW_UPS_SCHEMA);
    expect(rows).toHaveLength(21);
    expect(failures(rows)).toEqual([]);
  });

  it("on a database without the follow-up migration it reports FAIL rows instead of erroring", async () => {
    const rows = await verify(await createTestDb(migrationFiles().slice(0, 1)), VERIFY_FOLLOW_UPS_SCHEMA);
    expect(rows).toHaveLength(21);
    expect(failures(rows)).toContain("Table follow_ups exists");
    expect(rows.find((r) => r.check_name.startsWith("Original schema"))?.status).toBe("PASS");
  });

  it("detects disabled RLS, a missing policy, anon and TRUNCATE grants", async () => {
    const db = await createTestDb();
    await db.exec(`
      alter table public.follow_ups disable row level security;
      drop policy follow_ups_owner_all on public.follow_ups;
      grant select on public.follow_ups to anon;
      grant truncate on public.follow_ups to authenticated;
    `);
    expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([
      "Row Level Security enabled",
      "Exactly one policy: follow_ups_owner_all, ALL, role authenticated",
      "Policy limits reads and writes to owner_id = auth.uid()",
      "anon has NO privileges on follow_ups",
      "authenticated: no TRUNCATE / REFERENCES / TRIGGER (TRUNCATE bypasses RLS)",
    ]);
  });

  it("detects a unique-title index, a disabled trigger, a weakened rule and an unsafe function", async () => {
    const db = await createTestDb();
    await db.exec(`
      create unique index follow_ups_title_key on public.follow_ups (owner_id, lower(title));
      alter table public.follow_ups disable trigger follow_ups_manage_completion;
      alter table public.follow_ups drop constraint follow_ups_due_date_check;
      alter function public.create_follow_ups(jsonb) security definer;
      grant execute on function public.follow_ups_manage_completion() to authenticated;
    `);
    expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([
      "All 9 constraints present",
      "Indexes: owner, entry, meeting; no unique index besides the primary key",
      "Triggers: completion (before insert or update) and updated_at, both enabled",
      "Both functions exist, fixed search_path, SECURITY INVOKER",
      "follow_ups_manage_completion: no EXECUTE for PUBLIC, anon or authenticated",
      "No unexpected role may execute either function",
    ]);
  });

  describe("function EXECUTE privileges (explicit ACL inspection)", () => {
    const CREATE = "create_follow_ups: authenticated may execute; PUBLIC and anon may not";
    const TRIGGER = "follow_ups_manage_completion: no EXECUTE for PUBLIC, anon or authenticated";
    const UNEXPECTED = "No unexpected role may execute either function";
    const details = (rows: { check_name: string; details: string }[], name: string) =>
      rows.find((r) => r.check_name === name)?.details;

    it("reports who holds EXECUTE on a correctly migrated database", async () => {
      const rows = await verify(await createTestDb(), VERIFY_FOLLOW_UPS_SCHEMA);
      expect(details(rows, CREATE)).toBe("EXECUTE granted to: authenticated, postgres");
      expect(details(rows, TRIGGER)).toBe("EXECUTE granted to: postgres");
    });

    it("fails when EXECUTE on create_follow_ups is granted to PUBLIC", async () => {
      const db = await createTestDb();
      await db.exec("grant execute on function public.create_follow_ups(jsonb) to public");
      const rows = await verify(db, VERIFY_FOLLOW_UPS_SCHEMA);
      expect(failures(rows)).toEqual([CREATE, UNEXPECTED]);
      expect(details(rows, UNEXPECTED)).toBe("unexpected: create_follow_ups -> PUBLIC");
    });

    it("fails when EXECUTE on the trigger function is granted to PUBLIC", async () => {
      const db = await createTestDb();
      await db.exec("grant execute on function public.follow_ups_manage_completion() to public");
      expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([TRIGGER, UNEXPECTED]);
    });

    it("fails when anon may execute either function", async () => {
      const db = await createTestDb();
      await db.exec(`
        grant execute on function public.create_follow_ups(jsonb) to anon;
        grant execute on function public.follow_ups_manage_completion() to anon;
      `);
      expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([CREATE, TRIGGER, UNEXPECTED]);
    });

    it("fails when authenticated loses EXECUTE on create_follow_ups", async () => {
      const db = await createTestDb();
      await db.exec("revoke execute on function public.create_follow_ups(jsonb) from authenticated");
      expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([CREATE]);
    });

    it("treats a NULL ACL as PostgreSQL's default (EXECUTE for PUBLIC)", async () => {
      // As if the migration's revoke had never run: a fresh function has no ACL.
      const db = await createTestDb();
      await db.exec("update pg_catalog.pg_proc set proacl = null where proname = 'create_follow_ups'");
      const rows = await verify(db, VERIFY_FOLLOW_UPS_SCHEMA);
      expect(failures(rows)).toEqual([CREATE, UNEXPECTED]);
      expect(details(rows, CREATE)).toBe("EXECUTE granted to: PUBLIC, postgres");
    });

    it("fails when any other role is granted EXECUTE", async () => {
      const db = await createTestDb();
      await db.exec(`
        create role reporting nologin;
        grant execute on function public.create_follow_ups(jsonb) to reporting;
      `);
      const rows = await verify(db, VERIFY_FOLLOW_UPS_SCHEMA);
      expect(failures(rows)).toEqual([UNEXPECTED]);
      expect(details(rows, UNEXPECTED)).toBe("unexpected: create_follow_ups -> reporting");
    });

    it("accepts Supabase's administrative roles (granted by its default privileges)", async () => {
      const db = await createTestDb();
      await db.exec(`
        create role service_role nologin;
        grant execute on function public.create_follow_ups(jsonb), public.follow_ups_manage_completion() to service_role;
      `);
      expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([]);
    });
  });

  it("detects a meeting reference whose deletion would delete the follow-up", async () => {
    const db = await createTestDb();
    await db.exec(`
      alter table public.follow_ups drop constraint follow_ups_meeting_fkey;
      alter table public.follow_ups add constraint follow_ups_meeting_fkey
        foreign key (meeting_note_id, meeting_person_id, meeting_note_kind, owner_id)
        references public.notes (id, entity_id, kind, owner_id) on delete cascade;
    `);
    expect(failures(await verify(db, VERIFY_FOLLOW_UPS_SCHEMA))).toEqual([
      "Meeting: a meeting note of that person and owner; deletion clears only the reference",
    ]);
  });
});

describe("12_verify_follow_ups_integrity.sql", () => {
  it("reports 38 passed, 0 failed", async () => {
    const message = await runIntegrity(await createTestDb(), VERIFY_FOLLOW_UPS_INTEGRITY);
    expect(message).toMatch(/^VERIFICATION FINISHED: 38 passed, 0 failed\./);
    expect(message).not.toMatch(/FAIL/);
  });

  it("leaves no rows behind and does not touch existing data", async () => {
    const db = await createTestDb();
    const owner = await createUser(db);
    await asUser(db, owner, async (tx) => {
      const p = await make.person(tx, "Real person");
      await tx.query("insert into public.follow_ups (entity_id, entity_kind, title) values ($1, 'person', 'Real follow-up')", [p]);
    });
    const before = await snapshot(db);
    await runIntegrity(db, VERIFY_FOLLOW_UPS_INTEGRITY);
    expect(await snapshot(db)).toEqual(before);
  });

  it("reports a FAIL when a rule is missing", async () => {
    const db = await createTestDb();
    await db.exec("alter table public.follow_ups drop constraint follow_ups_due_date_check");
    const message = await runIntegrity(db, VERIFY_FOLLOW_UPS_INTEGRITY);
    expect(message).toMatch(/36 passed, 2 failed/);
    expect(message).toContain("FAIL  Due date: 1999-12-31 rejected — expected error 23514 but the statement succeeded");
  });

  it("does not report success when completion is not database-managed (stops at the consistency rule)", async () => {
    const db = await createTestDb();
    await db.exec("alter table public.follow_ups disable trigger follow_ups_manage_completion");
    const message = await runIntegrity(db, VERIFY_FOLLOW_UPS_INTEGRITY);
    expect(message).not.toMatch(/^VERIFICATION FINISHED/);
    expect(message).toContain("follow_ups_completion_check");
  });
});
