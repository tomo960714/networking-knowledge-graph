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
    const forJohn = networkingSummary(john.id, data, types);
    expect(forJohn.referredBy).toEqual([{ relationship: recommended, otherId: jane.id, meeting }]);
    expect(forJohn.referred).toEqual([]);
    expect(forJohn.latestMeeting).toBeNull();

    const forJane = networkingSummary(jane.id, data, types);
    // Only typed referral relationships count (not "knows" or a custom label).
    expect(forJane.referred.map((r) => r.otherId)).toEqual([john.id]);
    expect(forJane.referredBy).toEqual([]);
    expect(forJane.latestMeeting?.id).toBe(meeting.id);
    expect(forJane.latestNextSteps).toBe("Contact John\nShare event notes");
  });
});
