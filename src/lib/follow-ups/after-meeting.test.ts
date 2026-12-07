/**
 * The after-meeting follow-up model: default selection, the 50-item limit,
 * duplicate categories and acknowledgement keys, batch building (ids kept,
 * generated only for a valid batch, meeting reference on every item),
 * error mapping, referrers and recommendation matching. Fictional data.
 */
import { describe, expect, it } from "vitest";
import type { FollowUpRow, NoteRow, RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";
import { recommendationMatches, recommendationsFromMeeting } from "@/lib/relationships/recommendations";
import type { EntryRef } from "@/lib/workspace/types";
import {
  BATCH_LIMIT, batchDuplicates, buildBatch, clearSelection, duplicatesAckKey, editRow, eligibleReferrers, errorsByRow,
  findReferrerRow, initialRows, manualRow, referralPhrase, referrerRow, rowErrors, selectAll, selectionInfo,
  thankYouTitle, toggleRow, type DraftRow,
} from "./after-meeting";
import { parseNextSteps } from "./parse-next-steps";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = "2026-12-01T10:00:00Z";
const NOOR: EntryRef = { id: id(1), kind: "person", name: "Noor Halvorsen" };
const TEO: EntryRef = { id: id(2), kind: "person", name: "Teo Brandt" };
const ACME: EntryRef = { id: id(3), kind: "company", name: "Quillfeather Labs" };
const MEETING = { id: id(10), entity_id: NOOR.id };
const OTHER_MEETING = id(11);

const followUp = (p: Partial<FollowUpRow>): FollowUpRow => ({
  id: id(500 + Math.floor(Math.random() * 400)), owner_id: "u", entity_id: NOOR.id, entity_kind: "person", title: "x",
  description: null, due_date: null, is_completed: false, completed_at: null, meeting_note_id: null, meeting_person_id: null,
  meeting_note_kind: "meeting", created_at: T, updated_at: T, ...p,
});

let k = 0;
const makeKey = () => `k${++k}`;
const exists = () => true;
const all = () => true;
const rowsFor = (text: string, followUps: FollowUpRow[] = []) =>
  initialRows(parseNextSteps(text), NOOR, { meetingId: MEETING.id, followUps }, makeKey);

describe("default selection", () => {
  it("selects valid suggestions when the meeting has no follow-ups; links them to the meeting's person", () => {
    const rows = rowsFor("- Email Noor\n- Book the demo");
    expect(rows.map((r) => [r.title, r.selected, r.entity?.id, r.id])).toEqual([
      ["Email Noor", true, NOOR.id, null], ["Book the demo", true, NOOR.id, null],
    ]);
  });

  it("selects nothing when the meeting already has follow-ups", () => {
    const rows = rowsFor("- Email Noor\n- Book the demo", [followUp({ meeting_note_id: MEETING.id, meeting_person_id: NOOR.id, title: "Other" })]);
    expect(rows.every((r) => !r.selected)).toBe(true);
  });

  it("does not select suggestions matching an existing follow-up, headings or invalid ones", () => {
    const huge = `Write ${"words ".repeat(2100)}`; // description over 10,000 characters
    const rows = rowsFor(`Plan:\n- Email Noor\n- Book the demo\n${huge}`, [followUp({ title: "email noor!" })]);
    expect(rows.map((r) => [r.title.slice(0, 12), r.selected])).toEqual([
      ["Plan:", false], ["Email Noor", false], ["Book the dem", true], ["Write words ", false],
    ]);
    expect(rowErrors(rows[3], exists).description).toMatch(/10,000/);
  });

  it("with more than 50 suggestions, selects none (never silently the first 50)", () => {
    const text = Array.from({ length: 51 }, (_, i) => `- Step ${i + 1}`).join("\n");
    const rows = rowsFor(text);
    expect(rows).toHaveLength(51);
    expect(rows.every((r) => !r.selected)).toBe(true);
    const exactly50 = rowsFor(Array.from({ length: 50 }, (_, i) => `- Step ${i + 1}`).join("\n"));
    expect(exactly50.every((r) => r.selected)).toBe(true);
  });
});

describe("selection and the batch limit", () => {
  const many = () => rowsFor(Array.from({ length: 55 }, (_, i) => `- Step ${i + 1}`).join("\n"));

  it("Select all does nothing beyond the limit; clearing always works", () => {
    const rows = many();
    expect(selectionInfo(rows, all)).toMatchObject({ selected: 0, selectable: 55, canSelectAll: false, canSelectMore: true });
    expect(selectAll(rows, all).filter((r) => r.selected)).toHaveLength(0);
    const few = rowsFor("- A\n- B\n- C").map((r) => ({ ...r, selected: false }));
    expect(selectAll(few, all).every((r) => r.selected)).toBe(true);
    expect(clearSelection(selectAll(few, all), all).every((r) => !r.selected)).toBe(true);
  });

  it("individual selection stops at 50; unselecting is always possible", () => {
    let rows = many();
    for (const r of rows.slice(0, 50)) rows = toggleRow(rows, r.key, all);
    expect(selectionInfo(rows, all)).toMatchObject({ selected: 50, canSelectMore: false });
    const refused = toggleRow(rows, rows[52].key, all);
    expect(refused.filter((r) => r.selected)).toHaveLength(BATCH_LIMIT);
    expect(refused[52].selected).toBe(false);
    const fewer = toggleRow(rows, rows[0].key, all);
    expect(selectionInfo(fewer, all).selected).toBe(49);
  });

  it("rows that are not selectable (created, frozen) are not counted or changed", () => {
    const rows = rowsFor("- A\n- B");
    const isSelectable = (r: DraftRow) => r.key !== rows[0].key;
    expect(selectionInfo(rows, isSelectable).selectable).toBe(1);
    expect(clearSelection(rows, isSelectable)[0].selected).toBe(true);
    expect(toggleRow(rows, rows[0].key, isSelectable)[0].selected).toBe(true);
  });

  it("an edit marks the row as changed", () => {
    const [row] = rowsFor("- A");
    expect(row.edited).toBe(false);
    expect(editRow(row, { title: "A!" })).toMatchObject({ title: "A!", edited: true });
  });
});

describe("duplicate warnings", () => {
  const row = (title: string, entity: EntryRef = NOOR, p: Partial<DraftRow> = {}): DraftRow => ({
    ...manualRow(makeKey(), entity), title, ...p,
  });

  it("matching follow-up from this meeting — open or completed, on ANY linked entry", () => {
    const open = followUp({ title: "Send the deck", meeting_note_id: MEETING.id, entity_id: TEO.id });
    const done = followUp({ title: "send the deck.", meeting_note_id: MEETING.id, is_completed: true });
    const r = row("Send the deck");
    const d = batchDuplicates([r], [open, done], MEETING.id).get(r.key)!;
    expect(d.fromMeeting.map((f) => f.id).sort()).toEqual([open.id, done.id].sort());
    expect(d.onEntry).toEqual([]);
  });

  it("possible duplicate on the linked entry — open only, and not when it is from this meeting", () => {
    const open = followUp({ title: "Send the deck", meeting_note_id: OTHER_MEETING });
    const completed = followUp({ title: "Send the deck", is_completed: true });
    const otherEntry = followUp({ title: "Send the deck", entity_id: ACME.id, entity_kind: "company" });
    const r = row("Send the deck");
    const d = batchDuplicates([r], [open, completed, otherEntry], MEETING.id).get(r.key)!;
    expect(d.onEntry.map((f) => f.id)).toEqual([open.id]);
    expect(d.fromMeeting).toEqual([]);
  });

  it("same title on different linked entries within the batch is not a batch duplicate", () => {
    const a = row("Send the deck", NOOR);
    const b = row("SEND the deck!", NOOR);
    const c = row("Send the deck", TEO);
    const w = batchDuplicates([a, b, c], [], MEETING.id);
    expect(w.get(a.key)!.inBatch).toEqual([b.key]);
    expect(w.get(b.key)!.inBatch).toEqual([a.key]);
    expect(w.get(c.key)!.inBatch).toEqual([]);
  });

  it("empty normalized titles and the batch's own ids match nothing", () => {
    const own = followUp({ id: id(700), title: "Call Teo", meeting_note_id: MEETING.id });
    const r = row("Call Teo", NOOR, { id: id(700) });
    expect(batchDuplicates([r], [own], MEETING.id, new Set([id(700)])).get(r.key)!.fromMeeting).toEqual([]);
    const blank = row("?!");
    expect(batchDuplicates([blank, row("...")], [followUp({ title: "!!" })], MEETING.id).get(blank.key)).toEqual({ fromMeeting: [], onEntry: [], inBatch: [] });
  });

  it("the acknowledgement key changes when a title, linked entry or the matches change", () => {
    const existing = followUp({ title: "Send the deck", meeting_note_id: MEETING.id });
    const r = row("Send the deck");
    const key = (rows: DraftRow[], fus: FollowUpRow[]) => duplicatesAckKey(rows, batchDuplicates(rows, fus, MEETING.id));
    const base = key([r], [existing]);
    expect(base).not.toBe("");
    expect(key([r], [existing])).toBe(base);
    expect(key([{ ...r, title: "Send the deck v2" }], [existing])).toBe(""); // no warning any more
    expect(key([{ ...r, title: "send THE deck" }], [existing])).toBe(base); // same normalized title and match
    expect(key([{ ...r, entity: TEO }], [existing])).not.toBe(base);
    expect(key([r], [existing, followUp({ title: "Send the deck", meeting_note_id: MEETING.id })])).not.toBe(base);
  });
});

describe("building the batch", () => {
  const ids = () => {
    let n = 800;
    return () => id(++n);
  };

  it("validates every selected row first; no id is generated for an invalid batch", () => {
    const rows = [{ ...manualRow("a", NOOR), title: "Valid" }, { ...manualRow("b", NOOR), title: "  " }];
    let made = 0;
    const result = buildBatch(rows, ["a", "b"], MEETING, () => { made++; return id(1); }, exists);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toEqual({ b: { title: "Required" } });
    expect(made).toBe(0);
  });

  it("refuses an empty selection and more than 50", () => {
    expect(buildBatch([], [], MEETING, ids(), exists)).toMatchObject({ ok: false, message: "Select at least one follow-up." });
    const rows = Array.from({ length: 51 }, (_, i) => ({ ...manualRow(`r${i}`, NOOR), title: `T${i}` }));
    expect(buildBatch(rows, rows.map((r) => r.key), MEETING, ids(), exists)).toMatchObject({ ok: false, message: "Select at most 50 follow-ups at a time." });
  });

  it("generates ids once, keeps existing ids and carries the originating meeting on every item", () => {
    const rows = [
      { ...manualRow("a", NOOR), title: " Email Noor ", description: "Details", due_date: "2027-01-05" },
      { ...manualRow("b", ACME), title: "Research Quillfeather", id: id(42) },
      { ...manualRow("c", NOOR), title: "Not selected" },
    ];
    const result = buildBatch(rows, ["a", "b"], MEETING, ids(), exists);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items).toEqual([
      { id: id(801), entity_id: NOOR.id, entity_kind: "person", title: "Email Noor", description: "Details", due_date: "2027-01-05", meeting_note_id: MEETING.id, meeting_person_id: NOOR.id },
      { id: id(42), entity_id: ACME.id, entity_kind: "company", title: "Research Quillfeather", description: null, due_date: null, meeting_note_id: MEETING.id, meeting_person_id: NOOR.id },
    ]);
    expect(result.keys).toEqual(["a", "b"]);
    expect(result.rows.map((r) => r.id)).toEqual([id(801), id(42), null]);
    // Building the same rows again reuses their ids.
    const again = buildBatch(result.rows, ["a", "b"], MEETING, () => { throw new Error("no new id"); }, exists);
    expect(again.ok && again.items.map((i) => i.id)).toEqual([id(801), id(42)]);
  });

  it("a deleted or missing linked entry blocks the submission with a field error", () => {
    const rows = [{ ...manualRow("a", TEO), title: "Call" }, { ...manualRow("b", NOOR), title: "Call", entity: null }];
    const result = buildBatch(rows, ["a", "b"], MEETING, ids(), (entry) => entry !== TEO.id);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.a.entity_id).toMatch(/no longer exists/);
      expect(result.errors.b.entity_id).toBe("Choose an entry");
    }
  });

  it("reports a too-long description instead of shortening it", () => {
    const rows = [{ ...manualRow("a", NOOR), title: "Long", description: "d".repeat(10_001) }];
    const result = buildBatch(rows, ["a"], MEETING, ids(), exists);
    expect(!result.ok && result.errors.a.description).toBeTruthy();
    expect(rows[0].description).toHaveLength(10_001);
  });

  it("maps indexed server errors back to rows", () => {
    expect(errorsByRow(["a", "b", "c"], { "1.title": "Too long", "2.entity_id": "Gone", items: "x", "9.title": "?" })).toEqual({
      b: { title: "Too long" }, c: { entity_id: "Gone" },
    });
  });
});

describe("referrers", () => {
  const types: RelationshipTypeRow[] = (["recommended", "introduced_me_to", "knows"] as const).map((key) => ({
    id: `type-${key}`, key, name: key, owner_id: null, is_directed: key !== "knows", source_kind: "person", target_kind: "person", created_at: T, updated_at: T,
  }));
  const typesById = new Map(types.map((t) => [t.id, t]));
  const rel = (source: string, target: string, key: string, p: Partial<RelationshipRow> = {}): RelationshipRow => ({
    id: id(300 + Math.floor(Math.random() * 100)), owner_id: "u", source_id: source, source_kind: "person", target_id: target,
    target_kind: "person", type_id: `type-${key}`, custom_label: null, is_directed: key !== "knows", description: null,
    confidence: "hypothesis", source_note_id: null, source_note_kind: "meeting", created_at: T, updated_at: T, ...p,
  });
  const ADA: EntryRef = { id: id(20), kind: "person", name: "Ada Quist" };
  const entries = new Map([NOOR, TEO, ACME, ADA].map((e) => [e.id, e]));
  const notes: NoteRow[] = [];

  it("only incoming recommendations and introductions from people count, one entry per person", () => {
    const relationships = [
      rel(TEO.id, NOOR.id, "recommended"),
      rel(TEO.id, NOOR.id, "introduced_me_to"),
      rel(TEO.id, NOOR.id, "recommended"),
      rel(ADA.id, NOOR.id, "knows"), // other type
      rel(NOOR.id, ADA.id, "recommended"), // outgoing
      rel(ACME.id, NOOR.id, "recommended", { source_kind: "company" }), // not a person
    ];
    const referrers = eligibleReferrers(NOOR.id, { notes, relationships }, typesById, entries);
    expect(referrers).toEqual([{ person: TEO, kinds: ["recommended", "introduced_me_to"] }]);
    expect(referralPhrase(referrers[0].kinds, NOOR.name)).toBe("recommended and introduced you to Noor Halvorsen");
  });

  it("no eligible referrers → empty", () => {
    expect(eligibleReferrers(NOOR.id, { notes, relationships: [rel(ADA.id, NOOR.id, "knows")] }, typesById, entries)).toEqual([]);
  });

  it("thank-you rows: wording, linked to the referrer, added once", () => {
    const rec = { person: TEO, kinds: ["recommended" as const] };
    const intro = { person: ADA, kinds: ["introduced_me_to" as const] };
    expect(thankYouTitle(rec, NOOR.name)).toBe("Thank Teo Brandt for recommending Noor Halvorsen");
    expect(thankYouTitle(intro, NOOR.name)).toBe("Thank Ada Quist for the introduction to Noor Halvorsen");
    expect(referralPhrase(intro.kinds, NOOR.name)).toBe("introduced you to Noor Halvorsen");
    const row = referrerRow("t1", rec, NOOR.name);
    expect(row).toMatchObject({ entity: TEO, selected: true, origin: { type: "referrer", personId: TEO.id } });
    expect(findReferrerRow([row], TEO.id)).toBe(row);
    expect(findReferrerRow([row], ADA.id)).toBeUndefined();
  });
});

describe("recommendation matching", () => {
  const rel = (p: Partial<RelationshipRow>): RelationshipRow => ({
    id: id(400 + Math.floor(Math.random() * 99)), owner_id: "u", source_id: NOOR.id, source_kind: "person", target_id: TEO.id,
    target_kind: "person", type_id: "type-recommended", custom_label: null, is_directed: true, description: null,
    confidence: "hypothesis", source_note_id: null, source_note_kind: "meeting", created_at: T, updated_at: T, ...p,
  });

  it("splits matches recorded from this meeting from those recorded elsewhere", () => {
    const here = rel({ source_note_id: MEETING.id });
    const elsewhere = rel({ source_note_id: OTHER_MEETING });
    const none = rel({});
    const other = [rel({ target_id: id(99) }), rel({ type_id: "type-knows" }), rel({ source_id: TEO.id, target_id: NOOR.id })];
    const m = recommendationMatches([here, elsewhere, none, ...other], { sourceId: NOOR.id, targetId: TEO.id, typeId: "type-recommended", meetingId: MEETING.id });
    expect(m.fromMeeting).toEqual([here]);
    expect(m.elsewhere).toEqual([elsewhere, none]);
  });

  it("lists the recommendations recorded from the meeting by its person", () => {
    const types = new Map([["type-recommended", { key: "recommended" } as RelationshipTypeRow], ["type-knows", { key: "knows" } as RelationshipTypeRow]]);
    const here = rel({ source_note_id: MEETING.id });
    const knows = rel({ source_note_id: MEETING.id, type_id: "type-knows" });
    expect(recommendationsFromMeeting([here, knows, rel({})], types, MEETING)).toEqual([here]);
  });
});
