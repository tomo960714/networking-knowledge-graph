import type { Metadata } from "next";
import { CheckCircle2 } from "lucide-react";
import { requireSession } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Signed in again · Networking Graph" };

/**
 * Landing page of the "Sign in again (new tab)" link. Reaching it means the
 * session is valid again (the proxy sends signed-out visitors to the login
 * page first). The original tab still holds the unsaved edits.
 */
export default async function ReauthenticatedPage() {
  await requireSession();
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="grid max-w-md gap-3 rounded-lg border p-6 text-sm shadow-sm">
        <h1 className="flex items-center gap-2 text-base font-semibold">
          <CheckCircle2 className="size-5 text-emerald-600" aria-hidden /> You are signed in again
        </h1>
        <p>
          Go back to your previous tab. Your unsaved changes are still there and are saved automatically when you
          return to it (or click <strong>Retry</strong>).
        </p>
        <p className="text-muted-foreground">You can close this tab.</p>
      </div>
    </main>
  );
}
