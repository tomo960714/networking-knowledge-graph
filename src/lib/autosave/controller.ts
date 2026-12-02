/**
 * Framework-free autosave controller for one record (entry, note, relationship).
 *
 * Guarantees:
 * - Local edits ("drafts") always win over server data until they are saved,
 *   so a slow or stale server response never overwrites a newer edit.
 * - At most one save per record is in flight; saves are applied in order.
 *   Edits made while a save is running are sent right after it.
 * - Invalid fields are held back locally (with a message) while valid fields
 *   still save. Server validation errors are shown per field.
 * - Network failures keep every draft; they are retried manually or when the
 *   browser comes back online (see registry.ts).
 */

export type SaveFailureKind = "network" | "validation" | "unauthorized" | "server";

export type SaveOutcome<Row> =
  | { ok: true; row: Row }
  | { ok: false; kind: SaveFailureKind; message: string; fieldErrors?: Record<string, string> };

export type AutosaveStatus = "idle" | "pending" | "saving" | "saved" | "failed";

export type AutosaveSnapshot = {
  status: AutosaveStatus;
  failure: { kind: SaveFailureKind; message: string } | null;
  fieldErrors: Readonly<Record<string, string>>;
  values: Readonly<Record<string, unknown>>;
  hasUnsaved: boolean;
};

type Row = Record<string, unknown>;

export type AutosaveOptions<R extends Row> = {
  initial: R;
  save: (patch: Partial<R>) => Promise<SaveOutcome<R>>;
  /** Returns an error message for an invalid value, or null. */
  validate?: (field: string, value: unknown) => string | null;
  debounceMs?: number;
};

export const NETWORK_FAILURE_MESSAGE = "Could not reach the server. Your changes are kept and will be retried.";

/**
 * For a save that got no answer from the database ("unavailable"). Autosave
 * sends field values (and position upserts), so sending them again is safe;
 * it is still retried only manually, like every other server failure.
 */
export const SAVE_UNAVAILABLE_MESSAGE =
  "No response from the database, so it is not certain whether this change was saved. Your edits are kept; Retry sends them again.";

export class AutosaveController<R extends Row = Row> {
  private base: R;
  private readonly drafts = new Map<string, unknown>();
  private readonly options: Required<Omit<AutosaveOptions<R>, "validate">> & Pick<AutosaveOptions<R>, "validate">;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private status: AutosaveStatus = "idle";
  /** A local edit happened after the last failed save (see flushOnBlur). */
  private editedSinceFailure = false;
  private failure: AutosaveSnapshot["failure"] = null;
  private fieldErrors: Record<string, string> = {};
  private snapshot: AutosaveSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly savedListeners = new Set<(row: R) => void>();

  constructor(options: AutosaveOptions<R>) {
    this.options = { debounceMs: 700, ...options };
    this.base = { ...options.initial };
    this.snapshot = this.buildSnapshot();
  }

  // --- reading --------------------------------------------------------------

  getValue(field: string): unknown {
    return this.drafts.has(field) ? this.drafts.get(field) : this.base[field];
  }

  getSnapshot = (): AutosaveSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called with the server row after every successful save. */
  onSaved(listener: (row: R) => void): () => void {
    this.savedListeners.add(listener);
    return () => this.savedListeners.delete(listener);
  }

  hasUnsaved(): boolean {
    return this.running !== null || [...this.drafts].some(([f, v]) => !Object.is(v, this.base[f]));
  }

  isNetworkFailure(): boolean {
    return this.status === "failed" && this.failure?.kind === "network";
  }

  // --- writing --------------------------------------------------------------

  /** Records a local edit and schedules a save (immediately for selects/checkboxes). */
  set(field: string, value: unknown, { immediate = false } = {}): void {
    this.drafts.set(field, value);
    this.editedSinceFailure = true;
    if (field in this.fieldErrors) {
      const { [field]: _removed, ...rest } = this.fieldErrors;
      void _removed;
      this.fieldErrors = rest;
    }
    if (this.status !== "saving") this.status = "pending";
    this.emit();
    if (immediate) void this.flush();
    else this.schedule();
  }

  /**
   * Accepts fresher server data (e.g. after a page reload). Ignored when older
   * than what this controller already knows. Drafts still take precedence.
   */
  setBase(row: R): void {
    const known = this.base.updated_at;
    const incoming = row.updated_at;
    if (typeof known === "string" && typeof incoming === "string" && incoming < known) return;
    this.base = { ...this.base, ...row };
    this.emit();
  }

  /** Saves pending drafts now. Resolves when this and any follow-up save finish. */
  flush(): Promise<void> {
    this.clearTimer();
    if (this.running) {
      this.again = true;
      // If the running save finishes before seeing `again`, send the rest after it.
      return this.running.then(() => (this.hasSendableDrafts() ? this.flush() : undefined));
    }
    this.running = this.run().finally(() => {
      this.running = null;
      this.emit();
    });
    return this.running;
  }

  /**
   * Drops unsaved drafts for fields that no longer exist (e.g. the position
   * of an entry that was deleted). Does not touch a save already in flight.
   */
  discard(fields: Iterable<string>): void {
    let changed = false;
    for (const field of fields) {
      changed = this.drafts.delete(field) || changed;
      if (field in this.fieldErrors) {
        const { [field]: _removed, ...rest } = this.fieldErrors;
        void _removed;
        this.fieldErrors = rest;
        changed = true;
      }
    }
    if (!changed) return;
    if (this.drafts.size === 0 && !this.running) {
      this.clearTimer();
      this.failure = null;
      if (this.status !== "idle") this.status = "saved";
    }
    this.emit();
  }

  retry(): Promise<void> {
    return this.flush();
  }

  /**
   * Called when a field loses focus. After a "signed out" or "offline" failure
   * with no new edits since, re-sending would fail the same way, and the status
   * would briefly switch to "Saving…" — hiding the Retry / "Sign in again" link
   * the pointer is pressing (the mouse-down blurs the field first, so the click
   * never lands). Those saves resume via Retry, returning to the tab, coming
   * back online, or a new edit.
   */
  flushOnBlur(): Promise<void> {
    const kind = this.status === "failed" ? this.failure?.kind : undefined;
    if ((kind === "unauthorized" || kind === "network") && !this.editedSinceFailure) return Promise.resolve();
    return this.flush();
  }

  dispose(): void {
    this.clearTimer();
    this.listeners.clear();
    this.savedListeners.clear();
  }

  // --- internals ------------------------------------------------------------

  private async run(): Promise<void> {
    do {
      this.again = false;
      const patch = this.buildPatch();
      if (!patch) return;
      const ok = await this.send(patch);
      if (!ok) return;
    } while (this.again || this.hasSendableDrafts());
  }

  /** Drafts that differ from the base and pass validation; null if none. */
  private buildPatch(): Partial<R> | null {
    const patch: Record<string, unknown> = {};
    const errors: Record<string, string> = {};
    for (const [field, value] of [...this.drafts]) {
      if (Object.is(value, this.base[field])) {
        this.drafts.delete(field);
        continue;
      }
      const error = this.options.validate?.(field, value) ?? null;
      if (error) errors[field] = error;
      else patch[field] = value;
    }
    this.fieldErrors = { ...this.serverFieldErrorsFor(this.drafts), ...errors };

    if (Object.keys(patch).length > 0) return patch as Partial<R>;

    if (Object.keys(errors).length > 0) {
      this.status = "failed";
      this.failure = { kind: "validation", message: "Some fields are invalid and were not saved." };
    } else if (this.drafts.size === 0) {
      // Nothing invalid and nothing unsaved (e.g. a value was changed back).
      this.failure = null;
      if (this.status !== "idle") this.status = "saved";
    }
    this.emit();
    return null;
  }

  private serverFieldErrorsFor(drafts: Map<string, unknown>): Record<string, string> {
    return Object.fromEntries(Object.entries(this.fieldErrors).filter(([f]) => drafts.has(f)));
  }

  private hasSendableDrafts(): boolean {
    return [...this.drafts].some(
      ([f, v]) => !Object.is(v, this.base[f]) && !this.options.validate?.(f, v),
    );
  }

  private async send(patch: Partial<R>): Promise<boolean> {
    this.editedSinceFailure = false; // edits made while this save is in flight set it again
    this.status = "saving";
    this.emit();

    let outcome: SaveOutcome<R>;
    try {
      outcome = await this.options.save(patch);
    } catch {
      outcome = { ok: false, kind: "network", message: NETWORK_FAILURE_MESSAGE };
    }

    if (outcome.ok) {
      this.base = { ...this.base, ...outcome.row };
      for (const [field, sent] of Object.entries(patch)) {
        // Only clear drafts that were not edited again while saving.
        if (Object.is(this.drafts.get(field), sent)) this.drafts.delete(field);
      }
      this.failure = null;
      this.fieldErrors = this.serverFieldErrorsFor(this.drafts);
      this.status = this.hasSendableDrafts() ? "pending" : Object.keys(this.fieldErrors).length > 0 ? "failed" : "saved";
      if (this.status === "failed") {
        this.failure = { kind: "validation", message: "Some fields are invalid and were not saved." };
      }
      this.emit();
      for (const listener of this.savedListeners) listener(outcome.row);
      return true;
    }

    this.status = "failed";
    this.failure = { kind: outcome.kind, message: outcome.message };
    if (outcome.fieldErrors) this.fieldErrors = { ...this.fieldErrors, ...outcome.fieldErrors };
    this.emit();
    if (this.again) this.schedule(); // edits arrived during the failed save: try them later
    return false;
  }

  private schedule(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.options.debounceMs);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private buildSnapshot(): AutosaveSnapshot {
    const values: Record<string, unknown> = { ...this.base };
    for (const [field, value] of this.drafts) values[field] = value;
    return {
      status: this.status,
      failure: this.failure,
      fieldErrors: this.fieldErrors,
      values,
      hasUnsaved: this.hasUnsaved(),
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }
}
