import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { DbClient } from "@/lib/db/client";
import { LOGIN_PATH } from "./routing";

export type Session = { userId: string; email: string | null; db: DbClient };

/**
 * Verified session for this request, or null.
 * getClaims() validates the access token (signature and expiry); the cookie
 * contents alone are never trusted. Memoized per request.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  const db: DbClient = await createClient();
  const { data, error } = await db.auth.getClaims();
  const sub = data?.claims?.sub;
  if (error || typeof sub !== "string" || sub.length === 0) return null;
  const email = typeof data?.claims?.email === "string" ? data.claims.email : null;
  return { userId: sub, email, db };
});

/** For pages and layouts: the session, or a redirect to the login page. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect(LOGIN_PATH);
  return session;
}
