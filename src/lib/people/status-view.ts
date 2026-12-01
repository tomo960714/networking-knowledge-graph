/**
 * People list by contact status: URL filter (`/people?status=met`) and
 * grouping (`/people?group=status`). Pure and unit-tested; presentation only,
 * nothing here is stored in the database.
 */

import { CONTACT_STATUSES, type ContactStatus } from "@/lib/db/constants";

/** Query parameter of the status filter, e.g. `?status=met`. */
export const STATUS_PARAM = "status";
/** Query parameter of the grouping; `?group=status` groups the list by contact status. */
export const GROUP_PARAM = "group";
export const GROUP_BY_STATUS = "status";

export type StatusFilter =
  /** No filter, or an unknown value (`invalid` holds it so the page can say so). */
  | { status: null; invalid: string | null }
  | { status: ContactStatus; invalid: null };

export const isContactStatus = (value: string): value is ContactStatus =>
  (CONTACT_STATUSES as readonly string[]).includes(value);

/**
 * Reads `?status=`. Case and surrounding spaces are ignored ("Met" → met);
 * anything else is reported as invalid and filters nothing.
 */
export function parseStatusFilter(raw: string | null): StatusFilter {
  const value = raw?.trim().toLowerCase() ?? "";
  if (value === "") return { status: null, invalid: null };
  return isContactStatus(value) ? { status: value, invalid: null } : { status: null, invalid: raw };
}

export const isGroupedByStatus = (raw: string | null): boolean => raw === GROUP_BY_STATUS;

export type StatusGroup<T> = { status: ContactStatus; rows: T[] };

/**
 * Groups rows in the fixed status order (Identified → Met), keeping each
 * group's rows in their input order. Empty groups are left out.
 */
export function groupByStatus<T extends { contact_status: ContactStatus }>(rows: readonly T[]): StatusGroup<T>[] {
  const byStatus = new Map<ContactStatus, T[]>(CONTACT_STATUSES.map((s) => [s, []]));
  for (const row of rows) byStatus.get(row.contact_status)?.push(row);
  return CONTACT_STATUSES.map((status) => ({ status, rows: byStatus.get(status)! })).filter((g) => g.rows.length > 0);
}

/** Link to the People list filtered by one status (used by the dashboard later). */
export const peopleStatusHref = (status: ContactStatus): string => `/people?${STATUS_PARAM}=${status}`;
