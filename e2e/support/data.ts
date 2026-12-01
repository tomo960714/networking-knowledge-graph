/**
 * Direct Data API access to the TEST project as the test account (publishable
 * key + password sign-in; no secret keys). Used to register the ids of
 * records the tests create, to delete exactly those ids afterwards, and to
 * verify the cleanup. Never prints credentials or tokens.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadE2EEnv } from "./env";

export type EntryTable = "tasks" | "companies" | "people";
export const TABLE_OF = { task: "tasks", company: "companies", person: "people" } as const;

/** Prefix of every name a test creates: `E2E-<run id> …`. */
export const E2E_PREFIX = "E2E-";

export async function signedInClient(): Promise<SupabaseClient> {
  const env = loadE2EEnv();
  const db = createClient(env.supabaseUrl, env.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await db.auth.signInWithPassword({ email: env.email, password: env.password });
  if (error || !data.user) throw new Error(`E2E: the test account could not sign in to the test project (${error?.code ?? "no user"}).`);
  if (data.user.email?.toLowerCase() !== env.email.toLowerCase()) throw new Error("E2E: signed-in account does not match E2E_EMAIL.");
  return db;
}

type Tracked = { table: EntryTable | "tags"; id: string; label: string };

/**
 * Records created during a run. Cleanup deletes ONLY these ids (one request
 * each, children before parents) and then verifies that nothing with this
 * run's id remains. It never widens the deletion; problems are reported.
 */
export class Tracker {
  readonly runId: string;
  private readonly items: Tracked[] = [];

  constructor(readonly db: SupabaseClient) {
    this.runId = `${E2E_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  }

  /** A unique name for this run, e.g. "E2E-lx3k9 Jane". */
  name(label: string): string {
    return `${this.runId} ${label}`;
  }

  track(table: EntryTable | "tags", id: string, label: string): string {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`E2E: not an id for ${label}`);
    if (!this.items.some((t) => t.id === id)) this.items.push({ table, id, label });
    return id;
  }

  /** Looks up a record this run created by its exact (run-specific) name, and tracks it. */
  async trackByName(table: EntryTable | "tags", name: string): Promise<string> {
    if (!name.startsWith(this.runId)) throw new Error("E2E: only names of this run can be tracked by name");
    const { data, error } = await this.db.from(table).select("id").eq("name", name);
    if (error) throw new Error(`E2E: lookup failed for "${name}" (${error.code})`);
    if (!data || data.length !== 1) throw new Error(`E2E: expected exactly one ${table} row named "${name}", found ${data?.length ?? 0}`);
    return this.track(table, data[0].id as string, name);
  }

  /** Inserts entries directly (as the test account) and tracks every returned id. */
  async insertEntries(table: EntryTable, rows: Record<string, unknown>[]): Promise<{ id: string; name: string }[]> {
    const out: { id: string; name: string }[] = [];
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200).map((r) => ({ ...r, name: this.name(String(r.name)) }));
      const { data, error } = await this.db.from(table).insert(chunk, { defaultToNull: false }).select("id, name");
      if (error) throw new Error(`E2E: inserting ${table} failed (${error.code})`);
      for (const row of data ?? []) out.push({ id: this.track(table, row.id as string, row.name as string), name: row.name as string });
    }
    return out;
  }

  /** Inserts relationships or notes between tracked entries (removed with them by cascade). */
  async insertDependent(table: "relationships" | "notes", rows: Record<string, unknown>[]): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < rows.length; i += 500) {
      // defaultToNull: false — in a bulk insert, keys missing from some rows get the
      // column default instead of NULL (e.g. note_date on plain notes).
      const { data, error } = await this.db.from(table).insert(rows.slice(i, i + 500), { defaultToNull: false }).select("id");
      if (error) throw new Error(`E2E: inserting ${table} failed (${error.code})`);
      ids.push(...(data ?? []).map((r) => r.id as string));
    }
    return ids;
  }

  /** Built-in relationship type id by key. */
  async typeId(key: string): Promise<string> {
    const { data, error } = await this.db.from("relationship_types").select("id").eq("key", key).single();
    if (error || !data) throw new Error(`E2E: relationship type ${key} not found`);
    return data.id as string;
  }

  /**
   * Deletes the tracked ids — and only those — newest first (so subtasks go
   * before their parents), in batches of explicitly listed ids per table.
   * Deleting an entry also removes its own notes, relationships and position
   * (database cascade). Then verifies, read-only, that the tracked ids are gone
   * and that nothing named with this run's id remains.
   */
  async cleanup(): Promise<void> {
    const problems: string[] = [];
    const batches: Tracked[][] = [];
    for (const item of [...this.items].reverse()) {
      const last = batches.at(-1);
      if (last && last[0].table === item.table && last.length < 100) last.push(item);
      else batches.push([item]);
    }
    for (const batch of batches) {
      const ids = batch.map((b) => b.id);
      const { error } = await this.db.from(batch[0].table).delete().in("id", ids);
      if (error) problems.push(`delete ${batch[0].table} (${ids.length} ids, e.g. ${ids[0]}): ${error.code}`);
    }
    for (const batch of batches) {
      const { data, error } = await this.db.from(batch[0].table).select("id").in("id", batch.map((b) => b.id));
      if (error) problems.push(`verify ${batch[0].table}: ${error.code}`);
      for (const row of data ?? []) {
        const item = batch.find((b) => b.id === row.id);
        problems.push(`still present: ${batch[0].table} ${row.id} (${item?.label ?? "?"})`);
      }
    }
    for (const table of ["tasks", "companies", "people", "tags"] as const) {
      const { data, error } = await this.db.from(table).select("id, name").like("name", `${this.runId}%`);
      if (error) problems.push(`verify ${table} by run id: ${error.code}`);
      for (const row of data ?? []) problems.push(`untracked leftover: ${table} ${row.id} (${row.name})`);
    }
    if (problems.length > 0) {
      throw new Error(`CLEANUP INCOMPLETE for ${this.runId} — nothing else was deleted:\n- ${problems.join("\n- ")}`);
    }
    console.log(`CLEANUP COMPLETE ${this.runId}: ${this.items.length} tracked record(s) removed.`);
  }
}
