/**
 * Safety properties of the migration files and their read-only pre-checks.
 *
 * Every migration in supabase/migrations must have its own pre-check (listed
 * in PRECHECKS) and is checked on its own: one transaction, the pre-check
 * lists exactly the objects it creates, and a failure part-way leaves nothing
 * behind. Later migrations are additionally applied on top of a database with
 * real data and must not change any existing object or row.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asUser, createStubDb, createTestDb, createUser, make, migrationFiles, rows, type Db } from "./helpers";

const verification = (name: string) => readFileSync(join(process.cwd(), "supabase", "verification", name), "utf8");

/** Migration file → its read-only pre-check. A new migration without an entry fails the first test. */
const PRECHECKS: Record<string, string> = {
  "20261128120000_initial_schema.sql": "00_precheck.sql",
  "20261130120000_follow_ups.sql": "10_precheck_follow_ups.sql",
};

const MIGRATIONS = migrationFiles();
const [INITIAL, FOLLOW_UPS] = MIGRATIONS;
const PRECHECK_SQL = verification(PRECHECKS[INITIAL.name]);
const FOLLOW_UPS_PRECHECK_SQL = verification(PRECHECKS[FOLLOW_UPS.name]);

/** Names the migration creates explicitly, grouped like the pre-check. */
function namedObjects(sql: string): string[] {
  const grab = (re: RegExp, type: string) =>
    [...sql.matchAll(re)].map((m) => `${type}:${m[1]}`);
  return [
    ...grab(/^create table public\.(\w+)/gim, "table"),
    ...grab(/^create type public\.(\w+)/gim, "type"),
    ...grab(/^create (?:unique )?index (\w+)/gim, "index"),
    ...grab(/constraint (\w+) (?:unique|primary key)/gim, "index"),
    ...grab(/^create function public\.(\w+)/gim, "function"),
  ].sort();
}

/** Names listed in a pre-check's `planned` VALUES list. */
function precheckObjects(sql: string): string[] {
  const planned = sql.match(/with planned \(object_type, name\) as \(\s*values([\s\S]*?)\n\)/i);
  if (!planned) throw new Error("planned list not found in pre-check");
  return [...planned[1].matchAll(/\('(table|type|index|function)', '(\w+)'\)/g)]
    .map((m) => `${m[1]}:${m[2]}`)
    .sort();
}

/** Runs a pre-check; returns its result sets in order. */
async function runPrecheck(db: Db, sql: string) {
  const results = await db.exec(sql);
  return {
    version: results[0].rows[0] as { postgres_15_or_newer: boolean },
    collisions: results[1].rows as { object_type: string; name: string; existing_kind: string }[],
    prerequisites: results[2].rows[0] as Record<string, boolean>,
    extra: results.slice(3).map((r) => r.rows),
  };
}

/** Top-level statements (comments and $$ function bodies removed), whitespace collapsed. */
function topLevelStatements(sql: string): string[] {
  return sql
    .replace(/\$\$[\s\S]*?\$\$/g, "$$BODY$$")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
}

describe("every migration", () => {
  it("has a pre-check", () => {
    expect(MIGRATIONS.map((m) => m.name)).toEqual(Object.keys(PRECHECKS));
  });

  it.each(MIGRATIONS.map((m) => [m.name, m.sql]))("%s is wrapped in exactly one BEGIN … COMMIT", (_name, sql) => {
    const statements = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    const control = [...statements.matchAll(/^\s*(begin|commit|rollback|savepoint|end transaction)\s*;/gim)]
      .map((m) => m[1].toLowerCase());
    expect(control).toEqual(["begin", "commit"]);
    expect(statements.trim().toLowerCase().startsWith("begin;")).toBe(true);
    expect(statements.trim().toLowerCase().endsWith("commit;")).toBe(true);
  });

  it.each(MIGRATIONS.map((m) => [m.name, m.sql]))("%s: its pre-check lists exactly the objects it names", (name, sql) => {
    expect(precheckObjects(verification(PRECHECKS[name]))).toEqual(namedObjects(sql));
  });
});

describe("initial migration", () => {
  it("leaves nothing behind when it fails part-way", async () => {
    const db = await createStubDb();
    // A pre-existing object whose name collides with one created late in the migration.
    await db.exec("create table public.unrelated (id int); create index node_positions_owner_id_idx on public.unrelated (id);");

    await expect(db.exec(INITIAL.sql)).rejects.toMatchObject({ code: "42P07" }); // duplicate_table
    await db.exec("rollback"); // what the SQL Editor does when a script errors

    const created = await rows(
      db,
      `select relname from pg_class where relnamespace = 'public'::regnamespace and relname <> 'unrelated'
         and relname <> 'node_positions_owner_id_idx'
       union all select typname from pg_type where typnamespace = 'public'::regnamespace and typname = 'entity_kind'
       union all select proname from pg_proc where pronamespace = 'public'::regnamespace`,
    );
    expect(created).toEqual([]);
    // The pre-existing table is untouched.
    expect(await rows(db, "select * from public.unrelated")).toEqual([]);
  });
});

describe("initial pre-check (00_precheck.sql)", () => {
  it("reports nothing and passes prerequisites on a fresh Supabase-like database", async () => {
    const result = await runPrecheck(await createStubDb(), PRECHECK_SQL);
    expect(result.version.postgres_15_or_newer).toBe(true);
    expect(result.collisions).toEqual([]);
    expect(Object.values(result.prerequisites)).toEqual([true, true, true]);
  });

  it("detects a colliding index name", async () => {
    const db = await createStubDb();
    await db.exec("create table public.unrelated (id int); create index tasks_parent_id_idx on public.unrelated (id);");
    const { collisions } = await runPrecheck(db, PRECHECK_SQL);
    expect(collisions).toEqual([{ object_type: "index", name: "tasks_parent_id_idx", existing_kind: "i" }]);
  });

  it("detects every planned object once the migration has been applied", async () => {
    const { collisions } = await runPrecheck(await createTestDb([INITIAL]), PRECHECK_SQL);
    expect(collisions.map((c) => `${c.object_type}:${c.name}`).sort()).toEqual(
      precheckObjects(PRECHECK_SQL),
    );
  });
});

// --- Follow-up migration -----------------------------------------------------

/** A database at the state before the follow-up migration, with real data of two users. */
async function productionLikeDb(): Promise<Db> {
  const db = await createTestDb([INITIAL]);
  for (const name of ["Alice", "Bob"]) {
    const user = await createUser(db);
    await asUser(db, user, async (tx) => {
      const root = await make.task(tx, `${name} task`);
      await make.task(tx, `${name} subtask`, root);
      const company = await make.company(tx, `${name} company`);
      const person = await make.person(tx, `${name} contact`);
      const meeting = await make.meetingNote(tx, person);
      await tx.query("insert into public.notes (entity_id, entity_kind, body) values ($1, 'company', 'note')", [company]);
      await tx.query(
        `insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label, source_note_id)
         values ($1, 'person', $2, 'company', 'Works there', $3)`,
        [person, company, meeting],
      );
      const tag = (await rows<{ id: string }>(tx, "insert into public.tags (name) values ('Tag') returning id"))[0].id;
      await tx.query("insert into public.entity_tags (entity_id, entity_kind, tag_id) values ($1, 'person', $2)", [person, tag]);
      await tx.query("insert into public.node_positions (entity_id, entity_kind, x, y) values ($1, 'task', 1, 2)", [root]);
      await tx.query("insert into public.relationship_types (name) values ($1)", [`${name} type`]);
    });
  }
  return db;
}

/**
 * Every existing object definition and row, excluding the new table and its
 * own objects. Internal foreign-key triggers that Postgres adds to referenced
 * tables (entities, notes) are excluded: they enforce the new keys and are not
 * part of the existing tables' behaviour.
 */
async function existingState(db: Db) {
  const NEW_FUNCTIONS = "('follow_ups_manage_completion', 'create_follow_ups')";
  const q = (sql: string) => rows(db, sql);
  const tables = (await q(
    "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'follow_ups' order by 1",
  )).map((r) => r.relname as string);
  const data: Record<string, unknown> = {};
  for (const t of tables) data[t] = await q(`select to_jsonb(x)::text as row from public.${t} x order by 1`);
  data["auth.users"] = await q("select to_jsonb(x)::text as row from auth.users x order by 1");
  return {
    tables,
    data,
    columns: await q(`select c.relname, a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
                       pg_get_expr(d.adbin, d.adrelid) as def
                     from pg_attribute a join pg_class c on c.oid = a.attrelid
                     left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname <> 'follow_ups'
                       and a.attnum > 0 and not a.attisdropped order by 1, 2`),
    constraints: await q(`select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def from pg_constraint
                          where connamespace = 'public'::regnamespace and conrelid::regclass::text <> 'follow_ups' order by 1, 2`),
    indexes: await q(`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename <> 'follow_ups' order by 1`),
    policies: await q(`select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies
                       where schemaname = 'public' and tablename <> 'follow_ups' order by 1, 2`),
    triggers: await q(`select tgrelid::regclass::text as tbl, tgname, tgenabled, pg_get_triggerdef(oid) as def from pg_trigger
                       where not tgisinternal and tgrelid::regclass::text <> 'follow_ups' order by 1, 2`),
    tableFlags: await q(`select relname, relrowsecurity, relforcerowsecurity, relacl::text from pg_class
                         where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'follow_ups' order by 1`),
    functions: await q(`select proname, pg_get_functiondef(oid) as def, proacl::text, prosecdef from pg_proc
                        where pronamespace = 'public'::regnamespace and proname not in ${NEW_FUNCTIONS} order by 1`),
    types: await q(`select t.typname, array_agg(e.enumlabel order by e.enumsortorder)::text as labels
                    from pg_type t join pg_enum e on e.enumtypid = t.oid
                    where t.typnamespace = 'public'::regnamespace group by 1 order by 1`),
  };
}

describe("follow-up migration (20261130120000_follow_ups.sql)", () => {
  it("contains only statements that create or secure the new objects", () => {
    const allowed = [
      /^begin$/,
      /^commit$/,
      /^create table public\.follow_ups \(/,
      /^create index follow_ups_\w+ on public\.follow_ups \(\w+\)$/,
      /^create function public\.(follow_ups_manage_completion\(\)|create_follow_ups\(p_items jsonb\)) /,
      /^create trigger follow_ups_\w+ before (insert or update|update) on public\.follow_ups for each row execute function public\.(follow_ups_manage_completion|set_updated_at)\(\)$/,
      /^alter table public\.follow_ups enable row level security$/,
      /^create policy follow_ups_owner_all on public\.follow_ups /,
      /^revoke all on table public\.follow_ups from anon, authenticated$/,
      /^grant select, insert, update, delete on table public\.follow_ups to authenticated$/,
      /^revoke execute on function public\.follow_ups_manage_completion\(\), public\.create_follow_ups\(jsonb\) from public, anon, authenticated$/,
      /^grant execute on function public\.create_follow_ups\(jsonb\) to authenticated$/,
    ];
    const statements = topLevelStatements(FOLLOW_UPS.sql);
    expect(statements.filter((s) => !allowed.some((re) => re.test(s)))).toEqual([]);
    expect(statements.length).toBe(16);
    // No unique-title rule, no destructive statements anywhere (function bodies included).
    expect(FOLLOW_UPS.sql).not.toMatch(/create unique index/i);
    expect(FOLLOW_UPS.sql).not.toMatch(/^\s*(drop|truncate|alter (type|function|policy)|delete from|update public\.)/im);
  });

  it("applies after the initial migration without changing any existing object or row", async () => {
    const db = await productionLikeDb();
    const before = await existingState(db);
    expect(Object.values(before.data).flat().length).toBeGreaterThan(20);
    await db.exec(FOLLOW_UPS.sql);
    expect(await existingState(db)).toEqual(before);
    expect(await rows(db, "select * from public.follow_ups")).toEqual([]);
  });

  it.each([
    ["a column default", "alter table public.notes alter column note_date set default '2000-01-01'"],
    ["a policy", "drop policy tags_owner_all on public.tags"],
    ["a row", "update public.tasks set name = 'changed' where name = 'Alice task'"],
    ["a function", "create or replace function public.set_updated_at() returns trigger language plpgsql set search_path = '' as $$ begin return new; end; $$"],
    ["a privilege", "grant select on public.people to anon"],
  ])("(the comparison above is not vacuous: it detects a change to %s)", async (_what, change) => {
    const db = await productionLikeDb();
    const before = await existingState(db);
    await db.exec(change);
    expect(await existingState(db)).not.toEqual(before);
  });

  it("existing data can be used with follow-ups right away (references to pre-existing entries and meetings)", async () => {
    const db = await productionLikeDb();
    await db.exec(FOLLOW_UPS.sql);
    const owner = (await rows<{ owner_id: string }>(db, "select owner_id from public.people limit 1"))[0].owner_id;
    await asUser(db, owner, async (tx) => {
      const [m] = await rows<{ id: string; entity_id: string }>(tx, "select id, entity_id from public.notes where kind = 'meeting'");
      await tx.query(
        "insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id, meeting_person_id) values ($1, 'person', 'x', $2, $1)",
        [m.entity_id, m.id],
      );
    });
    expect(await rows(db, "select count(*)::int as n from public.follow_ups")).toEqual([{ n: 1 }]);
  });

  it("leaves nothing behind and changes no existing data when it fails part-way", async () => {
    const db = await productionLikeDb();
    const before = await existingState(db);
    // Collides with the last index the migration creates (after the table and two indexes).
    await db.exec("create table public.unrelated (id int); create index follow_ups_meeting_note_id_idx on public.unrelated (id);");

    await expect(db.exec(FOLLOW_UPS.sql)).rejects.toMatchObject({ code: "42P07" });
    await db.exec("rollback");

    expect(await rows(db, "select to_regclass('public.follow_ups') as t")).toEqual([{ t: null }]);
    expect(await rows(db, `select proname from pg_proc where pronamespace = 'public'::regnamespace
                           and proname in ('follow_ups_manage_completion', 'create_follow_ups')`)).toEqual([]);
    await db.exec("drop table public.unrelated");
    expect(await existingState(db)).toEqual(before);
  });

  it("the initial migration still works on its own", async () => {
    const db = await createTestDb([INITIAL]);
    expect(await rows(db, "select to_regclass('public.follow_ups') as t")).toEqual([{ t: null }]);
    const user = await createUser(db);
    await asUser(db, user, (tx) => make.task(tx, "Works"));
  });
});

describe("follow-up pre-check (10_precheck_follow_ups.sql)", () => {
  it("on the current production state: no collisions, all prerequisites true, row counts reported", async () => {
    const db = await productionLikeDb();
    const result = await runPrecheck(db, FOLLOW_UPS_PRECHECK_SQL);
    expect(result.version.postgres_15_or_newer).toBe(true);
    expect(result.collisions).toEqual([]);
    expect(result.prerequisites).toEqual({
      has_anon_role: true, has_authenticated_role: true, has_auth_uid: true, has_initial_tables: true,
      has_entities_key: true, has_notes_meeting_key: true, has_entity_kind_type: true, has_note_kind_type: true,
      has_set_updated_at: true,
    });
    expect(result.extra[0][0]).toMatchObject({ tasks: 4, companies: 2, people: 2, notes: 4, relationships: 2, entities: 8 });
  });

  it("is read-only: running it changes no object or row", async () => {
    const db = await productionLikeDb();
    const before = await existingState(db);
    await runPrecheck(db, FOLLOW_UPS_PRECHECK_SQL);
    expect(await existingState(db)).toEqual(before);
    expect(topLevelStatements(FOLLOW_UPS_PRECHECK_SQL).every((s) => s.startsWith("select") || s.startsWith("with"))).toBe(true);
  });

  it("flags a missing prerequisite (the notes meeting key)", async () => {
    const db = await createTestDb([INITIAL]);
    await db.exec("alter table public.notes drop constraint notes_id_entity_kind_owner_key cascade");
    const { prerequisites } = await runPrecheck(db, FOLLOW_UPS_PRECHECK_SQL);
    expect(prerequisites.has_notes_meeting_key).toBe(false);
  });

  it("detects a colliding function name", async () => {
    const db = await createTestDb([INITIAL]);
    await db.exec("create function public.create_follow_ups() returns int language sql as 'select 1'");
    const { collisions } = await runPrecheck(db, FOLLOW_UPS_PRECHECK_SQL);
    expect(collisions).toEqual([{ object_type: "function", name: "create_follow_ups", existing_kind: "function" }]);
  });

  it("detects every planned object once the migration has been applied", async () => {
    const { collisions } = await runPrecheck(await createTestDb(), FOLLOW_UPS_PRECHECK_SQL);
    expect(collisions.map((c) => `${c.object_type}:${c.name}`).sort()).toEqual(precheckObjects(FOLLOW_UPS_PRECHECK_SQL));
  });
});
