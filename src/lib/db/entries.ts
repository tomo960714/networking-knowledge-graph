/**
 * Data access for tasks, companies and people.
 * All functions run as the signed-in user; Row Level Security restricts
 * every query to their own data.
 */

import {
  validateCompanyCreate,
  validateCompanyUpdate,
  validatePersonCreate,
  validatePersonUpdate,
  validateTaskCreate,
  validateTaskUpdate,
} from "@/lib/validation/entities";
import { check, deleted, fetchAll, type DbClient, unwrap, validated } from "./client";
import type { CompanyRow, PersonRow, TaskRow } from "./database.types";

// -----------------------------------------------------------------------------
// Tasks
// -----------------------------------------------------------------------------

export async function listTasks(db: DbClient): Promise<TaskRow[]> {
  return fetchAll((from, to) =>
    db.from("tasks").select("*", { count: "exact" }).order("name").order("id").range(from, to),
  );
}

export async function getTask(db: DbClient, id: string): Promise<TaskRow> {
  return unwrap(await db.from("tasks").select("*").eq("id", id).single());
}

export async function createTask(db: DbClient, input: Record<string, unknown>): Promise<TaskRow> {
  const values = validated(validateTaskCreate(input));
  return unwrap(await db.from("tasks").insert(values).select().single());
}

/** Also used for reparenting (`{ parent_id }`); the database rejects cycles. */
export async function updateTask(
  db: DbClient,
  id: string,
  input: Record<string, unknown>,
): Promise<TaskRow> {
  const values = validated(validateTaskUpdate(input));
  return unwrap(await db.from("tasks").update(values).eq("id", id).select().single());
}

/**
 * Deletes a task without subtasks. Throws DataError kind "has_children" when
 * the task has subtasks; use one of the two functions below instead.
 */
export async function deleteTask(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("tasks").delete().eq("id", id).select("id"));
}

/** Deletes the task and moves its immediate subtasks up one level. */
export async function deleteTaskKeepChildren(db: DbClient, id: string): Promise<void> {
  check(await db.rpc("delete_task_keep_children", { p_task_id: id }));
}

/** Deletes the task, all descendants and their relationships. Returns the number of tasks deleted. */
export async function deleteTaskSubtree(db: DbClient, id: string): Promise<number> {
  return unwrap(await db.rpc("delete_task_subtree", { p_task_id: id }));
}

// -----------------------------------------------------------------------------
// Companies
// -----------------------------------------------------------------------------

export async function listCompanies(db: DbClient): Promise<CompanyRow[]> {
  return fetchAll((from, to) =>
    db.from("companies").select("*", { count: "exact" }).order("name").order("id").range(from, to),
  );
}

export async function getCompany(db: DbClient, id: string): Promise<CompanyRow> {
  return unwrap(await db.from("companies").select("*").eq("id", id).single());
}

export async function createCompany(db: DbClient, input: Record<string, unknown>): Promise<CompanyRow> {
  const values = validated(validateCompanyCreate(input));
  return unwrap(await db.from("companies").insert(values).select().single());
}

export async function updateCompany(
  db: DbClient,
  id: string,
  input: Record<string, unknown>,
): Promise<CompanyRow> {
  const values = validated(validateCompanyUpdate(input));
  return unwrap(await db.from("companies").update(values).eq("id", id).select().single());
}

export async function deleteCompany(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("companies").delete().eq("id", id).select("id"));
}

// -----------------------------------------------------------------------------
// People
// -----------------------------------------------------------------------------

export async function listPeople(db: DbClient): Promise<PersonRow[]> {
  return fetchAll((from, to) =>
    db.from("people").select("*", { count: "exact" }).order("name").order("id").range(from, to),
  );
}

export async function getPerson(db: DbClient, id: string): Promise<PersonRow> {
  return unwrap(await db.from("people").select("*").eq("id", id).single());
}

export async function createPerson(db: DbClient, input: Record<string, unknown>): Promise<PersonRow> {
  const values = validated(validatePersonCreate(input));
  return unwrap(await db.from("people").insert(values).select().single());
}

export async function updatePerson(
  db: DbClient,
  id: string,
  input: Record<string, unknown>,
): Promise<PersonRow> {
  const values = validated(validatePersonUpdate(input));
  return unwrap(await db.from("people").update(values).eq("id", id).select().single());
}

export async function deletePerson(db: DbClient, id: string): Promise<void> {
  deleted(await db.from("people").delete().eq("id", id).select("id"));
}
