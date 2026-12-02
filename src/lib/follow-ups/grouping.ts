/**
 * Grouping, ordering and date labels of follow-ups for an entry's Overview.
 * Pure: "today" is passed in (the browser's local calendar date, see
 * src/lib/dates/local-date.ts). Every future follow-up stays visible — the
 * Overview is not limited to the dashboard's 7-day window.
 */

import { daysBetween, formatCalendarDate, formatLocalDate, type IsoDate } from "@/lib/dates/local-date";
import type { FollowUpRow } from "@/lib/db/database.types";

export type FollowUpGroupKey = "overdue" | "upcoming" | "undated" | "completed";

export const GROUP_ORDER: readonly FollowUpGroupKey[] = ["overdue", "upcoming", "undated", "completed"];

export const GROUP_LABEL: Record<FollowUpGroupKey, string> = {
  overdue: "Overdue",
  upcoming: "Upcoming",
  undated: "No due date",
  completed: "Completed",
};

/** Overdue and Upcoming start expanded; No due date and Completed start collapsed. */
export const DEFAULT_EXPANDED: Record<FollowUpGroupKey, boolean> = {
  overdue: true,
  upcoming: true,
  undated: false,
  completed: false,
};

/** Completed regardless of due date; otherwise by due date against today. */
export function groupOf(f: Pick<FollowUpRow, "is_completed" | "due_date">, today: IsoDate): FollowUpGroupKey {
  if (f.is_completed) return "completed";
  if (f.due_date === null) return "undated";
  return f.due_date < today ? "overdue" : "upcoming";
}

const time = (ts: string | null) => (ts ? Date.parse(ts) : Number.NEGATIVE_INFINITY);
const byId = (a: FollowUpRow, b: FollowUpRow) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byCreated = (a: FollowUpRow, b: FollowUpRow) => time(a.created_at) - time(b.created_at) || byId(a, b);
/** Earliest due date first (overdue: the longest overdue first). */
const byDue = (a: FollowUpRow, b: FollowUpRow) =>
  (a.due_date! < b.due_date! ? -1 : a.due_date! > b.due_date! ? 1 : 0) || byCreated(a, b);
/** Most recently completed first. */
const byCompleted = (a: FollowUpRow, b: FollowUpRow) => time(b.completed_at) - time(a.completed_at) || byId(a, b);

const ORDER: Record<FollowUpGroupKey, (a: FollowUpRow, b: FollowUpRow) => number> = {
  overdue: byDue,
  upcoming: byDue,
  undated: byCreated, // oldest first
  completed: byCompleted,
};

export type GroupedFollowUps = Record<FollowUpGroupKey, FollowUpRow[]>;

export function groupFollowUps(rows: readonly FollowUpRow[], today: IsoDate): GroupedFollowUps {
  const groups: GroupedFollowUps = { overdue: [], upcoming: [], undated: [], completed: [] };
  for (const row of rows) groups[groupOf(row, today)].push(row);
  for (const key of GROUP_ORDER) groups[key].sort(ORDER[key]);
  return groups;
}

export type DueLabel = {
  kind: "overdue" | "today" | "tomorrow" | "later";
  /** "3 days overdue", "Today", "Tomorrow" or "18 Dec 2026". */
  text: string;
  /** The formatted calendar date, e.g. "18 Dec 2026". */
  date: string;
};

/** Relative label of an open follow-up's due date. */
export function dueLabel(due: IsoDate, today: IsoDate): DueLabel {
  const days = daysBetween(today, due);
  const date = formatCalendarDate(due);
  if (days < 0) return { kind: "overdue", text: `${-days} day${days === -1 ? "" : "s"} overdue`, date };
  if (days === 0) return { kind: "today", text: "Today", date };
  if (days === 1) return { kind: "tomorrow", text: "Tomorrow", date };
  return { kind: "later", text: date, date };
}

/** "Completed 2 Dec 2026" (the database's completion time, in local time). */
export function completedLabel(completedAt: string | null, timeZone?: string): string {
  return completedAt ? `Completed ${formatLocalDate(completedAt, timeZone)}` : "Completed";
}
