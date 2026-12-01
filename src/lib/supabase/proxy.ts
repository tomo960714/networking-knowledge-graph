import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { decideRoute } from "@/lib/auth/routing";
import { readSupabaseEnv } from "@/lib/env";

/**
 * Refreshes the Supabase session cookie on every request and redirects
 * signed-out visitors to /login (except Server Action calls, which answer
 * "signed out" themselves). This is an optimistic check only; pages,
 * Server Actions and RLS enforce access independently.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const env = readSupabaseEnv();
  if (!env.ok) {
    return new NextResponse("Supabase is not configured. See .env.example.", { status: 500 });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(env.env.url, env.env.publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers ?? {})) response.headers.set(key, value);
      },
    },
  });

  // Validates and, if needed, refreshes the session. Do not run code between
  // client creation and this call.
  const { data } = await supabase.auth.getClaims();
  const authenticated = typeof data?.claims?.sub === "string";

  const decision = decideRoute({
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    authenticated,
    // Server Actions verify the user themselves (runAction) and report "signed out".
    serverAction: request.headers.has("next-action"),
  });
  if (decision.type === "redirect") {
    const redirect = NextResponse.redirect(new URL(decision.to, request.url));
    // Keep any refreshed/cleared auth cookies on the redirect.
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }
  return response;
}
