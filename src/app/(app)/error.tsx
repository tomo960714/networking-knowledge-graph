"use client";

import { AlertTriangle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Shown when a page cannot load (e.g. the database is briefly unreachable).
 * It sits inside the app layout, so the sidebar and any unsaved drafts in
 * other entries stay intact; "Try again" reloads only this page's data.
 */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error ? String((error as { digest?: unknown }).digest ?? "") : "";
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div role="alert" className="grid max-w-md justify-items-start gap-3 rounded-lg border p-6 text-sm shadow-sm">
        <h1 className="flex items-center gap-2 text-base font-semibold">
          <AlertTriangle className="size-5 text-amber-600" aria-hidden /> This page could not be loaded
        </h1>
        <p>
          The data could not be loaded, possibly because of a connection problem or a temporary database issue.
          Nothing was changed. Unsaved edits you made elsewhere in this tab are kept.
        </p>
        <Button size="sm" onClick={() => retry()}>
          <RotateCw className="size-4" aria-hidden /> Try again
        </Button>
        {digest && <p className="text-xs text-muted-foreground">Reference: {digest}</p>}
      </div>
    </div>
  );
}
