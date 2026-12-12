/**
 * Password change on the server: the Server Action (account from the
 * verified session, validation before any request, the exact Auth call,
 * every outcome) and the protected /account page. Supabase is mocked; the
 * hosted check that Auth itself enforces the current password is a manual
 * procedure (docs/DEPLOYMENT.md). All values are synthetic.
 */
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError, AuthUnknownError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangePasswordState } from "@/app/actions/account";
import { decideRoute } from "@/lib/auth/routing";
import { CHANGED_MESSAGE, CHANGED_OTHERS_UNCONFIRMED_MESSAGE, MESSAGES } from "@/lib/auth/password";

vi.mock("server-only", () => ({}));
const auth = { getClaims: vi.fn(), updateUser: vi.fn(), signOut: vi.fn(), signInWithPassword: vi.fn() };
const from = vi.fn(() => {
  throw new Error("database must not be touched");
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth, from }) }));
class RedirectSignal extends Error {
  constructor(public to: string) { super(`redirect:${to}`); }
}
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new RedirectSignal(to); } }));

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";

const { changePassword } = await import("@/app/actions/account");

const OLD = "Synthetic-Old-Value-1";
const NEW = "Synthetic-New-Value-2";
const IDLE: ChangePasswordState = { status: "idle" };

const signedIn = () => auth.getClaims.mockResolvedValue({ data: { claims: { sub: "user-self", email: "self@example.invalid" } }, error: null });
const signedOut = () => auth.getClaims.mockResolvedValue({ data: null, error: new Error("no session") });
const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.append(k, v);
  return fd;
};
const valid = (extra: Record<string, string> = {}) => form({ current_password: OLD, new_password: NEW, confirm_password: NEW, ...extra });
const updated = () => auth.updateUser.mockResolvedValue({ data: { user: { id: "user-self" } }, error: null });
const revoked = () => auth.signOut.mockResolvedValue({ error: null });

let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  // Nothing of a password ever reaches a log.
  const logged = JSON.stringify(consoleSpies.flatMap((s) => s.mock.calls));
  for (const secret of [OLD, NEW]) expect(logged).not.toContain(secret);
  vi.restoreAllMocks();
});

const noSecrets = (result: unknown) => {
  const text = JSON.stringify(result);
  for (const secret of [OLD, NEW, "Synthetic"]) expect(text).not.toContain(secret);
};

describe("changePassword: authentication and account target", () => {
  it("refuses a signed-out request without calling Auth", async () => {
    signedOut();
    const result = await changePassword(IDLE, valid());
    expect(result).toEqual({ status: "signed_out", message: MESSAGES.signedOut });
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("changes only the session's own account: form fields naming another account are ignored", async () => {
    signedIn();
    updated();
    revoked();
    await changePassword(IDLE, valid({ email: "victim@example.invalid", user_id: "user-other", id: "user-other", username: "victim@example.invalid" }));
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    // Exactly these two attributes: no email, id or anything else from the form.
    expect(auth.updateUser.mock.calls[0]).toEqual([{ password: NEW, current_password: OLD }]);
    expect(auth.getClaims).toHaveBeenCalled(); // verified session first
    expect(from).not.toHaveBeenCalled();
  });

  it("passes the passwords exactly as typed (no trimming or normalization)", async () => {
    signedIn();
    updated();
    revoked();
    const spaced = `  ${NEW}  `;
    const decomposed = "Café-Synthetic-9"; // combining accent kept as typed
    await changePassword(IDLE, form({ current_password: ` ${OLD}`, new_password: spaced, confirm_password: spaced }));
    await changePassword(IDLE, form({ current_password: OLD, new_password: decomposed, confirm_password: decomposed }));
    expect(auth.updateUser.mock.calls[0][0]).toEqual({ password: spaced, current_password: ` ${OLD}` });
    expect(auth.updateUser.mock.calls[1][0]).toEqual({ password: decomposed, current_password: OLD });
  });
});

describe("changePassword: validation before any request", () => {
  beforeEach(() => signedIn());

  it.each([
    ["missing fields", {}, ["current_password", "new_password", "confirm_password"]],
    ["mismatched confirmation", { current_password: OLD, new_password: NEW, confirm_password: `${NEW}x` }, ["confirm_password"]],
    ["same as the current password", { current_password: OLD, new_password: OLD, confirm_password: OLD }, ["new_password"]],
    ["weak (no digit)", { current_password: OLD, new_password: "Synthetic-New-Value", confirm_password: "Synthetic-New-Value" }, ["new_password"]],
    ["too short", { current_password: OLD, new_password: "Short-1a", confirm_password: "Short-1a" }, ["new_password"]],
    ["over 72 UTF-8 bytes", { current_password: OLD, new_password: `Aa1${"€".repeat(24)}`, confirm_password: `Aa1${"€".repeat(24)}` }, ["new_password"]],
  ])("%s: refused with field errors, Auth not called", async (_, values, fields) => {
    const result = await changePassword(IDLE, form(values as Record<string, string>));
    expect(result.status).toBe("invalid");
    expect(Object.keys((result as { fieldErrors: object }).fieldErrors).sort()).toEqual([...fields].sort());
    expect((result as { message: string }).message).toMatch(/not changed/);
    expect(auth.updateUser).not.toHaveBeenCalled();
    noSecrets(result);
  });
});

describe("changePassword: outcomes", () => {
  beforeEach(() => signedIn());

  it("confirmed change, then the other sessions are signed out (this one kept)", async () => {
    updated();
    revoked();
    const result = await changePassword(IDLE, valid());
    expect(result).toEqual({ status: "changed", othersSignedOut: true, message: CHANGED_MESSAGE });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(auth.signOut.mock.invocationCallOrder[0]);
    expect(CHANGED_MESSAGE).toMatch(/up to an hour/); // already-issued access tokens are not claimed revoked
    noSecrets(result);
  });

  it.each([
    ["returns an error", () => auth.signOut.mockResolvedValue({ error: new AuthRetryableFetchError("down", 0) })],
    ["throws", () => auth.signOut.mockRejectedValue(new TypeError("fetch failed"))],
  ])("confirmed change whose other-session sign-out %s: still reported as changed", async (_, arrange) => {
    updated();
    arrange();
    const result = await changePassword(IDLE, valid());
    expect(result).toEqual({ status: "changed", othersSignedOut: false, message: CHANGED_OTHERS_UNCONFIRMED_MESSAGE });
    expect(CHANGED_OTHERS_UNCONFIRMED_MESSAGE).toMatch(/^Your password was changed\./);
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["current_password_mismatch"], ["current_password_invalid"], ["current_password_required"],
  ])("incorrect current password (%s): not changed, no sign-out", async (code) => {
    auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthApiError(`raw ${OLD}`, 400, code) });
    const result = await changePassword(IDLE, valid());
    expect(result).toEqual({
      status: "rejected", message: MESSAGES.currentIncorrect, fieldErrors: { current_password: "Incorrect current password." },
    });
    expect(auth.signOut).not.toHaveBeenCalled();
    noSecrets(result);
  });

  it("rate limit: not changed, fixed message", async () => {
    auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthApiError("rate limit exceeded", 429, "over_request_rate_limit") });
    expect(await changePassword(IDLE, valid())).toEqual({ status: "rejected", message: MESSAGES.rateLimited });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("weak or same password refused by Auth: fixed messages on the new-password field", async () => {
    auth.updateUser.mockResolvedValueOnce({ data: { user: null }, error: new AuthApiError("weak", 422, "weak_password") });
    auth.updateUser.mockResolvedValueOnce({ data: { user: null }, error: new AuthApiError("same", 422, "same_password") });
    const weak = await changePassword(IDLE, valid());
    const same = await changePassword(IDLE, valid());
    expect(weak).toMatchObject({ status: "rejected", message: MESSAGES.weak, fieldErrors: { new_password: expect.any(String) } });
    expect(same).toMatchObject({ status: "rejected", message: MESSAGES.same, fieldErrors: { new_password: expect.any(String) } });
  });

  it("an expired session reported by Auth: signed out, not changed", async () => {
    auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
    expect(await changePassword(IDLE, valid())).toEqual({ status: "signed_out", message: MESSAGES.signedOut });
  });

  it("an unexpected definitive refusal: generic message, never the raw text", async () => {
    auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthApiError(`internal detail ${NEW}`, 400, "something_new") });
    const result = await changePassword(IDLE, valid());
    expect(result).toEqual({ status: "rejected", message: MESSAGES.notChanged });
    noSecrets(result);
  });

  it.each([
    ["a network failure", () => auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError("fetch failed", 0) })],
    ["a gateway error", () => auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError("bad gateway", 504) })],
    ["a server error", () => auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthApiError("boom", 500, "unexpected_failure") })],
    ["an unreadable answer", () => auth.updateUser.mockResolvedValue({ data: { user: null }, error: new AuthUnknownError("bad json", null) })],
    ["a thrown exception", () => auth.updateUser.mockRejectedValue(new TypeError("socket hang up"))],
  ])("%s: uncertain, safe guidance, nothing retried or signed out", async (_, arrange) => {
    arrange();
    const result = await changePassword(IDLE, valid());
    expect(result).toEqual({ status: "uncertain", message: MESSAGES.uncertain });
    expect(MESSAGES.uncertain).toMatch(/Do not submit the form again/);
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(auth.signOut).not.toHaveBeenCalled();
    noSecrets(result);
  });
});

describe("the /account page", () => {
  it("is a protected route: signed out, it redirects to the login page and back", () => {
    expect(decideRoute({ pathname: "/account", search: "", authenticated: false })).toEqual({ type: "redirect", to: "/login?next=%2Faccount" });
    expect(decideRoute({ pathname: "/account", search: "", authenticated: true })).toEqual({ type: "continue" });
  });

  it("the page itself requires a verified session", async () => {
    signedOut();
    const { default: AccountPage } = await import("@/app/(app)/account/page");
    await expect(AccountPage()).rejects.toMatchObject({ to: "/login" });
    signedIn();
    await expect(AccountPage()).resolves.toBeTruthy();
  });
});
