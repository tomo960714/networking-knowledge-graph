/**
 * Calendar dates as "YYYY-MM-DD" strings, and the user's local "today".
 *
 * - A stored date-only value (a follow-up's due date) stays a string: it is
 *   never turned into a timestamp, so no time zone can move it to another day.
 * - "Today" is the calendar date of the BROWSER's local time zone.
 * - Day arithmetic works on the calendar date alone (via Date.UTC, where every
 *   day has 24 hours), so daylight-saving changes cannot skip or repeat a day.
 * - The local calendar is injectable: the default reads the browser's clock
 *   (Date getters); tests use `zoneCalendar("Europe/Budapest")` etc., which
 *   is deterministic without changing the process time zone.
 *
 * Shared by the follow-up Overview and the dashboard, whose "upcoming"
 * window is today plus the following six days.
 */

export type IsoDate = string;

/** Maps an instant to its calendar date in some time zone. */
export type LocalCalendar = { dateOf: (instant: Date) => IsoDate };

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const fromParts = (y: number, m: number, d: number): IsoDate => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** The browser's (the JavaScript runtime's) local time zone. */
export const systemCalendar: LocalCalendar = {
  dateOf: (d) => fromParts(d.getFullYear(), d.getMonth() + 1, d.getDate()),
};

/** The calendar of an explicit IANA time zone (deterministic; used by tests). */
export function zoneCalendar(timeZone: string): LocalCalendar {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return {
    dateOf: (d) => {
      const parts = Object.fromEntries(format.formatToParts(d).map((p) => [p.type, p.value]));
      return `${parts.year}-${parts.month}-${parts.day}`;
    },
  };
}

/**
 * The calendar date of a stored timestamp (e.g. a follow-up's completed_at)
 * in the given (default: the browser's) time zone. The timestamp itself is
 * never changed; invalid input gives null.
 */
export function localDateOf(timestamp: string, calendar: LocalCalendar = systemCalendar): IsoDate | null {
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? null : calendar.dateOf(d);
}

/** Today's calendar date in the given (default: the browser's) time zone. */
export function localToday(now: Date = new Date(), calendar: LocalCalendar = systemCalendar): IsoDate {
  return calendar.dateOf(now);
}

function utcMs(date: IsoDate): number {
  const m = ISO_DATE.exec(date);
  if (!m) throw new RangeError(`Not a calendar date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** The calendar date `days` later (or earlier, if negative). */
export function addDays(date: IsoDate, days: number): IsoDate {
  const d = new Date(utcMs(date) + days * DAY_MS);
  return fromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** Whole calendar days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((utcMs(to) - utcMs(from)) / DAY_MS);
}

/** Number of calendar days in the dashboard's upcoming window (today included). */
export const UPCOMING_WINDOW_DAYS = 7;

/** Today and the following `days - 1` calendar days, inclusive. */
export function upcomingWindow(today: IsoDate, days: number = UPCOMING_WINDOW_DAYS): { from: IsoDate; to: IsoDate } {
  return { from: today, to: addDays(today, days - 1) };
}

/** Whether `date` lies in the window (same-length ISO dates compare like dates). */
export function isInWindow(date: IsoDate, window: { from: IsoDate; to: IsoDate }): boolean {
  return date >= window.from && date <= window.to;
}

/**
 * Milliseconds until the local calendar date next changes (normally local
 * midnight). Found by stepping forward in 15-minute steps, then narrowing
 * down to the millisecond, so it is right on 23- and 25-hour days and in
 * zones where midnight itself is skipped by a daylight-saving change.
 */
export function msUntilNextLocalDay(now: Date = new Date(), calendar: LocalCalendar = systemCalendar): number {
  const start = now.getTime();
  const today = calendar.dateOf(now);
  const STEP = 15 * 60_000;
  let lo = start;
  let hi = start + STEP;
  while (calendar.dateOf(new Date(hi)) === today) {
    lo = hi;
    hi += STEP;
    if (hi - start > 27 * 3_600_000) return hi - start; // no day is this long; safety stop
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (calendar.dateOf(new Date(mid)) === today) lo = mid;
    else hi = mid;
  }
  return hi - start;
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "18 Dec 2026" for a calendar date (formatted as a date, never shifted by a time zone). */
export function formatCalendarDate(date: IsoDate): string {
  try {
    return DATE_FORMAT.format(new Date(utcMs(date)));
  } catch {
    return date;
  }
}

/** "2 Dec 2026" for a timestamp, in the browser's (or the given) time zone. */
export function formatLocalDate(timestamp: string, timeZone?: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return timestamp;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone }).format(d);
}
