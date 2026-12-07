/**
 * Calendar-date utility. Time zones are tested through explicit IANA zone
 * calendars (Intl), never by changing process.env.TZ, so the tests are
 * deterministic and safe to run in parallel.
 */
import { describe, expect, it } from "vitest";
import {
  addDays, daysBetween, formatCalendarDate, formatLocalDate, isInWindow, localDateOf, localToday, msUntilNextLocalDay,
  systemCalendar, upcomingWindow, zoneCalendar,
} from "./local-date";

const at = (iso: string) => new Date(iso);
const HOUR = 3_600_000;

describe("localToday", () => {
  it("uses the local calendar date, changing exactly at local midnight", () => {
    const budapest = zoneCalendar("Europe/Budapest"); // UTC+1 in winter
    expect(localToday(at("2026-12-02T22:59:59.999Z"), budapest)).toBe("2026-12-02");
    expect(localToday(at("2026-12-02T23:00:00.000Z"), budapest)).toBe("2026-12-03");
  });

  it("differs between time zones at the same instant (month and year boundaries)", () => {
    const instant = at("2026-12-31T11:30:00Z");
    expect(localToday(instant, zoneCalendar("Pacific/Auckland"))).toBe("2027-01-01"); // UTC+13
    expect(localToday(instant, zoneCalendar("UTC"))).toBe("2026-12-31");
    expect(localToday(at("2027-01-01T07:59:00Z"), zoneCalendar("America/Los_Angeles"))).toBe("2026-12-31");
    expect(localToday(at("2026-04-30T22:30:00Z"), zoneCalendar("Europe/Budapest"))).toBe("2026-05-01"); // UTC+2
  });

  it("the default calendar reads the browser's local date (not UTC)", () => {
    // Built from local parts, so this holds in every time zone.
    expect(localToday(new Date(2028, 1, 29, 23, 59, 59))).toBe("2028-02-29");
    expect(localToday(new Date(2027, 0, 1, 0, 0, 0))).toBe("2027-01-01");
    expect(systemCalendar.dateOf(new Date(2026, 11, 2, 0, 0, 1))).toBe("2026-12-02");
  });
});

describe("localDateOf: the calendar date of a stored timestamp", () => {
  it("maps a timestamp to the date of the given time zone, around local midnight", () => {
    const budapest = zoneCalendar("Europe/Budapest"); // UTC+1 in December
    expect(localDateOf("2026-12-06T22:59:59Z", budapest)).toBe("2026-12-06");
    expect(localDateOf("2026-12-06T23:00:00Z", budapest)).toBe("2026-12-07");
    const newYork = zoneCalendar("America/New_York"); // UTC-5 in December
    expect(localDateOf("2026-12-07T04:59:59Z", newYork)).toBe("2026-12-06");
    expect(localDateOf("2026-12-07T05:00:00Z", newYork)).toBe("2026-12-07");
    // The same instant is a different calendar date in different zones.
    expect(localDateOf("2026-12-07T02:00:00+00:00", budapest)).toBe("2026-12-07");
    expect(localDateOf("2026-12-07T02:00:00+00:00", newYork)).toBe("2026-12-06");
  });

  it("gives null for an unreadable timestamp", () => {
    expect(localDateOf("not a time", zoneCalendar("UTC"))).toBeNull();
  });
});

describe("calendar arithmetic", () => {
  it("handles month and year boundaries and leap years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29"); // leap year
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01"); // not a leap year
    expect(addDays("2100-02-28", 1)).toBe("2100-03-01"); // century: not a leap year
    expect(addDays("2000-02-28", 1)).toBe("2000-02-29"); // divisible by 400
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30"); // across a daylight-saving change
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
  });

  it("counts whole calendar days", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2028-02-01", "2028-03-01")).toBe(29);
    expect(daysBetween("2027-02-01", "2027-03-01")).toBe(28);
    expect(daysBetween("2026-12-02", "2026-11-29")).toBe(-3);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
  });

  it("rejects strings that are not calendar dates", () => {
    expect(() => addDays("2026-1-1", 1)).toThrow(RangeError);
  });
});

describe("upcoming window (dashboard): today and the next six days", () => {
  it("spans seven calendar days, inclusive, across a year boundary", () => {
    const window = upcomingWindow("2026-12-28");
    expect(window).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(isInWindow("2026-12-28", window)).toBe(true);
    expect(isInWindow("2027-01-03", window)).toBe(true);
    expect(isInWindow("2027-01-04", window)).toBe(false);
    expect(isInWindow("2026-12-27", window)).toBe(false);
  });

  it("includes 29 February in a leap year", () => {
    expect(upcomingWindow("2028-02-25")).toEqual({ from: "2028-02-25", to: "2028-03-02" });
    expect(upcomingWindow("2027-02-25")).toEqual({ from: "2027-02-25", to: "2027-03-03" });
  });
});

describe("msUntilNextLocalDay", () => {
  it("is the time to local midnight on an ordinary day", () => {
    expect(msUntilNextLocalDay(at("2026-12-02T23:59:59.000Z"), zoneCalendar("UTC"))).toBe(1000);
    expect(msUntilNextLocalDay(at("2026-12-02T22:00:00.000Z"), zoneCalendar("Europe/Budapest"))).toBe(HOUR);
  });

  it("is 23 hours on the spring-forward day and 25 hours on the fall-back day", () => {
    const budapest = zoneCalendar("Europe/Budapest");
    // 29 March 2026 00:00 local = 28 March 23:00 UTC; the next midnight is 29 March 22:00 UTC.
    expect(msUntilNextLocalDay(at("2026-03-28T23:00:00Z"), budapest)).toBe(23 * HOUR);
    // 25 October 2026 00:00 local = 24 October 22:00 UTC; the next midnight is 25 October 23:00 UTC.
    expect(msUntilNextLocalDay(at("2026-10-24T22:00:00Z"), budapest)).toBe(25 * HOUR);
  });

  it("always finds the FIRST change of date, also in zones whose clocks change at midnight", () => {
    for (const zone of ["America/Santiago", "America/Havana", "Asia/Beirut", "Pacific/Auckland", "Australia/Lord_Howe"]) {
      const calendar = zoneCalendar(zone);
      for (let day = 0; day < 365; day += 3) {
        const now = new Date(Date.UTC(2026, 0, 1) + day * 24 * HOUR + 7 * 60_000 * day);
        const ms = msUntilNextLocalDay(now, calendar);
        const today = calendar.dateOf(now);
        expect(ms).toBeGreaterThan(0);
        expect(ms).toBeLessThanOrEqual(25 * HOUR);
        expect(calendar.dateOf(new Date(now.getTime() + ms))).not.toBe(today);
        expect(calendar.dateOf(new Date(now.getTime() + ms - 1))).toBe(today);
      }
    }
  });
});

describe("formatting", () => {
  it("formats a calendar date without shifting it", () => {
    expect(formatCalendarDate("2026-12-18")).toBe("18 Dec 2026");
    expect(formatCalendarDate("2028-02-29")).toBe("29 Feb 2028");
  });

  it("formats a timestamp in local time", () => {
    expect(formatLocalDate("2026-12-02T23:30:00Z", "Europe/Budapest")).toBe("3 Dec 2026");
    expect(formatLocalDate("2026-12-02T23:30:00Z", "America/New_York")).toBe("2 Dec 2026");
    expect(formatLocalDate("not a date")).toBe("not a date");
  });
});
