/**
 * Pure routing rules for authentication (used by src/proxy.ts and the login
 * action). Kept free of Next.js imports so they can be unit tested.
 */

export const LOGIN_PATH = "/login";
/** Where signing in leads when no valid return path was requested: the dashboard. */
export const DEFAULT_AFTER_LOGIN = "/dashboard";

/** Paths reachable without a session. */
export function isPublicPath(pathname: string): boolean {
  return pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`);
}

/**
 * Only allow redirects back into this app: a single leading "/" path,
 * never "//host", "/\host" or an absolute URL, and never back to /login.
 */
export function safeNextPath(next: unknown): string {
  if (typeof next !== "string" || next.length === 0 || next.length > 2048) return DEFAULT_AFTER_LOGIN;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return DEFAULT_AFTER_LOGIN;
  if (/[\u0000-\u001f]/.test(next)) return DEFAULT_AFTER_LOGIN;
  try {
    const url = new URL(next, "http://app.invalid");
    if (url.origin !== "http://app.invalid") return DEFAULT_AFTER_LOGIN;
    if (isPublicPath(url.pathname)) return DEFAULT_AFTER_LOGIN;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return DEFAULT_AFTER_LOGIN;
  }
}

export type RouteDecision = { type: "continue" } | { type: "redirect"; to: string };

/**
 * What the proxy should do with a request.
 *
 * `serverAction`: the request calls a Server Action (`next-action` header).
 * A signed-out action call is NOT redirected: the redirect would reach the
 * browser as an unreadable response and look like a network failure ("Offline").
 * Instead it continues to the action, whose `runAction()` verifies the user and
 * returns a proper "unauthorized" result (so the UI can offer "Sign in again").
 */
export function decideRoute(input: {
  pathname: string;
  search: string;
  authenticated: boolean;
  serverAction?: boolean;
}): RouteDecision {
  const { pathname, search, authenticated, serverAction = false } = input;
  if (isPublicPath(pathname)) {
    return authenticated && !serverAction ? { type: "redirect", to: DEFAULT_AFTER_LOGIN } : { type: "continue" };
  }
  if (!authenticated && serverAction) return { type: "continue" };
  if (!authenticated) {
    const next = `${pathname}${search}`;
    const query = next === "/" ? "" : `?next=${encodeURIComponent(next)}`;
    return { type: "redirect", to: `${LOGIN_PATH}${query}` };
  }
  return { type: "continue" };
}
