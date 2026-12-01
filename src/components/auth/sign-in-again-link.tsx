"use client";

import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";

/** Where the new tab lands after signing in again (it explains what to do next). */
export const REAUTH_PATH = "/reauthenticated";

/**
 * Opens sign-in in a NEW tab, so this tab keeps its unsaved edits. Once signed
 * in there, coming back here retries automatically (or use Retry).
 */
export function SignInAgainLink({ className }: { className?: string }) {
  return (
    <a
      href={REAUTH_PATH}
      target="_blank"
      rel="noopener"
      className={cn("inline-flex items-center gap-1 underline underline-offset-2", className)}
    >
      Sign in again (new tab) <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}
