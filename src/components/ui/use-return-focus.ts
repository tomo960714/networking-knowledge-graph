"use client";

import * as React from "react";

type FocusEventHandler = (event: Event) => void;

// The last two focused elements, tracked once per page. Needed because a
// dialog whose field uses `autoFocus` is focused by React while it mounts,
// before Radix runs any open handler, so "what had focus before" is gone by then.
let previousFocus: HTMLElement | null = null;
let currentFocus: HTMLElement | null = null;
let tracking = false;

function trackFocus(): void {
  if (tracking || typeof document === "undefined") return;
  tracking = true;
  currentFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target !== currentFocus) {
        previousFocus = currentFocus;
        currentFocus = target;
      }
    },
    true,
  );
}

/** The element that had focus before focus moved into `content` (if it already has). */
export function focusBefore(content: HTMLElement, active: Element | null, previous: HTMLElement | null): HTMLElement | null {
  const candidate = active && content.contains(active) ? previous : active;
  if (!(candidate instanceof HTMLElement) || candidate === candidate.ownerDocument.body || content.contains(candidate)) return null;
  return candidate;
}

/**
 * Returns focus to the element that was focused when a dialog opened.
 *
 * Radix only restores focus to its own <Dialog.Trigger>. Our dialogs are
 * usually opened from state (a button's onClick, a graph action), so without
 * this, closing a dialog left keyboard focus on <body>. The dialog's own
 * onCloseAutoFocus runs first and can still take over (preventDefault).
 *
 * Put `captureOpener` (as the ref) and `onCloseAutoFocus` on the Radix
 * Content; the ref callback runs each time the content mounts (every open).
 */
export function useReturnFocus(onCloseAutoFocus?: FocusEventHandler): {
  captureOpener: (node: HTMLElement | null) => void;
  onCloseAutoFocus: FocusEventHandler;
} {
  trackFocus();
  const opener = React.useRef<HTMLElement | null>(null);

  const captureOpener = React.useCallback((node: HTMLElement | null) => {
    if (node) opener.current = focusBefore(node, document.activeElement, previousFocus);
  }, []);

  const handleClose = React.useCallback(
    (event: Event) => {
      onCloseAutoFocus?.(event);
      const target = opener.current;
      opener.current = null;
      if (event.defaultPrevented) return;
      if (target && target.isConnected) {
        event.preventDefault();
        target.focus({ preventScroll: true });
      }
    },
    [onCloseAutoFocus],
  );

  return { captureOpener, onCloseAutoFocus: handleClose };
}
