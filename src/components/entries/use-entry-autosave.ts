"use client";

import { useEffect } from "react";
import { updateEntry } from "@/app/actions/entries";
import { toSaveOutcome, useAutosaveRecord } from "@/components/autosave/autosave-provider";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import {
  validateCompanyUpdate, validatePersonUpdate, validateTaskUpdate,
} from "@/lib/validation/entities";
import type { ValidationResult } from "@/lib/validation/fields";
import type { EntryRow } from "@/lib/workspace/types";

const VALIDATE: Record<EntityKind, (input: Record<string, unknown>) => ValidationResult<unknown>> = {
  task: validateTaskUpdate,
  company: validateCompanyUpdate,
  person: validatePersonUpdate,
};

/** Same rules as the server, checked per field before sending. */
export function fieldValidator(validate: (input: Record<string, unknown>) => ValidationResult<unknown>) {
  return (field: string, value: unknown): string | null => {
    const result = validate({ [field]: value });
    return result.ok ? null : (result.errors[field] ?? null);
  };
}

export const entryKey = (id: string) => `entry:${id}`;

/** Autosave controller for an entry; saved rows flow back into the workspace. */
export function useEntryAutosave(kind: EntityKind, row: EntryRow) {
  const { dispatch } = useWorkspace();
  const [controller, snapshot] = useAutosaveRecord<EntryRow>(entryKey(row.id), () => ({
    initial: row,
    save: async (patch) => toSaveOutcome(await updateEntry(kind, row.id, patch as Record<string, unknown>)),
    validate: fieldValidator(VALIDATE[kind]),
  }));

  useEffect(() => controller.setBase(row), [controller, row]);
  useEffect(
    () => controller.onSaved((saved) => dispatch({ type: "upsertEntry", kind, row: saved })),
    [controller, dispatch, kind],
  );
  return [controller, snapshot] as const;
}
