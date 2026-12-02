"use client";

import { useSyncExternalStore } from "react";
import { localToday, msUntilNextLocalDay, systemCalendar, type IsoDate, type LocalCalendar } from "@/lib/dates/local-date";

/** Small delay after the computed change, so the new date is certainly reached. */
const MARGIN_MS = 50;

/**
 * Calls `onChange` when the local calendar date may have changed: at the next
 * local midnight (re-armed every day), and whenever the tab gains focus or
 * becomes visible (sleeping computers, throttled timers, a changed time zone).
 * Returns the cleanup that clears the timer and every listener.
 */
export function subscribeLocalDay(onChange: () => void, calendar: LocalCalendar = systemCalendar): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      onChange();
      arm();
    }, msUntilNextLocalDay(new Date(), calendar) + MARGIN_MS);
  };
  const recheck = () => {
    onChange();
    arm();
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") recheck();
  };
  arm();
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", recheck);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

const subscribe = (onChange: () => void) => subscribeLocalDay(onChange);
const getSnapshot = () => localToday();
// The server does not know the browser's time zone: render no date-dependent
// content there, so server and browser output always agree (no hydration
// mismatch). The browser fills it in right after hydration.
const getServerSnapshot = () => null;

/** Today's date in the browser's local time zone ("YYYY-MM-DD"); null while server-rendering. */
export function useLocalToday(): IsoDate | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
