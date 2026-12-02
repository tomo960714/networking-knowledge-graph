// @vitest-environment jsdom
/**
 * useLocalToday: the browser's local date, recalculated at local midnight and
 * when the tab gains focus or becomes visible; no date-dependent output while
 * server-rendering. Times are built from LOCAL parts (new Date(y, m, d, …)),
 * so these tests hold in every time zone without changing process.env.TZ.
 */
import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveProvider } from "@/components/autosave/autosave-provider";
import { subscribeLocalDay, useLocalToday } from "@/components/follow-ups/use-local-today";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import { followUp, person, renderWithProviders, workspace } from "./helpers";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/people",
}));
vi.mock("@/app/actions/follow-ups", () => ({
  createFollowUp: vi.fn(), createFollowUps: vi.fn(), findFollowUp: vi.fn(), updateFollowUp: vi.fn(),
  relinkFollowUp: vi.fn(), completeFollowUp: vi.fn(), reopenFollowUp: vi.fn(), deleteFollowUp: vi.fn(),
}));

vi.mock("@/app/actions/entries", () => ({
  createEntry: vi.fn(), updateEntry: vi.fn(), deleteEntry: vi.fn(), deleteTaskKeepChildren: vi.fn(), deleteTaskSubtree: vi.fn(),
}));

const { FollowUpsSection } = await import("@/components/follow-ups/follow-ups-section");

function Today() {
  return <p data-testid="today">{useLocalToday() ?? "unknown"}</p>;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useLocalToday", () => {
  it("changes when local midnight passes, and again the next night", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 58));
    render(<Today />);
    expect(screen.getByTestId("today").textContent).toBe("2026-12-31");
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByTestId("today").textContent).toBe("2026-12-31");
    act(() => vi.advanceTimersByTime(1_500));
    expect(screen.getByTestId("today").textContent).toBe("2027-01-01");
    act(() => vi.advanceTimersByTime(24 * 3_600_000));
    expect(screen.getByTestId("today").textContent).toBe("2027-01-02");
  });

  it("recalculates when the window gains focus or the tab becomes visible (e.g. after sleep)", () => {
    vi.setSystemTime(new Date(2028, 1, 28, 22, 0, 0));
    render(<Today />);
    expect(screen.getByTestId("today").textContent).toBe("2028-02-28");
    // The clock jumps (computer asleep): no timer has fired yet.
    vi.setSystemTime(new Date(2028, 1, 29, 9, 0, 0));
    act(() => window.dispatchEvent(new Event("focus")));
    expect(screen.getByTestId("today").textContent).toBe("2028-02-29");
    vi.setSystemTime(new Date(2028, 2, 1, 9, 0, 0));
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.getByTestId("today").textContent).toBe("2028-03-01");
  });

  it("cleans up its timer and listeners", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 12, 0, 0));
    const onChange = vi.fn();
    const unsubscribe = subscribeLocalDay(onChange);
    expect(vi.getTimerCount()).toBe(1);
    window.dispatchEvent(new Event("focus"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1); // re-armed, not duplicated
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(48 * 3_600_000);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("renders nothing date-dependent on the server", () => {
    expect(renderToString(<Today />)).toContain("unknown");
  });
});

describe("follow-up grouping follows the local date", () => {
  it("a follow-up due today becomes overdue after local midnight", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 23, 59, 0));
    const ada = person({ name: "Ada Example" });
    const fu = followUp({ entity_id: ada.id, title: "Send portfolio link", due_date: "2026-12-02" });
    renderWithProviders(<FollowUpsSection entity={{ id: ada.id, kind: "person", name: ada.name }} />, workspace({ people: [ada], followUps: [fu] }));
    expect(screen.getByRole("button", { name: "Upcoming (1)" })).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.queryByText(/overdue/)).toBeNull();
    act(() => vi.advanceTimersByTime(61_000));
    expect(screen.getByRole("button", { name: "Overdue (1)" })).toBeTruthy();
    expect(screen.getByText("1 day overdue")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Upcoming/ })).toBeNull();
  });

  it("server-rendered HTML has the header but no date-based groups (no hydration mismatch)", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 12, 0, 0));
    const ada = person({ name: "Ada Example" });
    const fu = followUp({ entity_id: ada.id, title: "Send portfolio link", due_date: "2026-12-01" });
    const html = renderToString(
      <AutosaveProvider>
        <WorkspaceProvider initial={workspace({ people: [ada], followUps: [fu] })}>
          <FollowUpsSection entity={{ id: ada.id, kind: "person", name: ada.name }} />
        </WorkspaceProvider>
      </AutosaveProvider>,
    );
    expect(html).toContain("Follow-ups");
    expect(html).toContain("1 open");
    expect(html).not.toContain("Overdue");
    expect(html).not.toContain("overdue");
  });
});
