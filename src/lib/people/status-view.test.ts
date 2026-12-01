import { describe, expect, it } from "vitest";
import { CONTACT_STATUSES, type ContactStatus } from "@/lib/db/constants";
import { groupByStatus, isGroupedByStatus, parseStatusFilter, peopleStatusHref } from "./status-view";

const p = (name: string, contact_status: ContactStatus) => ({ name, contact_status });

describe("status filter from the URL (?status=)", () => {
  it.each(CONTACT_STATUSES)("accepts %s", (status) => {
    expect(parseStatusFilter(status)).toEqual({ status, invalid: null });
  });

  it("ignores case and surrounding spaces", () => {
    expect(parseStatusFilter(" Met ")).toEqual({ status: "met", invalid: null });
    expect(parseStatusFilter("RECOMMENDED")).toEqual({ status: "recommended", invalid: null });
  });

  it("no parameter or an empty one means no filter", () => {
    expect(parseStatusFilter(null)).toEqual({ status: null, invalid: null });
    expect(parseStatusFilter("")).toEqual({ status: null, invalid: null });
    expect(parseStatusFilter("   ")).toEqual({ status: null, invalid: null });
  });

  it.each(["unknown", "met,contacted", "<script>", "identified2", "0"])("reports %j as invalid and filters nothing", (raw) => {
    expect(parseStatusFilter(raw)).toEqual({ status: null, invalid: raw });
  });
});

describe("grouping (?group=status)", () => {
  it("only the exact value enables grouping", () => {
    expect(isGroupedByStatus("status")).toBe(true);
    for (const raw of [null, "", "Status", "1", "true"]) expect(isGroupedByStatus(raw)).toBe(false);
  });

  it("orders groups Identified → Recommended → Contacted → Connected → Met with counts, keeping row order", () => {
    const rows = [
      p("Ann", "met"), p("Ben", "identified"), p("Cid", "connected"), p("Dee", "met"),
      p("Eve", "contacted"), p("Fay", "recommended"), p("Gus", "identified"),
    ];
    const groups = groupByStatus(rows);
    expect(groups.map((g) => g.status)).toEqual([...CONTACT_STATUSES]);
    expect(groups.map((g) => [g.status, g.rows.map((r) => r.name)])).toEqual([
      ["identified", ["Ben", "Gus"]],
      ["recommended", ["Fay"]],
      ["contacted", ["Eve"]],
      ["connected", ["Cid"]],
      ["met", ["Ann", "Dee"]],
    ]);
  });

  it("leaves out empty groups and handles no rows", () => {
    expect(groupByStatus([p("Ann", "met"), p("Ben", "identified")]).map((g) => g.status)).toEqual(["identified", "met"]);
    expect(groupByStatus([])).toEqual([]);
  });
});

it("builds the People link for a status", () => {
  expect(CONTACT_STATUSES.map(peopleStatusHref)).toEqual([
    "/people?status=identified", "/people?status=recommended", "/people?status=contacted",
    "/people?status=connected", "/people?status=met",
  ]);
});
