import "server-only";
import { getSession } from "@/lib/auth/session";
import type { DbClient } from "@/lib/db/client";
import { DataError, TOKEN_REJECTED_CODES } from "@/lib/db/errors";
import { SESSION_EXPIRED_MESSAGE, type ActionResult } from "./result";

/**
 * Wraps every Server Action:
 * 1. verifies the signed-in user (getClaims) before touching any data;
 * 2. runs `fn` with that user's Supabase client (RLS applies);
 * 3. converts errors into a serializable ActionResult.
 *
 * Owner ids are never accepted from the browser: the database sets owner_id
 * from the session, and the validators reject an `owner_id` field.
 */
export async function runAction<T>(fn: (db: DbClient, userId: string) => Promise<T>): Promise<ActionResult<T>> {
  const session = await getSession();
  if (!session) return { ok: false, kind: "unauthorized", message: SESSION_EXPIRED_MESSAGE };
  try {
    return { ok: true, data: await fn(session.db, session.userId) };
  } catch (error) {
    if (error instanceof DataError) {
      return {
        ok: false,
        kind: error.kind,
        // A rejected token keeps its own message: it is not proof that the
        // session expired (see TOKEN_REJECTED_CODES). Both offer sign-in again.
        message:
          error.kind === "unauthorized" && !TOKEN_REJECTED_CODES.has(error.code ?? "")
            ? SESSION_EXPIRED_MESSAGE
            : error.message,
        ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
      };
    }
    // Log the type only — never request data.
    console.error("Unexpected error in server action:", error instanceof Error ? error.name : typeof error);
    return { ok: false, kind: "unknown", message: "Something went wrong. Please try again." };
  }
}
