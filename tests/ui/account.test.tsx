// @vitest-environment jsdom
/**
 * The password-change form and the Account navigation entry. The Server
 * Action is mocked (its behaviour is tested in tests/server/account.test.ts).
 * All values are synthetic.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { AutosaveRegistry } from "@/lib/autosave/registry";
import { CHANGED_MESSAGE, CHANGED_OTHERS_UNCONFIRMED_MESSAGE, MESSAGES } from "@/lib/auth/password";

const action = vi.hoisted(() => ({ changePassword: vi.fn() }));
vi.mock("@/app/actions/account", () => action);
vi.mock("@/app/actions/auth", () => ({ signOut: vi.fn(), signIn: vi.fn() }));
let pathname = "/account";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
}));

const { ChangePasswordForm } = await import("@/components/account/change-password-form");
const { AppShell } = await import("@/components/shell/app-shell");

const OLD = "Synthetic-Old-Value-1";
const NEW = "Synthetic-New-Value-2";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup() {
  const registry = new AutosaveRegistry();
  render(
    <AutosaveProvider registry={registry}>
      <ChangePasswordForm email="tester@example.invalid" />
    </AutosaveProvider>,
  );
  return { registry };
}
const user = userEvent.setup();
const input = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
async function fill(current = OLD, next = NEW, confirm = next) {
  await user.type(input("Current password"), current);
  await user.type(input("New password"), next);
  await user.type(input("Confirm new password"), confirm);
}
const submit = () => screen.getByRole("button", { name: /Change password|Changing password/ });

beforeEach(() => {
  action.changePassword.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  pathname = "/account";
});

describe("change-password form", () => {
  it("has labelled password fields with password-manager autocomplete and the rules described", () => {
    setup();
    expect(input("Current password").type).toBe("password");
    expect(input("Current password").autocomplete).toBe("current-password");
    expect(input("New password").autocomplete).toBe("new-password");
    expect(input("Confirm new password").autocomplete).toBe("new-password");
    const rules = document.getElementById(input("New password").getAttribute("aria-describedby")!)!;
    expect(rules.textContent).toMatch(/At least 12 characters/);
    // The account for password managers is read-only and not an input the user edits.
    const username = document.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(username.readOnly).toBe(true);
    expect(username.value).toBe("tester@example.invalid");
  });

  it("sends the typed values once, shows the pending state, blocks a second submission, then confirms and clears the fields", async () => {
    const answer = deferred<unknown>();
    action.changePassword.mockReturnValueOnce(answer.promise);
    const { registry } = setup();
    await fill();
    expect(registry.hasAnythingUnsaved()).toBe(false); // never an unsaved draft
    await user.click(submit());
    await waitFor(() => expect(submit().textContent).toMatch(/Changing password…/));
    expect(submit().hasAttribute("disabled")).toBe(true);
    expect(input("New password").closest("fieldset")!.disabled).toBe(true);
    fireEvent.submit(submit().closest("form")!); // e.g. Enter pressed again
    expect(action.changePassword).toHaveBeenCalledTimes(1);
    const sent = action.changePassword.mock.calls[0][1] as FormData;
    expect(sent.get("current_password")).toBe(OLD);
    expect(sent.get("new_password")).toBe(NEW);
    expect(sent.get("confirm_password")).toBe(NEW);

    await act(async () => answer.resolve({ status: "changed", othersSignedOut: true, message: CHANGED_MESSAGE }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Your password was changed.");
    expect(submit().hasAttribute("disabled")).toBe(false);
    for (const name of ["Current password", "New password", "Confirm new password"]) expect(input(name).value).toBe("");
    // Nothing kept anywhere else.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain(NEW);
    expect(document.body.innerHTML).not.toContain(NEW);
  });

  it("a confirmed change without confirmed sign-out of other sessions says the password was changed", async () => {
    action.changePassword.mockResolvedValueOnce({ status: "changed", othersSignedOut: false, message: CHANGED_OTHERS_UNCONFIRMED_MESSAGE });
    setup();
    await fill();
    await user.click(submit());
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/^Your password was changed\. Signing out your other sessions could not be confirmed/);
  });

  it("field errors are shown on their fields and focus moves to the first invalid one", async () => {
    action.changePassword.mockResolvedValueOnce({
      status: "rejected", message: MESSAGES.currentIncorrect, fieldErrors: { current_password: "Incorrect current password." },
    });
    setup();
    await fill();
    await user.click(submit());
    expect((await screen.findByRole("alert")).textContent).toContain(MESSAGES.currentIncorrect);
    const current = input("Current password");
    expect(current.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(current.getAttribute("aria-describedby")!.split(" ").at(-1)!)!.textContent).toBe("Incorrect current password.");
    await waitFor(() => expect(document.activeElement).toBe(current));
  });

  it("an uncertain outcome is an alert with recovery guidance; a failed transport is uncertain too, not a crash", async () => {
    action.changePassword.mockResolvedValueOnce({ status: "uncertain", message: MESSAGES.uncertain });
    action.changePassword.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    setup();
    await fill();
    await user.click(submit());
    expect((await screen.findByRole("alert")).textContent).toMatch(/not certain whether your password was changed/);
    await fill();
    await user.click(submit());
    await waitFor(() => expect(action.changePassword).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Do not submit the form again/);
    expect(action.changePassword).toHaveBeenCalledTimes(2); // nothing retried automatically
  });

  it("a signed-out outcome is reported without changing anything", async () => {
    action.changePassword.mockResolvedValueOnce({ status: "signed_out", message: MESSAGES.signedOut });
    setup();
    await fill();
    await user.click(submit());
    expect((await screen.findByRole("alert")).textContent).toBe(MESSAGES.signedOut);
  });
});

describe("Account navigation entry", () => {
  it("sits next to Sign out, links to /account and marks the current page", () => {
    render(<AppShell email="tester@example.invalid"><p>content</p></AppShell>);
    const nav = screen.getByRole("navigation", { name: "Main" });
    const account = within(nav).getByRole("link", { name: "Account" });
    expect(account.getAttribute("href")).toBe("/account");
    expect(account.getAttribute("aria-current")).toBe("page");
    const signOut = within(nav).getByRole("button", { name: /Sign out/ });
    expect(account.parentElement).toBe(signOut.parentElement);
    // The five section links are unchanged and none of them is current.
    const sections = within(within(nav).getByRole("list")).getAllByRole("link");
    expect(sections.map((l) => l.textContent)).toEqual(["Dashboard", "Network", "Tasks", "Companies", "People"]);
    expect(sections.every((l) => !l.hasAttribute("aria-current"))).toBe(true);
  });

  it("is not marked current on other pages", () => {
    pathname = "/people";
    render(<AppShell email="tester@example.invalid"><p>content</p></AppShell>);
    expect(screen.getByRole("link", { name: "Account" }).hasAttribute("aria-current")).toBe(false);
  });
});
