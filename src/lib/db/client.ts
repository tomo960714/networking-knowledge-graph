import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { DataError, fromPostgrestError, validationError } from "./errors";
import type { ValidationResult } from "@/lib/validation/fields";

/** Typed Supabase client; works with both the browser and the server client. */
export type DbClient = SupabaseClient<Database>;

/** Returns data or throws a DataError. */
/** Shape of a supabase-js result; `status` is the HTTP status (0 = no response). */
type DbResult<T> = { data: T; error: PostgrestError | null; status?: number };

export function unwrap<T>(result: DbResult<T | null>): T {
  if (result.error) throw fromPostgrestError(result.error, result.status);
  if (result.data === null) throw new DataError("not_found", "The entry no longer exists.");
  return result.data;
}

/** Throws a DataError for query results without a payload. */
export function check(result: Omit<DbResult<unknown>, "data">): void {
  if (result.error) throw fromPostgrestError(result.error, result.status);
}

/**
 * For deletes that request the deleted rows back (`.delete().eq(...).select("id")`):
 * throws "not_found" when nothing was deleted. Without this, a delete that
 * matches no row (already deleted elsewhere, or hidden by RLS) reports success
 * and the app would show "Deleted" while the row may still exist.
 */
export function deleted(result: DbResult<unknown[] | null>): void {
  if (result.error) throw fromPostgrestError(result.error, result.status);
  if (!result.data || result.data.length === 0) {
    throw new DataError("not_found", "Nothing was deleted: it no longer exists or is not accessible. Reload the page.");
  }
}

/** Returns the validated value or throws a validation DataError. */
export function validated<T>(result: ValidationResult<T>): T {
  if (!result.ok) throw validationError(result.errors);
  return result.value;
}

/** Rows requested per page (Supabase's default "Max rows" is 1000). */
export const PAGE_SIZE = 1000;

type PageResult<T> = DbResult<T[] | null> & { count: number | null };

/**
 * Loads every row of a list query, page by page. PostgREST caps each response
 * (default 1000 rows), so a single request can silently miss rows.
 *
 * `page(from, to)` must build a fresh query with `{ count: "exact" }`, a
 * stable order that ends with a unique column, and `.range(from, to)`.
 * Pages advance by the rows actually received, so a lower server cap works
 * too. Any failed page throws; if the server reports more rows than could be
 * read, it throws instead of returning a partial list.
 */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<PageResult<T>>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const result = await page(rows.length, rows.length + PAGE_SIZE - 1);
    if (result.error) throw fromPostgrestError(result.error, result.status);
    const data = result.data ?? [];
    rows.push(...data);
    const total = result.count;
    if (total === null) {
      throw new DataError("unknown", "Could not load all records. Please reload the page.");
    }
    if (rows.length >= total) return rows;
    if (data.length === 0) {
      // The server reports more rows than it returns: never show a partial list.
      throw new DataError("unknown", "Could not load all records. Please reload the page.");
    }
  }
}
