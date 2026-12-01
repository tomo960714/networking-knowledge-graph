"use client";

import { AlertCircle, Check, CloudOff, Loader2, LockKeyhole } from "lucide-react";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { Button } from "@/components/ui/button";
import type { AutosaveSnapshot } from "@/lib/autosave/controller";
import { cn } from "@/lib/utils";

/** Saving / Saved / Failed indicator with a Retry button for failures. */
export function SaveStatus({
  snapshot,
  onRetry,
  className,
}: {
  snapshot: AutosaveSnapshot;
  onRetry: () => void;
  className?: string;
}) {
  const { status, failure } = snapshot;
  const base = "inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs";

  if (status === "saving" || status === "pending") {
    return (
      <span role="status" aria-live="polite" className={cn(base, "text-muted-foreground", className)}>
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Saving…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span role="status" aria-live="polite" className={cn(base, "text-muted-foreground", className)}>
        <Check className="size-3.5" aria-hidden /> Saved
      </span>
    );
  }
  if (status === "failed" && failure) {
    const Icon = failure.kind === "network" ? CloudOff : failure.kind === "unauthorized" ? LockKeyhole : AlertCircle;
    const label =
      failure.kind === "network"
        ? "Offline – not saved"
        : failure.kind === "validation"
          ? "Not saved – check fields"
          : failure.kind === "unauthorized"
            ? "Signed out – not saved"
            : "Save failed";
    return (
      <span role="alert" className={cn(base, "text-destructive", className)} title={failure.message}>
        <Icon className="size-3.5" aria-hidden /> {label}
        {failure.kind !== "validation" && (
          <Button type="button" variant="link" size="xs" className="h-auto px-1 text-destructive" onClick={onRetry}>
            Retry
          </Button>
        )}
        {failure.kind === "unauthorized" && <SignInAgainLink />}
      </span>
    );
  }
  return null;
}
