/**
 * PGlite test harness: an in-process PostgreSQL that runs the real migration
 * files from supabase/migrations.
 *
 * IMPORTANT: Supabase's `auth` schema, roles and auth.uid() are SIMULATED
 * here (see SUPABASE_AUTH_STUB). These tests prove the SQL logic (constraints,
 * triggers, policies) but not hosted Supabase Auth / API behavior, which is
 * verified separately against the hosted project.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

/** Minimal stand-in for what Supabase provides before our migrations run. */
const SUPABASE_AUTH_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;
  -- Mirrors Supabase: new public tables get ALL privileges by default.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;

  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    aud text,
    role text
  );

  -- Same lookup order as Supabase's auth.uid().
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid
  $$;
  grant execute on function auth.uid() to anon, authenticated;
`;

export type Db = PGlite;
export type Tx = Transaction;

export function migrationFiles(): { name: string; sql: string }[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), "utf8") }));
}

/** A database with the simulated Supabase setup but no migrations applied. */
export async function createStubDb(): Promise<Db> {
  const db = new PGlite();
  await db.exec(SUPABASE_AUTH_STUB);
  return db;
}

/** A database with the given migrations applied in order (default: all of them). */
export async function createTestDb(migrations = migrationFiles()): Promise<Db> {
  const db = await createStubDb();
  for (const { sql } of migrations) {
    await db.exec(sql);
  }
  return db;
}

/** Creates an auth user (as the superuser) and returns its id. */
export async function createUser(db: Db): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into auth.users default values returning id",
  );
  return rows[0].id;
}

/**
 * Runs `fn` in a transaction as the `authenticated` role with the given user,
 * like a request carrying that user's JWT. Pass null to act as `anon`.
 * Commits on success, rolls back if `fn` throws.
 */
export function asUser<T>(
  db: Db,
  userId: string | null,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    if (userId === null) {
      await tx.exec("set local role anon");
    } else {
      await tx.exec("set local role authenticated");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
    }
    return fn(tx);
  });
}

/** Runs a query and returns its rows. */
export async function rows<T = Record<string, unknown>>(
  tx: Tx | Db,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await tx.query<T>(sql, params)).rows;
}

/** Runs a query expected to return exactly one row. */
export async function one<T = Record<string, unknown>>(
  tx: Tx | Db,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  const result = await rows<T>(tx, sql, params);
  if (result.length !== 1) throw new Error(`Expected 1 row, got ${result.length}`);
  return result[0];
}

/** Shorthand creators used across tests (run inside asUser). */
export const make = {
  task: (tx: Tx, name: string, parentId: string | null = null) =>
    one<{ id: string }>(
      tx,
      "insert into public.tasks (name, parent_id) values ($1, $2) returning id",
      [name, parentId],
    ).then((r) => r.id),
  company: (tx: Tx, name: string) =>
    one<{ id: string }>(tx, "insert into public.companies (name) values ($1) returning id", [
      name,
    ]).then((r) => r.id),
  person: (tx: Tx, name: string) =>
    one<{ id: string }>(tx, "insert into public.people (name) values ($1) returning id", [
      name,
    ]).then((r) => r.id),
  meetingNote: (tx: Tx, personId: string) =>
    one<{ id: string }>(
      tx,
      `insert into public.notes (entity_id, entity_kind, kind, topics)
       values ($1, 'person', 'meeting', 'Intro') returning id`,
      [personId],
    ).then((r) => r.id),
  relationship: (
    tx: Tx,
    source: [string, string],
    target: [string, string],
    label = "Related",
  ) =>
    one<{ id: string }>(
      tx,
      `insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label)
       values ($1, $2, $3, $4, $5) returning id`,
      [source[0], source[1], target[0], target[1], label],
    ).then((r) => r.id),
};

export async function builtinTypeId(tx: Tx, key: string): Promise<string> {
  return (await one<{ id: string }>(tx, "select id from public.relationship_types where key = $1", [key])).id;
}
