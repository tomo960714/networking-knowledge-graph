"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ActionResult } from "@/lib/actions/result";
import {
  SAVE_UNAVAILABLE_MESSAGE, type AutosaveController, type AutosaveOptions, type AutosaveSnapshot, type SaveOutcome,
} from "@/lib/autosave/controller";
import { AutosaveRegistry, type RegistrySummary } from "@/lib/autosave/registry";

const RegistryContext = createContext<AutosaveRegistry | null>(null);

/**
 * One registry per tab, living in the app shell, so drafts survive switching
 * entries and sections. Retries network failures when the browser comes back
 * online, retries "signed out" failures when the tab regains focus (e.g. after
 * signing in again in another tab), and warns before closing the tab with
 * unsaved changes or unfinished forms.
 */
export function AutosaveProvider({ children, registry: given }: { children: ReactNode; registry?: AutosaveRegistry }) {
  const [registry] = useState(() => given ?? new AutosaveRegistry());

  useEffect(() => {
    const onOnline = () => void registry.retryNetworkFailures();
    const onFocus = () => {
      if (document.visibilityState === "visible") void registry.retryRecoverable();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!registry.hasAnythingUnsaved()) return;
      event.preventDefault();
      event.returnValue = ""; // required by some browsers to show the prompt
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [registry]);

  return <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>;
}

export function useAutosaveRegistry(): AutosaveRegistry {
  const registry = useContext(RegistryContext);
  if (!registry) throw new Error("useAutosaveRegistry must be used inside AutosaveProvider");
  return registry;
}

export function useRegistrySummary(): RegistrySummary {
  const registry = useAutosaveRegistry();
  return useSyncExternalStore(registry.subscribe, registry.getSummary, registry.getSummary);
}

/** The controller for one record, created on first use and kept in the registry. */
export function useAutosaveRecord<R extends Record<string, unknown>>(
  key: string,
  create: () => AutosaveOptions<R>,
): [AutosaveController<R>, AutosaveSnapshot] {
  const registry = useAutosaveRegistry();
  const controller = registry.get<R>(key, create);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return [controller, snapshot];
}

/** Converts a Server Action result into the controller's outcome type. */
export function toSaveOutcome<R>(result: ActionResult<R>): SaveOutcome<R> {
  if (result.ok) return { ok: true, row: result.data };
  const kind =
    result.kind === "validation" || result.kind === "invalid" || result.kind === "conflict"
      ? "validation"
      : result.kind === "unauthorized"
        ? "unauthorized"
        : "server"; // includes retryable, unavailable, id_conflict: manual Retry only
  const message = result.kind === "unavailable" ? SAVE_UNAVAILABLE_MESSAGE : result.message;
  return { ok: false, kind, message, fieldErrors: result.fieldErrors };
}

/**
 * Registers an open form as holding unsaved typed input while `unfinished` is
 * true (tab-close warning, sign-out check). Cleared on unmount.
 */
export function useUnfinishedForm(key: string, unfinished: boolean): void {
  const registry = useAutosaveRegistry();
  useEffect(() => {
    registry.setUnfinishedForm(key, unfinished);
    return () => registry.setUnfinishedForm(key, false);
  }, [registry, key, unfinished]);
}
