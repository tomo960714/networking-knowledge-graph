/** Pure meeting helpers: labels, eligible meetings, linked relationships, networking summary. */
import { describe, expect, it } from "vitest";
import {
  eligibleMeetings, firstLine, formatNoteDate, meetingLabel, networkingSummary, relationshipsFromMeeting,
} from "@/lib/meetings/meetings";
import { BUILTIN_TYPES, company, note, person, relationship } from "../ui/helpers";

const types = new Map(BUILTIN_TYPES.map((t) => [t.id, t]));
const typeId = (key: string) => BUILTIN_TYPES.find((t) => t.key === key)!.id;

describe("meeting labels", () => {
  it("uses the date and the first line of topics, with a fallback", () => {
    expect(formatNoteDate("2026-11-15")).toBe("15 Nov 2026");
    expect(meetingLabel({ note_date: "2026-11-15", topics: "\n- Open-source tooling\n- Events" })).toBe(
      "15 Nov 2026 — Open-source tooling",
    );
    expect(meetingLabel({ note_date: "2026-11-15", topics: "  " })).toBe("Meeting — 15 Nov 2026");
    expect(meetingLabel({ note_date: "2026-11-15", topics: null })).toBe("Meeting — 15 Nov 2026");
    expect(firstLine("x".repeat(100))!.length).toBe(60);
  });
});

describe("eligible meetings", () => {
  it("offers only meeting notes of the source person, newest first", () => {
    const jane = person({ name: "Jane" });
    const john = person({ name: "John" });
    const older = note({ entity_id: jane.id, kind: "meeting", note_date: "2026-10-01" });
    const newer = note({ entity_id: jane.id, kind: "meeting", note_date: "2026-11-15" });
    const plain = note({ entity_id: jane.id, kind: "note" });
    const johns = note({ entity_id: john.id, kind: "meeting" });
    const notes = [older, plain, johns, newer];
    expect(eligibleMeetings(notes, jane).map((n) => n.id)).toEqual([newer.id, older.id]);
    expect(eligibleMeetings(notes, john).map((n) => n.id)).toEqual([johns.id]);
    expect(eligibleMeetings(notes, company())).toEqual([]);
  });
});

describe("relationships and the networking summary", () => {
  const jane = person({ name: "Jane" });
  const john = person({ name: "John" });
  const acme = company({ name: "Acme" });
  const meeting = note({ entity_id: jane.id, kind: "meeting", note_date: "2026-11-15", next_steps: "Contact John\nShare event notes" });
  const earlier = note({ entity_id: jane.id, kind: "meeting", note_date: "2026-10-01", next_steps: "Old step" });
  const recommended = relationship({ source_id: jane.id, target_id: john.id, type_id: typeId("recommended"), custom_label: null, source_note_id: meeting.id });
  const introduced = relationship({ source_id: jane.id, target_id: acme.id, target_kind: "company", type_id: null, custom_label: "Introduced me to" });
  const knows = relationship({ source_id: john.id, target_id: jane.id, type_id: typeId("knows"), custom_label: null, is_directed: false });
  const data = { notes: [earlier, meeting], relationships: [recommended, introduced, knows] };

  it("finds the relationships recorded from a meeting", () => {
    expect(relationshipsFromMeeting(data.relationships, meeting.id)).toEqual([recommended]);
    expect(relationshipsFromMeeting(data.relationships, earlier.id)).toEqual([]);
  });

  it("summarises referrals in both directions, the latest meeting and its next steps", () => {
    const forJohn = networkingSummary(john.id, data, types, "2026-12-01");
    expect(forJohn.referredBy).toEqual([{ relationship: recommended, otherId: jane.id, meeting }]);
    expect(forJohn.referred).toEqual([]);
    expect(forJohn.latestMeeting).toBeNull();

    const forJane = networkingSummary(jane.id, data, types, "2026-12-01");
    // Only typed referral relationships count (not "knows" or a custom label).
    expect(forJane.referred.map((r) => r.otherId)).toEqual([john.id]);
    expect(forJane.referredBy).toEqual([]);
    expect(forJane.latestMeeting?.id).toBe(meeting.id);
    expect(forJane.latestNextSteps).toBe("Contact John\nShare event notes");
  });
});

describe("the networking summary's latest meeting is dated today or earlier (C1)", () => {
  const jane = person({ name: "Jane" });
  const john = person({ name: "John" });
  const TODAY = "2026-12-07";
  const meeting = (note_date: string, p: Parameters<typeof note>[0] = {}) =>
    note({ entity_id: jane.id, kind: "meeting", note_date, next_steps: `Steps of ${note_date}`, ...p });
  const latest = (notes: ReturnType<typeof note>[], today: string | null = TODAY) =>
    networkingSummary(jane.id, { notes, relationships: [] }, types, today);

  it("empty history: no meeting, no next steps", () => {
    expect(latest([])).toMatchObject({ latestMeeting: null, latestNextSteps: null });
    // Other people's meetings and ordinary notes never count.
    const notes = [note({ entity_id: john.id, kind: "meeting", note_date: "2026-12-01" }), note({ entity_id: jane.id, kind: "note", note_date: "2026-12-01" })];
    expect(latest(notes).latestMeeting).toBeNull();
  });

  it("past-only history: the newest past meeting and its next steps", () => {
    const older = meeting("2026-10-01");
    const newer = meeting("2026-11-15");
    expect(latest([older, newer])).toMatchObject({ latestMeeting: newer, latestNextSteps: "Steps of 2026-11-15" });
  });

  it("a meeting dated today counts as the most recent meeting", () => {
    const past = meeting("2026-11-15");
    const today = meeting(TODAY);
    expect(latest([past, today]).latestMeeting).toBe(today);
  });

  it("future-only history: no meeting is presented as having happened", () => {
    const summary = latest([meeting("2026-12-08"), meeting("2027-01-15")]);
    expect(summary).toMatchObject({ latestMeeting: null, latestNextSteps: null });
  });

  it("mixed history: a newer future meeting does not replace the latest past one", () => {
    const past = meeting("2026-11-15");
    const future = meeting("2026-12-20", { next_steps: "Future step" });
    const summary = latest([future, past]);
    expect(summary.latestMeeting).toBe(past);
    expect(summary.latestNextSteps).toBe("Steps of 2026-11-15");
  });

  it("while today's date is unknown (server rendering), no meeting is chosen", () => {
    expect(latest([meeting("2026-11-15")], null)).toMatchObject({ latestMeeting: null, latestNextSteps: null });
  });

  it("same-date meetings are ordered deterministically: creation time, then id", () => {
    const early = meeting("2026-11-15", { created_at: "2026-11-15T08:00:00Z" });
    const late = meeting("2026-11-15", { created_at: "2026-11-15T09:00:00Z" });
    expect(latest([late, early]).latestMeeting).toBe(late);
    expect(latest([early, late]).latestMeeting).toBe(late);
    const a = meeting("2026-11-15", { id: "00000000-0000-4000-8000-00000000000a", created_at: "2026-11-15T08:00:00Z" });
    const b = meeting("2026-11-15", { id: "00000000-0000-4000-8000-00000000000b", created_at: "2026-11-15T08:00:00Z" });
    expect(latest([b, a]).latestMeeting).toBe(a);
    expect(latest([a, b]).latestMeeting).toBe(a);
  });

  it("referrals do not depend on today", () => {
    const future = meeting("2026-12-20");
    const rec = relationship({ source_id: jane.id, target_id: john.id, type_id: typeId("recommended"), custom_label: null, source_note_id: future.id });
    const data = { notes: [future], relationships: [rec] };
    const forJohn = [null, "2026-01-01", TODAY].map((today) => networkingSummary(john.id, data, types, today));
    for (const s of forJohn) expect(s.referredBy).toEqual([{ relationship: rec, otherId: jane.id, meeting: future }]);
    const forJane = [null, TODAY].map((today) => networkingSummary(jane.id, data, types, today));
    for (const s of forJane) expect(s.referred.map((r) => r.otherId)).toEqual([john.id]);
  });
});
