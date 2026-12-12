"use client";

import { useState } from "react";
import { Loader2, LogOut } from "lucide-react";
import { signOut } from "@/app/actions/auth";
import { useAutosaveRegistry } from "@/components/autosave/autosave-provider";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { UnsavedDetails } from "@/lib/autosave/registry";

/** How long to wait for pending saves before asking (a hung request must not block sign-out). */
export const SIGN_OUT_SAVE_TIMEOUT_MS = 8000;

/**
 * Saves pending edits before signing out. If something cannot be saved (or a
 * form is still open), explains what would be lost and lets the user cancel.
 * Never discards edits without that explicit confirmation.
 */
export function SignOutButton() {
  const registry = useAutosaveRegistry();
  const [busy, setBusy] = useState(false);
  const [unsaved, setUnsaved] = useState<UnsavedDetails | null>(null);

  const leave = async () => {
    setBusy(true);
    try {
      await signOut(); // redirects to the login page
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        registry.flushAll(),
        new Promise((resolve) => { timer = setTimeout(resolve, SIGN_OUT_SAVE_TIMEOUT_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const details = registry.unsavedDetails();
    if (details.records === 0 && details.forms === 0) return leave();
    setBusy(false);
    setUnsaved(details);
  };

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="justify-start gap-2 lg:w-full" disabled={busy} onClick={() => void start()}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <LogOut className="size-4" aria-hidden />}
        <span className="hidden sm:inline">{busy ? "Saving…" : "Sign out"}</span>
        <span className="sr-only sm:hidden">Sign out</span>
      </Button>
      <AlertDialog open={unsaved !== null} onOpenChange={(open) => { if (!open) setUnsaved(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unsaved changes</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-2 text-sm">
                {unsaved && <p>{describe(unsaved)}</p>}
                {unsaved?.signedOut && (
                  <p>Your session has expired. To keep the changes: stay, sign in again in a new tab, then click Retry.</p>
                )}
                {unsaved?.offline && <p>You appear to be offline. To keep the changes: stay until you are back online.</p>}
                <p>Signing out now discards them.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Stay signed in</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => void leave()}>
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden />} Discard and sign out
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function describe({ records, forms }: UnsavedDetails): string {
  const parts: string[] = [];
  if (records > 0) parts.push(`${records} item${records === 1 ? " has changes that are" : "s have changes that are"} not saved`);
  if (forms > 0) parts.push(`${forms} form${forms === 1 ? " is" : "s are"} still open with typed input`);
  return `${parts.join(" and ")}.`;
}
