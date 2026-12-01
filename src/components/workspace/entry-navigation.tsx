"use client";

import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { SECTION_PATH } from "@/lib/workspace/types";
import { useWorkspace } from "./workspace-provider";

/** Opening an entry, or one of a person's meetings, from anywhere in the details UI. */
export type EntryNavigation = {
  openEntry: (id: string) => void;
  /** Opens the person with the Notes tab active and the meeting expanded and in view. */
  openMeeting: (personId: string, noteId: string) => void;
};

const EntryNavigationContext = createContext<EntryNavigation | null>(null);

/** Overrides navigation (the network page opens entries in place). */
export function EntryNavigationProvider({ value, children }: { value: EntryNavigation; children: ReactNode }) {
  return <EntryNavigationContext.Provider value={value}>{children}</EntryNavigationContext.Provider>;
}

/**
 * Default: go to the entry's section with ?selected (and ?note). Within the
 * same section only the URL changes (no reload, unsaved edits are kept).
 */
export function useEntryNavigation(): EntryNavigation {
  const override = useContext(EntryNavigationContext);
  const { entries } = useWorkspace();
  const router = useRouter();

  const go = useCallback(
    (id: string, note?: string) => {
      const entry = entries.get(id);
      if (!entry) return;
      const path = SECTION_PATH[entry.kind];
      const search = new URLSearchParams({ selected: id, ...(note ? { note } : {}) }).toString();
      if (window.location.pathname === path) window.history.pushState(null, "", `${path}?${search}`);
      else router.push(`${path}?${search}`);
    },
    [entries, router],
  );

  const fallback = useMemo<EntryNavigation>(
    () => ({ openEntry: (id) => go(id), openMeeting: (personId, noteId) => go(personId, noteId) }),
    [go],
  );
  return override ?? fallback;
}
