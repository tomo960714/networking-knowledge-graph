/**
 * Keeps autosave controllers alive across panels and pages, so unsaved edits
 * survive switching entries or sections. One registry per browser tab.
 */

import { AutosaveController, type AutosaveOptions } from "./controller";

type AnyController = AutosaveController<Record<string, unknown>>;

export type RegistrySummary = {
  unsaved: number;
  saving: number;
  failed: number;
  networkFailed: number;
  /** Failed because the session expired or the user signed out elsewhere. */
  signedOut: number;
};

/** What would be lost right now (for sign-out and tab-close checks). */
export type UnsavedDetails = {
  /** Records (entries, notes, relationships, layout) with unsaved changes. */
  records: number;
  /** Open forms with typed input that is not saved until submitted. */
  forms: number;
  offline: boolean;
  signedOut: boolean;
};

export class AutosaveRegistry {
  private readonly controllers = new Map<string, AnyController>();
  private readonly unsubscribers = new Map<string, () => void>();
  private readonly listeners = new Set<() => void>();
  private readonly forms = new Set<string>();
  private summary: RegistrySummary = { unsaved: 0, saving: 0, failed: 0, networkFailed: 0, signedOut: 0 };

  /** Returns the controller for `key`, creating it on first use. */
  get<R extends Record<string, unknown>>(key: string, create: () => AutosaveOptions<R>): AutosaveController<R> {
    let controller = this.controllers.get(key) as AutosaveController<R> | undefined;
    if (!controller) {
      controller = new AutosaveController<R>(create());
      this.controllers.set(key, controller as unknown as AnyController);
      this.unsubscribers.set(key, controller.subscribe(this.update));
    }
    return controller;
  }

  peek(key: string): AnyController | undefined {
    return this.controllers.get(key);
  }

  /** Forget a controller (e.g. after its record was deleted). */
  remove(key: string): void {
    this.unsubscribers.get(key)?.();
    this.controllers.get(key)?.dispose();
    this.unsubscribers.delete(key);
    this.controllers.delete(key);
    this.update();
  }

  hasUnsaved(): boolean {
    return [...this.controllers.values()].some((c) => c.hasUnsaved());
  }

  /** Marks an open form (create dialog, connection form) as holding typed input. */
  setUnfinishedForm(key: string, unfinished: boolean): void {
    if (unfinished) this.forms.add(key);
    else this.forms.delete(key);
  }

  /** Unsaved records or unfinished forms: closing the tab would lose them. */
  hasAnythingUnsaved(): boolean {
    return this.forms.size > 0 || this.hasUnsaved();
  }

  unsavedDetails(): UnsavedDetails {
    const unsaved = [...this.controllers.values()].filter((c) => c.hasUnsaved());
    const failures = unsaved.map((c) => c.getSnapshot().failure?.kind);
    return {
      records: unsaved.length,
      forms: this.forms.size,
      offline: failures.includes("network"),
      signedOut: failures.includes("unauthorized"),
    };
  }

  /** Retries every controller whose last save failed because of the network. */
  retryNetworkFailures(): Promise<void[]> {
    return Promise.all([...this.controllers.values()].filter((c) => c.isNetworkFailure()).map((c) => c.retry()));
  }

  /**
   * Retries saves that failed for reasons that may have gone away: the network,
   * or an expired session (after signing in again in another tab).
   */
  retryRecoverable(): Promise<void[]> {
    return Promise.all(
      [...this.controllers.values()]
        .filter((c) => {
          const { status, failure } = c.getSnapshot();
          return status === "failed" && (failure?.kind === "network" || failure?.kind === "unauthorized");
        })
        .map((c) => c.retry()),
    );
  }

  flushAll(): Promise<void[]> {
    return Promise.all([...this.controllers.values()].map((c) => c.flush()));
  }

  getSummary = (): RegistrySummary => this.summary;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update = () => {
    const snapshots = [...this.controllers.values()].map((c) => c.getSnapshot());
    const next: RegistrySummary = {
      unsaved: snapshots.filter((s) => s.hasUnsaved).length,
      saving: snapshots.filter((s) => s.status === "saving").length,
      failed: snapshots.filter((s) => s.status === "failed").length,
      networkFailed: snapshots.filter((s) => s.status === "failed" && s.failure?.kind === "network").length,
      signedOut: snapshots.filter((s) => s.status === "failed" && s.failure?.kind === "unauthorized").length,
    };
    const s = this.summary;
    if (
      s.unsaved !== next.unsaved || s.saving !== next.saving || s.failed !== next.failed ||
      s.networkFailed !== next.networkFailed || s.signedOut !== next.signedOut
    ) {
      this.summary = next;
      for (const listener of this.listeners) listener();
    }
  };
}
