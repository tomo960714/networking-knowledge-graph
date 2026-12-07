"use client";

/**
 * Hosts the "After this meeting" workflow for one person, ABOVE the tabs of
 * the details panel: collapsing a meeting card, switching tabs or a
 * workspace refresh (router.refresh) never unmount it, so drafts and
 * pending or uncertain attempts survive. It is destroyed only when the
 * details panel itself goes away (another entry selected, the person
 * deleted, browser Back/Forward) — the workflow is modal, so in-app
 * navigation is blocked while it is open.
 */

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { NoteRow } from "@/lib/db/database.types";
import type { EntryRef } from "@/lib/workspace/types";
import { AfterMeetingDialog } from "./after-meeting-dialog";

type AfterMeetingContextValue = {
  /** Opens the workflow for a SAVED meeting (the row as stored). */
  open: (meeting: NoteRow) => void;
  openMeetingId: string | null;
};

const AfterMeetingContext = createContext<AfterMeetingContextValue | null>(null);

export function AfterMeetingProvider({ person, children }: { person: EntryRef; children: ReactNode }) {
  const [session, setSession] = useState<{ meeting: NoteRow; nonce: number } | null>(null);
  const value = useMemo<AfterMeetingContextValue>(
    () => ({
      open: (meeting) => setSession((s) => s ?? { meeting, nonce: Date.now() }),
      openMeetingId: session?.meeting.id ?? null,
    }),
    [session],
  );
  return (
    <AfterMeetingContext.Provider value={value}>
      {children}
      {session && (
        <AfterMeetingDialog key={session.nonce} person={person} meeting={session.meeting} onClose={() => setSession(null)} />
      )}
    </AfterMeetingContext.Provider>
  );
}

/** Null outside a person's details panel (no workflow there). */
export function useAfterMeeting(): AfterMeetingContextValue | null {
  return useContext(AfterMeetingContext);
}
