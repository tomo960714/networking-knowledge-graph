"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";

/**
 * The selected entry lives in the URL (?selected=<id>), so reloads and the
 * back button keep it. Uses the History API, which Next.js syncs with
 * useSearchParams without a server round trip.
 *
 * `note` (optional) asks the details panel to open its Notes tab with that
 * note expanded and in view (see useRevealedNote).
 */
export function useSelection(): [string | null, (id: string | null, options?: { note?: string }) => void] {
  const params = useSearchParams();
  const selected = params.get("selected");

  const select = useCallback((id: string | null, options?: { note?: string }) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("selected", id);
    else url.searchParams.delete("selected");
    if (id && options?.note) url.searchParams.set("note", options.note);
    else url.searchParams.delete("note");
    window.history.pushState(null, "", `${url.pathname}${url.search}`);
  }, []);

  return [selected, select];
}

/** The note to reveal (?note=<id>) and a function to clear it once handled. */
export function useRevealedNote(): [string | null, () => void] {
  const params = useSearchParams();
  const clear = useCallback(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("note")) return;
    url.searchParams.delete("note");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, []);
  return [params.get("note"), clear];
}
