/**
 * Authentication and authorization on the server: Server Actions, the login
 * action and the proxy. Supabase is mocked; RLS itself is covered by the
 * database tests and the hosted verification (tests/hosted/rls.test.ts).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/actions/result";

vi.mock("server-only", () => ({}));

// --- Supabase server client (used by getSession and the auth actions) --------
const auth = { getClaims: vi.fn(), signInWithPassword: vi.fn(), signOut: vi.fn() };
const from = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth, from }) }));

// --- next/navigation redirect throws, like the real one ---------------------
class RedirectSignal extends Error {
  constructor(public to: string) { super(`redirect:${to}`); }
}
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new RedirectSignal(to); } }));

// --- @supabase/ssr for the proxy --------------------------------------------
const proxyAuth = { getClaims: vi.fn() };
let proxyCookieWriter: ((cookies: { name: string; value: string; options: object }[], headers: object) => void) | null = null;
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: { setAll: typeof proxyCookieWriter } }) => {
    proxyCookieWriter = opts.cookies.setAll;
    return { auth: proxyAuth };
  },
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";

const signedIn = () => auth.getClaims.mockResolvedValue({ data: { claims: { sub: "user-1", email: "me@example.invalid" } }, error: null });
const signedOut = () => auth.getClaims.mockResolvedValue({ data: null, error: new Error("no session") });

beforeEach(() => {
  vi.clearAllMocks();
  from.mockImplementation(() => {
    throw new Error("database must not be touched");
  });
});

describe("Server Actions verify the user first", () => {
  it("refuse signed-out calls without touching the database", async () => {
    signedOut();
    const entries = await import("@/app/actions/entries");
    const details = await import("@/app/actions/details");
    const results = await Promise.all([
      entries.createEntry("task", { name: "x" }),
      entries.updateEntry("company", "id", { name: "x" }),
      entries.deleteEntry("person", "id"),
      entries.deleteTaskKeepChildren("id"),
      entries.deleteTaskSubtree("id"),
      details.createNote({ entity_id: "id", entity_kind: "task" }),
      details.createRelationship({}),
      details.deleteRelationship("id"),
      details.createTag("x"),
      details.addTagToEntity({ id: "id", kind: "company" }, "tag"),
    ]);
    for (const result of results) {
      expect(result).toEqual({ ok: false, kind: "unauthorized", message: SESSION_EXPIRED_MESSAGE });
    }
    expect(from).not.toHaveBeenCalled();
  });

  it("reject an owner_id supplied by the browser (validation, before any query)", async () => {
    signedIn();
    const { createEntry, updateEntry } = await import("@/app/actions/entries");
    for (const kind of ["task", "company", "person"] as const) {
      const created = await createEntry(kind, { name: "x", owner_id: "someone-else" });
      expect(created).toMatchObject({ ok: false, kind: "validation", fieldErrors: { owner_id: "Unknown field" } });
      const updated = await updateEntry(kind, "id", { owner_id: "someone-else" });
      expect(updated).toMatchObject({ ok: false, kind: "validation" });
    }
    expect(from).not.toHaveBeenCalled();
  });

  it("run with the verified user's client when signed in", async () => {
    signedIn();
    const row = { id: "t1", name: "Task" };
    from.mockReturnValue({ insert: () => ({ select: () => ({ single: async () => ({ data: row, error: null }) }) }) });
    const { createEntry } = await import("@/app/actions/entries");
    expect(await createEntry("task", { name: "Task" })).toEqual({ ok: true, data: row });
    expect(from).toHaveBeenCalledWith("tasks");
  });

  it("turn database errors into friendly results", async () => {
    signedIn();
    from.mockReturnValue({
      delete: () => ({
        eq: () => ({
          select: async () => ({
            data: null,
            error: { code: "23503", message: 'update or delete on table "tasks" violates foreign key constraint "tasks_parent_fkey" on table "tasks"', details: "", hint: "" },
          }),
        }),
      }),
    });
    const { deleteEntry } = await import("@/app/actions/entries");
    expect(await deleteEntry("task", "t1")).toMatchObject({ ok: false, kind: "has_children" });
  });
});

describe("existing Server Actions with the shared failure kinds", () => {
  /** update(...).eq(...).select().single() and insert(...).select().single() resolving to `result`. */
  const chain = (result: object) => {
    const q: Record<string, unknown> = {};
    for (const m of ["insert", "update", "delete", "eq", "select"]) q[m] = () => q;
    q.single = async () => result;
    q.then = (resolve: (v: unknown) => void) => resolve(result);
    return q;
  };
  const ID = "00000000-0000-4000-8000-000000000001";

  it("a deadlock while editing an entry is retryable, with no field errors", async () => {
    signedIn();
    from.mockReturnValue(chain({ data: null, error: { code: "40P01", message: "deadlock detected", details: "", hint: "" }, status: 409 }));
    const { updateEntry } = await import("@/app/actions/entries");
    expect(await updateEntry("company", ID, { name: "Fernway Logistics" })).toEqual({
      ok: false, kind: "retryable", message: "The database was busy and the change was not applied. Please try again.",
    });
  });

  it("a lost response while creating a note is an unknown outcome that does not invite a blind repeat", async () => {
    signedIn();
    from.mockReturnValue(chain({ data: null, error: { code: "", message: "TypeError: fetch failed", details: "", hint: "" }, status: 0 }));
    const { createNote } = await import("@/app/actions/details");
    const result = await createNote({ entity_id: ID, entity_kind: "person", body: "Met at the design meetup" });
    expect(result).toMatchObject({ ok: false, kind: "unavailable" });
    expect((result as { message: string }).message).toMatch(/Reload the page to check before repeating it/);
  });

  it("a rejected token on delete offers sign-in again without claiming the session expired", async () => {
    signedIn();
    from.mockReturnValue(chain({ data: null, error: { code: "PGRST303", message: "JWT expired", details: "", hint: "" }, status: 401 }));
    const { deleteEntry } = await import("@/app/actions/entries");
    const result = await deleteEntry("person", ID);
    expect(result).toMatchObject({ ok: false, kind: "unauthorized" });
    expect((result as { message: string }).message).not.toBe(SESSION_EXPIRED_MESSAGE);
    expect((result as { message: string }).message).toMatch(/sign in again/);
  });
});

describe("sign in / sign out", () => {
  const form = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fd;
  };

  it("asks for both fields", async () => {
    const { signIn } = await import("@/app/actions/auth");
    expect(await signIn({ error: null, email: "" }, form({ email: "a@b.c" }))).toEqual({
      error: "Enter your email and password.", email: "a@b.c",
    });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "invalid_credentials", status: 400, message: "Invalid login credentials" }, "Incorrect email or password."],
    [{ code: "over_request_rate_limit", status: 429, message: "Request rate limit reached" }, /Too many sign-in attempts/],
    [{ code: undefined, status: 0, message: "fetch failed" }, /unavailable/],
  ])("maps %o to a clear message", async (error, expected) => {
    auth.signInWithPassword.mockResolvedValue({ data: {}, error });
    const { signIn } = await import("@/app/actions/auth");
    const state = await signIn({ error: null, email: "" }, form({ email: "me@example.invalid", password: "pw" }));
    expect(state.error).toMatch(expected);
    expect(state.email).toBe("me@example.invalid"); // keep the email, never the password
  });

  it("reports an unreachable auth service", async () => {
    auth.signInWithPassword.mockRejectedValue(new TypeError("fetch failed"));
    const { signIn } = await import("@/app/actions/auth");
    const state = await signIn({ error: null, email: "" }, form({ email: "me@example.invalid", password: "pw" }));
    expect(state.error).toMatch(/Could not reach/);
  });

  it("redirects to the requested page on success, but never off-site", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: { user: {} }, error: null });
    const { signIn } = await import("@/app/actions/auth");
    await expect(
      signIn({ error: null, email: "" }, form({ email: "e", password: "p", next: "/people?selected=1" })),
    ).rejects.toMatchObject({ to: "/people?selected=1" });
    await expect(
      signIn({ error: null, email: "" }, form({ email: "e", password: "p", next: "https://evil.example" })),
    ).rejects.toMatchObject({ to: "/dashboard" });
  });

  it("without a requested page, signing in leads to the dashboard; a valid deep link is kept", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: { user: {} }, error: null });
    const { signIn } = await import("@/app/actions/auth");
    await expect(signIn({ error: null, email: "" }, form({ email: "e", password: "p" }))).rejects.toMatchObject({ to: "/dashboard" });
    await expect(
      signIn({ error: null, email: "" }, form({ email: "e", password: "p", next: "/people?selected=x&note=y" })),
    ).rejects.toMatchObject({ to: "/people?selected=x&note=y" });
    await expect(
      signIn({ error: null, email: "" }, form({ email: "e", password: "p", next: "/tasks" })),
    ).rejects.toMatchObject({ to: "/tasks" });
    await expect(
      signIn({ error: null, email: "" }, form({ email: "e", password: "p", next: "/people/abc/prepare" })),
    ).rejects.toMatchObject({ to: "/people/abc/prepare" });
  });

  it("the root page sends signed-in users to the dashboard", async () => {
    const { default: Home } = await import("@/app/page");
    expect(() => Home()).toThrow(expect.objectContaining({ to: "/dashboard" }));
  });

  it("sign-out clears the session and goes to /login", async () => {
    auth.signOut.mockResolvedValue({ error: null });
    const { signOut } = await import("@/app/actions/auth");
    await expect(signOut()).rejects.toMatchObject({ to: "/login" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("protected pages redirect to /login without a session", async () => {
    signedOut();
    const { requireSession } = await import("@/lib/auth/session");
    await expect(requireSession()).rejects.toMatchObject({ to: "/login" });
  });
});

describe("proxy", () => {
  const request = (path: string) => new NextRequest(new URL(path, "http://localhost:3000"));

  it("redirects signed-out visitors to /login with a return path", async () => {
    proxyAuth.getClaims.mockResolvedValue({ data: null, error: null });
    const { updateSession } = await import("@/lib/supabase/proxy");
    const response = await updateSession(request("/companies?selected=abc"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fcompanies%3Fselected%3Dabc");
    const dashboard = await updateSession(request("/dashboard"));
    expect(dashboard.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fdashboard");
    const prepare = await updateSession(request("/people/abc/prepare"));
    expect(prepare.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fpeople%2Fabc%2Fprepare");
  });

  it("lets signed-in users through and keeps refreshed session cookies", async () => {
    proxyAuth.getClaims.mockImplementation(async () => {
      proxyCookieWriter?.([{ name: "sb-auth", value: "refreshed", options: { httpOnly: true } }], { "Cache-Control": "private, no-store" });
      return { data: { claims: { sub: "user-1" } }, error: null };
    });
    const { updateSession } = await import("@/lib/supabase/proxy");
    const response = await updateSession(request("/tasks"));
    expect(response.headers.get("location")).toBeNull();
    expect((await updateSession(request("/dashboard"))).headers.get("location")).toBeNull();
    expect(response.cookies.get("sb-auth")?.value).toBe("refreshed");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("does not redirect a signed-out Server Action call (the action reports \"signed out\")", async () => {
    proxyAuth.getClaims.mockResolvedValue({ data: null, error: null });
    const { updateSession } = await import("@/lib/supabase/proxy");
    const actionRequest = new NextRequest(new URL("/people?selected=abc", "http://localhost:3000"), {
      method: "POST",
      headers: { "next-action": "abc123" },
    });
    const response = await updateSession(actionRequest);
    expect(response.headers.get("location")).toBeNull();
    expect(response.status).toBe(200);
  });

  it("sends signed-in users away from /login", async () => {
    proxyAuth.getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } }, error: null });
    const { updateSession } = await import("@/lib/supabase/proxy");
    const response = await updateSession(request("/login"));
    expect(response.headers.get("location")).toBe("http://localhost:3000/dashboard");
  });
});
