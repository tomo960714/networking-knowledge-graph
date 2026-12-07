"use client";

/**
 * "Mark as Met" in the after-meeting workflow. Uses the person's shared
 * autosave controller (the same one as the status select in the details
 * header), so there is no second way of saving the status. Never automatic.
 *
 * The select may already show the draft "Met"; this section reports the
 * change as done only once the SERVER confirmed it (the workspace row,
 * which only ever holds server data), and keeps a pending or failed change
 * visible with Retry until then.
 */

import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { STATUS_LABEL } from "@/components/entries/overviews";
import { useEntryAutosave } from "@/components/entries/use-entry-autosave";
import { Button } from "@/components/ui/button";
import type { PersonRow } from "@/lib/db/database.types";
import { Notice } from "./follow-up-list";

export type MarkMetState = "idle" | "pending" | "failed" | "confirmed" | "already";

export function MarkAsMet({ person, onStateChange }: { person: PersonRow; onStateChange?: (state: MarkMetState) => void }) {
  const [controller, snapshot] = useEntryAutosave("person", person);
  const [requested, setRequested] = useState(false);
  const [wasMetAtOpen] = useState(person.contact_status === "met");
  const serverStatus = person.contact_status; // only ever the server's row
  const draft = snapshot.values.contact_status;
  const saving = snapshot.status === "saving" || snapshot.status === "pending";
  const failed = snapshot.status === "failed" && snapshot.failure !== null;

  const state: MarkMetState =
    serverStatus === "met" ? (requested && !wasMetAtOpen ? "confirmed" : "already")
      : requested && failed ? "failed"
        : requested && (saving || snapshot.hasUnsaved) ? "pending"
          : "idle";
  useEffect(() => onStateChange?.(state), [state, onStateChange]);

  const markMet = () => {
    if (saving && requested) return; // one request at a time
    setRequested(true);
    if (draft === "met") void controller.retry(); // a failed or pending "Met" draft: send it again
    else controller.set("contact_status", "met", { immediate: true });
  };

  return (
    <section aria-labelledby="after-meeting-status" className="grid gap-2">
      <h3 id="after-meeting-status" className="text-sm font-semibold">Contact status</h3>
      <p className="text-xs">
        <span className="text-muted-foreground">Saved status of {person.name}: </span>
        <span className="font-medium">{STATUS_LABEL[serverStatus]}</span>
        {draft !== serverStatus && typeof draft === "string" && (
          <span className="text-muted-foreground"> (unsaved change: {STATUS_LABEL[draft as PersonRow["contact_status"]]})</span>
        )}
      </p>
      {state === "already" && <p className="text-xs text-muted-foreground">{person.name} is already marked as Met.</p>}
      {state === "confirmed" && (
        <Notice tone="success"><p className="flex items-center gap-1.5"><Check className="size-3.5" aria-hidden /> {person.name} is now marked as Met.</p></Notice>
      )}
      {state === "pending" && (
        <Notice tone="info"><p className="flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin" aria-hidden /> Saving the status “Met”…</p></Notice>
      )}
      {state === "failed" && snapshot.failure && (
        <Notice tone="error" role="alert">
          <p>The status “Met” was not saved: {snapshot.failure.message}</p>
          <p>Retry sends it again. You can also change the status in the details header after closing this workflow.</p>
          {snapshot.failure.kind === "unauthorized" && <SignInAgainLink className="text-foreground" />}
        </Notice>
      )}
      {(state === "idle" || state === "failed" || state === "pending") && (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={markMet} disabled={state === "pending"}>
            {state === "pending" && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {state === "failed" ? "Retry: mark as Met" : "Mark as Met"}
          </Button>
          <p className="mt-1 text-xs text-muted-foreground">Only changes the status when you press it.</p>
        </div>
      )}
    </section>
  );
}
