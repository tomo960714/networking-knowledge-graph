/**
 * Dashboard derivation: follow-up windows and ordering, the 14-day
 * completion window (time-zone aware), reconnect eligibility and order,
 * recent meetings, recommended contacts and contact status counts.
 * All names and ids are fictional; "today" is passed in.
 */
import { describe, expect, it } from "vitest";
import { zoneCalendar } from "@/lib/dates/local-date";
import type { FollowUpRow, NoteRow, PersonRow, RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import { BUILTIN_TYPES } from "../../../tests/ui/helpers";
import {
  dashboardPlacement, deriveDatedDashboard, derivePeopleOverview, completedWindowStart, RECENT_MEETING_COUNT,
} from "./derive";

const UTC = zoneCalendar("UTC");
const TODAY = "2026-12-07";
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const T = "2026-01-01T00:00:00Z";

const person = (name: string, contact_status: PersonRow["contact_status"] = "identified", p: Partial<PersonRow> = {}): PersonRow => ({
  id: id(), kind: "person", owner_id: "u", name, job_title: null, linkedin_url: null, contact_status,
  is_career_inspiration: false, is_networking_contact: false, created_at: T, updated_at: T, ...p,
});
const fu = (p: Partial<FollowUpRow> = {}): FollowUpRow => ({
  id: id(), owner_id: "u", entity_id: "e", entity_kind: "person", title: "Follow up", description: null,
  due_date: null, is_completed: false, completed_at: null, meeting_note_id: null, meeting_person_id: null,
  meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});
const meeting = (who: PersonRow, note_date: string, p: Partial<NoteRow> = {}): NoteRow => ({
  id: id(), owner_id: "u", entity_id: who.id, entity_kind: "person", kind: "meeting", note_date,
  body: null, topics: "Catch-up", recommendations: null, takeaways: null, next_steps: null, created_at: T, updated_at: T, ...p,
});
const plainNote = (who: PersonRow, note_date: string) => ({ ...meeting(who, note_date), kind: "note" as const, topics: null });
const rel = (source: { id: string }, target: { id: string }, key: string, p: Partial<RelationshipRow> = {}): RelationshipRow => ({
  id: id(), owner_id: "u", source_id: source.id, source_kind: "person", target_id: target.id, target_kind: "person",
  type_id: `type-${key}`, custom_label: null, is_directed: true, description: null, confidence: "hypothesis",
  source_note_id: null, source_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});
const typesById = new Map<string, RelationshipTypeRow>(BUILTIN_TYPES.map((t) => [t.id, t]));
const dated = (p: { people?: PersonRow[]; notes?: NoteRow[]; followUps?: FollowUpRow[] }, today = TODAY) =>
  deriveDatedDashboard({ people: p.people ?? [], notes: p.notes ?? [], followUps: p.followUps ?? [] }, today, UTC);
const titles = (rows: FollowUpRow[]) => rows.map((r) => r.title);

// --- Follow-up sections --------------------------------------------------------------

describe("follow-up sections", () => {
  it("an empty workspace gives empty sections", () => {
    const d = dated({});
    expect(d.followUps).toEqual({ overdue: [], upcoming: [], undated: [], completed: [] });
    expect(d.later).toBe(0);
    expect(d.reconnect).toEqual([]);
    expect(d.recentMeetings).toEqual([]);
    expect(d.window).toEqual({ from: "2026-12-07", to: "2026-12-13" });
  });

  it("overdue: yesterday is overdue, today is not; completed follow-ups never are", () => {
    const d = dated({ followUps: [
      fu({ title: "yesterday", due_date: "2026-12-06" }),
      fu({ title: "today", due_date: "2026-12-07" }),
      fu({ title: "done long ago", due_date: "2026-11-01", is_completed: true, completed_at: "2026-11-02T10:00:00Z" }),
    ] });
    expect(titles(d.followUps.overdue)).toEqual(["yesterday"]);
    expect(titles(d.followUps.upcoming)).toEqual(["today"]);
  });

  it("next 7 days: today and +6 are in, +7 only counts as later", () => {
    const d = dated({ followUps: [
      fu({ title: "+6", due_date: "2026-12-13" }),
      fu({ title: "today", due_date: "2026-12-07" }),
      fu({ title: "+7", due_date: "2026-12-14" }),
      fu({ title: "+40", due_date: "2027-01-16" }),
    ] });
    expect(titles(d.followUps.upcoming)).toEqual(["today", "+6"]);
    expect(d.later).toBe(2);
  });

  it("includes follow-ups of tasks, companies and people", () => {
    const d = dated({ followUps: [
      fu({ title: "task", entity_kind: "task", due_date: "2026-12-01" }),
      fu({ title: "company", entity_kind: "company", due_date: "2026-12-02" }),
      fu({ title: "person", entity_kind: "person", due_date: "2026-12-03" }),
    ] });
    expect(d.followUps.overdue.map((r) => r.entity_kind)).toEqual(["task", "company", "person"]);
  });

  it("sorts deterministically: due date, then creation, then id (as in the Overview)", () => {
    const a = fu({ title: "b-created-later", due_date: "2026-12-01", created_at: "2026-11-02T00:00:00Z" });
    const b = fu({ title: "a-created-first", due_date: "2026-12-01", created_at: "2026-11-01T00:00:00Z" });
    const c = fu({ title: "earliest", due_date: "2026-11-20" });
    const tieX = fu({ id: "00000000-0000-4000-8000-0000000000ff", title: "tie-ff", due_date: "2026-12-02" });
    const tieY = fu({ id: "00000000-0000-4000-8000-0000000000aa", title: "tie-aa", due_date: "2026-12-02" });
    expect(titles(dated({ followUps: [a, tieX, b, tieY, c] }).followUps.overdue)).toEqual([
      "earliest", "a-created-first", "b-created-later", "tie-aa", "tie-ff",
    ]);
  });

  it("no due date: open ones only, oldest first", () => {
    const d = dated({ followUps: [
      fu({ title: "newer", created_at: "2026-11-05T00:00:00Z" }),
      fu({ title: "older", created_at: "2026-11-01T00:00:00Z" }),
      fu({ title: "done", is_completed: true, completed_at: "2026-12-07T08:00:00Z" }),
    ] });
    expect(titles(d.followUps.undated)).toEqual(["older", "newer"]);
  });

  it("recently completed: today and −13 are in, −14 is out; newest first; reopened ones are open again", () => {
    expect(completedWindowStart(TODAY)).toBe("2026-11-24");
    const d = dated({ followUps: [
      fu({ title: "-13", is_completed: true, completed_at: "2026-11-24T00:00:00Z" }),
      fu({ title: "today", is_completed: true, completed_at: "2026-12-07T09:00:00Z" }),
      fu({ title: "-14", is_completed: true, completed_at: "2026-11-23T23:59:59Z" }),
      fu({ title: "reopened", is_completed: false, completed_at: null, due_date: "2026-12-08" }),
    ] });
    expect(titles(d.followUps.completed)).toEqual(["today", "-13"]);
    expect(titles(d.followUps.upcoming)).toEqual(["reopened"]);
  });

  it("a completion on a future local date is left out; later today (a skewed clock) still counts", () => {
    const d = dated({ followUps: [
      fu({ title: "tomorrow", is_completed: true, completed_at: "2026-12-08T00:00:01Z" }),
      fu({ title: "later today", is_completed: true, completed_at: "2026-12-07T23:59:00Z" }),
    ] });
    expect(titles(d.followUps.completed)).toEqual(["later today"]);
  });

  it("the completion date depends on the local time zone, near midnight", () => {
    const row = fu({ is_completed: true, completed_at: "2026-11-23T23:30:00Z" });
    // UTC: 23 Nov (outside the window). Budapest (UTC+1): 24 Nov (inside).
    expect(dashboardPlacement(row, TODAY, UTC)).toBe("hidden");
    expect(dashboardPlacement(row, TODAY, zoneCalendar("Europe/Budapest"))).toBe("completed");
    // New York (UTC−5): a completion at 03:00 UTC on 8 Dec is still 7 Dec there.
    const early = fu({ is_completed: true, completed_at: "2026-12-08T03:00:00Z" });
    expect(dashboardPlacement(early, TODAY, UTC)).toBe("hidden");
    expect(dashboardPlacement(early, TODAY, zoneCalendar("America/New_York"))).toBe("completed");
  });

  it("placement covers every case", () => {
    expect(dashboardPlacement(fu({ due_date: "2026-12-06" }), TODAY, UTC)).toBe("overdue");
    expect(dashboardPlacement(fu({ due_date: "2026-12-13" }), TODAY, UTC)).toBe("upcoming");
    expect(dashboardPlacement(fu({ due_date: "2026-12-14" }), TODAY, UTC)).toBe("later");
    expect(dashboardPlacement(fu(), TODAY, UTC)).toBe("undated");
    expect(dashboardPlacement(fu({ is_completed: true, completed_at: null }), TODAY, UTC)).toBe("hidden");
  });

  it("the windows move with today (midnight rollover)", () => {
    const rows = [fu({ title: "due 7 Dec", due_date: "2026-12-07" }), fu({ title: "due 14 Dec", due_date: "2026-12-14" })];
    const before = dated({ followUps: rows }, "2026-12-07");
    const after = dated({ followUps: rows }, "2026-12-08");
    expect(titles(before.followUps.upcoming)).toEqual(["due 7 Dec"]);
    expect(titles(after.followUps.overdue)).toEqual(["due 7 Dec"]);
    expect(titles(after.followUps.upcoming)).toEqual(["due 14 Dec"]);
    expect(after.later).toBe(0);
  });
});

// --- Reconnect suggestions ------------------------------------------------------------

describe("reconnect suggestions", () => {
  const names = (d: ReturnType<typeof dated>) => d.reconnect.map((r) => r.person.name);

  it("only Connected and Met people", () => {
    const people = (["identified", "recommended", "contacted", "connected", "met"] as const).map((s) => person(s, s));
    expect(names(dated({ people }))).toEqual(["connected", "met"]);
  });

  it("the 90-day boundary: 89 days is too recent, 90 and 91 qualify", () => {
    const p89 = person("Eighty-nine", "met");
    const p90 = person("Ninety", "met");
    const p91 = person("Ninety-one", "connected");
    const d = dated({ people: [p89, p90, p91], notes: [
      meeting(p89, "2026-09-09"), meeting(p90, "2026-09-08"), meeting(p91, "2026-09-07"),
    ] });
    expect(names(d)).toEqual(["Ninety-one", "Ninety"]);
    expect(d.reconnect.map((r) => r.daysSince)).toEqual([91, 90]);
  });

  it("uses the LATEST of several meetings", () => {
    const p = person("Several", "met");
    const d = dated({ people: [p], notes: [meeting(p, "2026-01-01"), meeting(p, "2026-11-30"), meeting(p, "2026-05-01")] });
    expect(d.reconnect).toEqual([]);
  });

  it("people without a meeting are suggested as 'No meeting recorded', without a date", () => {
    const p = person("Never Met", "connected");
    const [s] = dated({ people: [p] }).reconnect;
    expect(s).toMatchObject({ lastMeeting: null, daysSince: null });
  });

  it("ordinary notes neither count as contact nor block; the latest is kept as context", () => {
    const p = person("Noted", "met");
    const old = meeting(p, "2026-01-10");
    const recentNote = plainNote(p, "2026-12-05");
    const [s] = dated({ people: [p], notes: [old, recentNote] }).reconnect;
    expect(s.lastMeeting!.id).toBe(old.id);
    expect(s.latestNote!.id).toBe(recentNote.id);
  });

  it("an open follow-up linked to the person excludes them, dated or not; completed ones do not", () => {
    const dated1 = person("Dated", "met");
    const undated = person("Undated", "met");
    const completed = person("Completed", "met");
    const d = dated({ people: [dated1, undated, completed], followUps: [
      fu({ entity_id: dated1.id, due_date: "2027-03-01" }),
      fu({ entity_id: undated.id }),
      fu({ entity_id: completed.id, is_completed: true, completed_at: "2026-12-01T10:00:00Z" }),
    ] });
    expect(names(d)).toEqual(["Completed"]);
  });

  it("a follow-up from the person's meeting but linked elsewhere does not exclude them", () => {
    const p = person("Origin", "met");
    const m = meeting(p, "2026-01-05");
    const d = dated({ people: [p], notes: [m], followUps: [
      fu({ entity_id: "some-company", entity_kind: "company", meeting_note_id: m.id, meeting_person_id: p.id }),
    ] });
    expect(names(d)).toEqual(["Origin"]);
  });

  it("a future-dated meeting makes the person ineligible", () => {
    const p = person("Planned", "met");
    const d = dated({ people: [p], notes: [meeting(p, "2025-01-01"), meeting(p, "2027-01-15")] });
    expect(d.reconnect).toEqual([]);
  });

  it("orders oldest meeting first, then people without meetings alphabetically, ids breaking ties", () => {
    const a = person("Zed Older", "met");
    const b = person("Amy Newer", "met");
    const c = person("bea none", "connected");
    const d1 = person("Al None", "connected");
    const twinA = person("Twin", "met", { id: "00000000-0000-4000-8000-0000000000bb" });
    const twinB = person("Twin", "met", { id: "00000000-0000-4000-8000-0000000000aa" });
    const d = dated({ people: [c, b, twinA, a, d1, twinB], notes: [meeting(a, "2025-06-01"), meeting(b, "2026-01-01")] });
    expect(d.reconnect.map((r) => r.person.id)).toEqual([a.id, b.id, d1.id, c.id, twinB.id, twinA.id]);
  });
});

// --- Recent meetings ---------------------------------------------------------------------

describe("recent meetings", () => {
  it("the five newest meetings dated today or earlier; ordinary and future ones excluded", () => {
    const p = person("Met Often", "met");
    const notes = [
      ...["2026-12-07", "2026-12-01", "2026-11-20", "2026-11-10", "2026-10-01", "2026-09-01"].map((d) => meeting(p, d)),
      plainNote(p, "2026-12-06"),
      meeting(p, "2026-12-20"),
    ];
    const d = dated({ people: [p], notes });
    expect(d.recentMeetings).toHaveLength(RECENT_MEETING_COUNT);
    expect(d.recentMeetings.map((m) => m.note.note_date)).toEqual(["2026-12-07", "2026-12-01", "2026-11-20", "2026-11-10", "2026-10-01"]);
    expect(d.recentMeetings.every((m) => m.note.kind === "meeting" && m.person.id === p.id)).toBe(true);
    expect(d.futureMeetings).toBe(1);
  });

  it("same date: newer creation first, then id; updated_at is ignored", () => {
    const p = person("Same Day", "met");
    const first = meeting(p, "2026-12-01", { created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-07T00:00:00Z" });
    const second = meeting(p, "2026-12-01", { created_at: "2026-12-01T09:00:00Z" });
    const tieA = meeting(p, "2026-11-01", { id: "00000000-0000-4000-8000-0000000000aa" });
    const tieB = meeting(p, "2026-11-01", { id: "00000000-0000-4000-8000-0000000000bb" });
    expect(dated({ people: [p], notes: [first, tieB, second, tieA] }).recentMeetings.map((m) => m.note.id)).toEqual([
      second.id, first.id, tieA.id, tieB.id,
    ]);
  });
});

// --- People overview ------------------------------------------------------------------------

describe("people overview", () => {
  const overview = (p: { people?: PersonRow[]; notes?: NoteRow[]; relationships?: RelationshipRow[] }) =>
    derivePeopleOverview({ tasks: [], companies: [], people: p.people ?? [], notes: p.notes ?? [], relationships: p.relationships ?? [] }, typesById);

  it("detects a completely empty workspace", () => {
    expect(overview({}).isEmptyWorkspace).toBe(true);
    expect(overview({ people: [person("Someone")] }).isEmptyWorkspace).toBe(false);
    expect(derivePeopleOverview({ tasks: [], companies: [], people: [], notes: [], relationships: [] }, typesById).totalPeople).toBe(0);
  });

  it("counts every status, zeros included", () => {
    const o = overview({ people: [person("a", "met"), person("b", "met"), person("c", "recommended")] });
    expect(o.statusCounts).toEqual([
      { status: "identified", count: 0 }, { status: "recommended", count: 1 }, { status: "contacted", count: 0 },
      { status: "connected", count: 0 }, { status: "met", count: 2 },
    ]);
    expect(o.totalPeople).toBe(3);
  });

  it("recommended contacts: only status Recommended; incoming referrals only", () => {
    const noor = person("Noor", "met");
    const mila = person("Mila", "recommended");
    const other = person("Other", "contacted");
    const o = overview({ people: [noor, mila, other], relationships: [
      rel(noor, mila, "recommended"),
      rel(mila, noor, "recommended"), // outgoing from Mila: not context
      rel(noor, mila, "knows", { is_directed: false }), // not a referral
      rel(noor, other, "recommended"),
    ] });
    expect(o.recommended.map((r) => r.person.name)).toEqual(["Mila"]);
    expect(o.recommended[0].referrals.map((r) => [r.referrerId, r.kind])).toEqual([[noor.id, "recommended"]]);
  });

  it("orders by newest referral (meeting date, else creation date), then people without one alphabetically", () => {
    const noor = person("Noor", "met");
    const viaMeeting = person("Via Meeting", "recommended");
    const viaCreation = person("Via Creation", "recommended");
    const older = person("Older", "recommended");
    const zoe = person("zoe none", "recommended");
    const ann = person("Ann none", "recommended");
    const m = meeting(noor, "2026-12-03");
    const o = overview({ people: [zoe, older, viaCreation, ann, viaMeeting, noor], notes: [m], relationships: [
      // Created long ago but from a meeting on 3 Dec → 3 Dec.
      rel(noor, viaMeeting, "recommended", { source_note_id: m.id, created_at: "2026-01-01T00:00:00Z" }),
      // No meeting: its creation date (2 Dec) counts; updated_at (later) is ignored.
      rel(noor, viaCreation, "introduced_me_to", { created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-07T10:00:00Z" }),
      rel(noor, older, "recommended", { created_at: "2026-11-01T10:00:00Z" }),
    ] });
    expect(o.recommended.map((r) => r.person.name)).toEqual(["Via Meeting", "Via Creation", "Older", "Ann none", "zoe none"]);
    expect(o.recommended[0].referrals[0]).toMatchObject({ dateKey: "2026-12-03", meeting: { id: m.id } });
    expect(o.recommended[1].referrals[0]).toMatchObject({ dateKey: "2026-12-02", kind: "introduced" });
  });

  it("same referral date: the later-created relationship wins", () => {
    const noor = person("Noor", "met");
    const early = person("Early", "recommended");
    const late = person("Late", "recommended");
    const o = overview({ people: [early, late, noor], relationships: [
      rel(noor, early, "recommended", { created_at: "2026-12-02T08:00:00Z" }),
      rel(noor, late, "recommended", { created_at: "2026-12-02T18:00:00Z" }),
    ] });
    expect(o.recommended.map((r) => r.person.name)).toEqual(["Late", "Early"]);
  });
});
