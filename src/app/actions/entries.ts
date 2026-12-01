"use server";

/**
 * Server Actions for tasks, companies and people.
 * Every action verifies the signed-in user first (runAction); RLS is the final
 * boundary. Inputs are validated by the data-access layer, which rejects
 * unknown fields such as owner_id.
 */

import { runAction } from "@/lib/actions/run";
import type { ActionResult } from "@/lib/actions/result";
import type { EntityKind } from "@/lib/db/constants";
import type { CompanyRow, PersonRow, TaskRow } from "@/lib/db/database.types";
import * as entries from "@/lib/db/entries";

type RowFor<K extends EntityKind> = K extends "task" ? TaskRow : K extends "company" ? CompanyRow : PersonRow;

export async function createEntry<K extends EntityKind>(
  kind: K,
  input: Record<string, unknown>,
): Promise<ActionResult<RowFor<K>>> {
  return runAction(async (db) => {
    const create = { task: entries.createTask, company: entries.createCompany, person: entries.createPerson }[kind];
    return (await create(db, input)) as RowFor<K>;
  });
}

export async function updateEntry<K extends EntityKind>(
  kind: K,
  id: string,
  patch: Record<string, unknown>,
): Promise<ActionResult<RowFor<K>>> {
  return runAction(async (db) => {
    const update = { task: entries.updateTask, company: entries.updateCompany, person: entries.updatePerson }[kind];
    return (await update(db, id, patch)) as RowFor<K>;
  });
}

/** Plain delete. For a task with subtasks this returns kind "has_children". */
export async function deleteEntry(kind: EntityKind, id: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    const remove = { task: entries.deleteTask, company: entries.deleteCompany, person: entries.deletePerson }[kind];
    await remove(db, id);
    return null;
  });
}

/** Deletes the task and moves its immediate subtasks up one level. */
export async function deleteTaskKeepChildren(id: string): Promise<ActionResult<null>> {
  return runAction(async (db) => {
    await entries.deleteTaskKeepChildren(db, id);
    return null;
  });
}

/** Deletes the task, all its subtasks and their relationships and notes. */
export async function deleteTaskSubtree(id: string): Promise<ActionResult<number>> {
  return runAction((db) => entries.deleteTaskSubtree(db, id));
}
