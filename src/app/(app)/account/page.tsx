import type { Metadata } from "next";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { requireSession } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Account · Networking Graph" };

/** The signed-in user's account: only the password change (no general settings). */
export default async function AccountPage() {
  // Layouts do not re-run on every navigation, so each page checks too.
  const { email } = await requireSession();
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-md gap-6 p-4 sm:p-6">
        <header className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight">Account</h1>
          {email && (
            <p className="text-sm text-muted-foreground break-all">
              Signed in as <span className="font-medium text-foreground">{email}</span>
            </p>
          )}
        </header>
        <ChangePasswordForm email={email} />
      </div>
    </div>
  );
}
