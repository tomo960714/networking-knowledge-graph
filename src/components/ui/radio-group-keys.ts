import type { KeyboardEvent } from "react";

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Keyboard behaviour of a custom `role="radiogroup"` made of `role="radio"`
 * buttons (WAI-ARIA radio group pattern): arrow keys move to the next/previous
 * option and select it, Home/End jump to the first/last. Combine with
 * `radioTabIndex` so Tab enters the group once, on the selected option.
 */
export function onRadioGroupKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (!(event.key in STEP) && event.key !== "Home" && event.key !== "End") return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([disabled])')];
  const current = radios.indexOf(document.activeElement as HTMLElement);
  if (current < 0 || radios.length === 0) return;
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? radios.length - 1 : (current + STEP[event.key] + radios.length) % radios.length;
  event.preventDefault();
  radios[next].focus();
  radios[next].click();
}

/** Only the selected option is in the Tab order. */
export const radioTabIndex = (checked: boolean): number => (checked ? 0 : -1);
