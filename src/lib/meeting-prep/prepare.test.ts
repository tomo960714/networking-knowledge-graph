/**
 * Meeting preparation: server-side selection (only the selected person's
 * context, narrow references, relationship semantics) and browser-side
 * derivation (past / future meetings, summary, follow-up groups,
 * completed-since-the-last-meeting). Fictional names; "today" is passed in.
 */
import { describe, expect, it } from "vitest";
import { zoneCalendar } from "@/lib/dates/local-date";
import type { WorkspaceData } from "@/lib/workspace/types";
import { company, followUp, note, person, relationship, tag, task, workspace } from "../../../tests/ui/helpers";
import { derivePreparation, selectPreparation, type PrepRecords } from "./prepare";

const UTC = zoneCalendar("UTC");
const TODAY = "2026-12-07";

const noor = person({ name: "Noor Halvorsen", job_title: "Product Designer", contact_status: "met", is_networking_contact: true });
const ada = person({ name: "Ada Quist" });
const mila = person({ name: "Mila Novak" });
const teo = person({ name: "Teo Brandt" });
const zed = person({ name: "Zed Unrelated" });
const quill = company({ name: "Quill Labs" });
const harbor = company({ name: "Harbor & Co" });
const design = task({ name: "Design" });
const research = task({ name: "UX research", parent_id: design.id });
const deck = task({ name: "Pitch deck" });

const m = (who: { id: string }, note_date: string, p: Parameters<typeof note>[0] = {}) =>
  note({ entity_id: who.id, kind: "meeting", note_date, topics: "Catch-up", ...p });
const noorAug = m(noor, "2026-08-01", { topics: "Portfolio review", next_steps: "Send portfolio\nIntro to Mila" });
const noorMay = m(noor, "2026-05-03", { topics: "Intro call" });
const noorFuture = m(noor, "2026-12-20", { topics: "Planned visit" });
const adaMeeting = m(ada, "2026-06-02", { topics: "Ada's private topics", takeaways: "Secret takeaways" });
const noorNote = note({ entity_id: noor.id, kind: "note", note_date: "2026-11-12", body: "Saw their talk" });
const zedNote = note({ entity_id: zed.id, kind: "note", note_date: "2026-11-30", body: "Zed note" });

const t = (key: string) => `type-${key}`;
const rels = {
  adaRecommended: relationship({ source_id: ada.id, target_id: noor.id, type_id: t("recommended"), custom_label: null, source_note_id: adaMeeting.id, confidence: "confirmed" }),
  adaIntroduced: relationship({ source_id: ada.id, target_id: noor.id, type_id: t("introduced_me_to"), custom_label: null, confidence: "indicated" }),
  noorRecommendedMila: relationship({ source_id: noor.id, target_id: mila.id, type_id: t("recommended"), custom_label: null, source_note_id: noorAug.id, description: "met at conference" }),
  worksAt: relationship({ source_id: noor.id, target_id: quill.id, target_kind: "company", type_id: t("works_at"), custom_label: null, confidence: "confirmed" }),
  formerly: relationship({ source_id: noor.id, target_id: quill.id, target_kind: "company", type_id: null, custom_label: "Former contractor" }),
  harborIn: relationship({ source_id: harbor.id, source_kind: "company", target_id: noor.id, type_id: null, custom_label: "Sponsors" }),
  expertise: relationship({ source_id: noor.id, target_id: research.id, target_kind: "task", type_id: t("has_expertise_in"), custom_label: null }),
  workedWith: relationship({ source_id: noor.id, target_id: teo.id, type_id: t("worked_with"), custom_label: null, is_directed: false }),
  knowsCustom: relationship({ source_id: teo.id, target_id: noor.id, type_id: t("knows"), custom_label: "College friend", is_directed: false }),
  unrelated: relationship({ source_id: ada.id, target_id: zed.id, type_id: t("knows"), custom_label: null, is_directed: false }),
};

const fu = {
  direct: followUp({ entity_id: noor.id, title: "Send Noor the deck", due_date: "2026-12-01" }),
  fromMeetingElsewhere: followUp({
    entity_id: deck.id, entity_kind: "task", title: "Update deck", due_date: "2026-12-10", meeting_note_id: noorAug.id, meeting_person_id: noor.id,
  }),
  both: followUp({ entity_id: noor.id, title: "Ask about pilot", meeting_note_id: noorAug.id, meeting_person_id: noor.id }),
  unrelated: followUp({ entity_id: zed.id, title: "Zed thing", due_date: "2026-12-02" }),
  fromAdaMeetingOnNoor: followUp({ entity_id: noor.id, title: "Thank Ada's contact", meeting_note_id: adaMeeting.id, meeting_person_id: ada.id }),
};

const designTag = tag({ name: "Design" });
const fintechTag = tag({ name: "Fintech" });
const zedTag = tag({ name: "Zed tag" });

const full = (p: Partial<WorkspaceData> = {}) =>
  workspace({
    people: [noor, ada, mila, teo, zed], companies: [quill, harbor], tasks: [design, research, deck],
    notes: [noorAug, noorMay, noorFuture, adaMeeting, noorNote, zedNote],
    relationships: Object.values(rels), followUps: Object.values(fu),
    tags: [designTag, fintechTag, zedTag],
    entityTags: [
      { owner_id: "u", entity_id: noor.id, entity_kind: "person", tag_id: fintechTag.id, created_at: "x" },
      { owner_id: "u", entity_id: noor.id, entity_kind: "person", tag_id: designTag.id, created_at: "x" },
      { owner_id: "u", entity_id: zed.id, entity_kind: "person", tag_id: zedTag.id, created_at: "x" },
    ],
    ...p,
  });

const select = (data = full()) => selectPreparation(data, noor.id)!;
const titles = (items: { row: { title: string } }[]) => items.map((i) => i.row.title);

// --- Selection -------------------------------------------------------------------------------

describe("selectPreparation", () => {
  it("returns null for a person that is not in the (RLS-filtered) load", () => {
    expect(selectPreparation(full(), zed.id.replace(/.$/, "f"))).toBeNull();
    expect(selectPreparation(full(), "not-a-uuid")).toBeNull();
    expect(selectPreparation(full({ people: [ada] }), noor.id)).toBeNull();
  });

  it("keeps only recorded person fields and the person's tags (sorted)", () => {
    const r = select();
    expect(r.person).toEqual({
      id: noor.id, name: "Noor Halvorsen", job_title: "Product Designer", linkedin_url: null,
      contact_status: "met", is_networking_contact: true, is_career_inspiration: false,
    });
    expect(r.tags).toEqual(["Design", "Fintech"]);
  });

  it("an empty context for a new person", () => {
    const r = selectPreparation(full({ relationships: [], followUps: [], notes: [], entityTags: [] }), noor.id)!;
    expect(r).toMatchObject({
      tags: [], meetings: [], notes: [], followUps: [], companies: [], capabilities: [], people: [],
      referrals: { incoming: [], outgoing: [] },
    });
  });

  it("splits the person's meetings and ordinary notes, each newest first with deterministic ties", () => {
    const sameDayA = m(noor, "2026-05-03", { created_at: "2026-05-03T10:00:00Z", id: "00000000-0000-4000-8000-ffffffffff01" });
    const sameDayB = m(noor, "2026-05-03", { created_at: "2026-05-03T10:00:00Z", id: "00000000-0000-4000-8000-ffffffffff00" });
    const r = select(full({ notes: [noorMay, sameDayA, noorAug, noorFuture, sameDayB, noorNote, zedNote, adaMeeting] }));
    expect(r.meetings.map((n) => n.id)).toEqual([noorFuture.id, noorAug.id, sameDayB.id, sameDayA.id, noorMay.id]);
    expect(r.notes.map((n) => n.id)).toEqual([noorNote.id]);
  });

  it("follow-ups: linked to the person or from a meeting with them, each once; unrelated excluded", () => {
    const r = select();
    expect(titles(r.followUps).sort()).toEqual(["Ask about pilot", "Send Noor the deck", "Thank Ada's contact", "Update deck"]);
    const elsewhere = r.followUps.find((f) => f.row.id === fu.fromMeetingElsewhere.id)!;
    expect(elsewhere.entry).toEqual({ id: deck.id, kind: "task", name: "Pitch deck" });
    expect(elsewhere.meeting).toMatchObject({ id: noorAug.id, personId: noor.id, personName: "Noor Halvorsen" });
  });

  it("another person's meeting is a narrow reference with its real owner (no content)", () => {
    const r = select();
    const viaAda = r.followUps.find((f) => f.row.id === fu.fromAdaMeetingOnNoor.id)!;
    expect(viaAda.meeting).toEqual({
      id: adaMeeting.id, personId: ada.id, personName: "Ada Quist", date: "2026-06-02", label: "2 Jun 2026 — Ada's private topics",
    });
    const json = JSON.stringify(r);
    expect(json).not.toContain("Secret takeaways");
    expect(json).not.toContain("Zed");
    expect(json).not.toContain(zedNote.id);
    expect(json).not.toContain(fu.unrelated.id);
    expect(json).not.toContain(rels.unrelated.id);
  });

  it("referrals: incoming and outgoing, grouped by counterpart, with wording kind, confidence and the source's meeting", () => {
    const { incoming, outgoing } = select().referrals;
    expect(incoming).toHaveLength(1);
    expect(incoming[0].counterpart.name).toBe("Ada Quist");
    expect(incoming[0].relations.map((x) => [x.referral, x.direction, x.confidence])).toEqual([
      ["recommended", "in", "confirmed"],
      ["introduced", "in", "indicated"],
    ]);
    // The meeting of an incoming referral is the referrer's (the relationship's source).
    expect(incoming[0].relations[0].meeting).toMatchObject({ id: adaMeeting.id, personId: ada.id });
    expect(outgoing).toHaveLength(1);
    expect(outgoing[0]).toMatchObject({ counterpart: { name: "Mila Novak" } });
    expect(outgoing[0].relations[0]).toMatchObject({
      referral: "recommended", direction: "out", description: "met at conference", meeting: { id: noorAug.id, personId: noor.id },
    });
  });

  it("companies: built-in, label-only and incoming relationships grouped per company", () => {
    const { companies } = select();
    expect(companies.map((g) => g.counterpart.name)).toEqual(["Harbor & Co", "Quill Labs"]);
    expect(companies[0].relations[0]).toMatchObject({ label: "Sponsors", direction: "in", referral: null });
    expect(companies[1].relations.map((x) => [x.label, x.direction, x.confidence])).toEqual([
      ["Works at", "out", "confirmed"],
      ["Former contractor", "out", "hypothesis"],
    ]);
    expect(companies[1].path).toBeNull();
  });

  it("capabilities: the task with its hierarchy path; no inference beyond the recorded label", () => {
    const { capabilities } = select();
    expect(capabilities).toHaveLength(1);
    expect(capabilities[0]).toMatchObject({ counterpart: { name: "UX research", kind: "task" }, path: ["Design", "UX research"] });
    expect(capabilities[0].relations[0]).toMatchObject({ label: "Has expertise in", direction: "out" });
  });

  it("other people: non-referral person relationships (built-in and custom labels), direction preserved", () => {
    const { people } = select();
    expect(people.map((g) => g.counterpart.name)).toEqual(["Teo Brandt"]);
    expect(people[0].relations.map((x) => [x.label, x.direction])).toEqual([
      ["Worked with", "none"],
      ["Knows · College friend", "none"],
    ]);
    // Ada appears only in referrals (no other relationship with her).
    expect(people.some((g) => g.counterpart.id === ada.id)).toBe(false);
  });

  it("a person with referral AND other relationships appears in both sections for the distinct relationships", () => {
    const knowsAda = relationship({ source_id: noor.id, target_id: ada.id, type_id: t("knows"), custom_label: null, is_directed: false });
    const r = select(full({ relationships: [...Object.values(rels), knowsAda] }));
    expect(r.people.find((g) => g.counterpart.id === ada.id)!.relations.map((x) => x.label)).toEqual(["Knows"]);
    expect(r.referrals.incoming[0].relations).toHaveLength(2);
  });

  it("only direct relationships: nothing through intermediaries", () => {
    const adaQuill = relationship({ source_id: ada.id, target_id: quill.id, target_kind: "company", type_id: t("works_at"), custom_label: null });
    const r = select(full({ relationships: [rels.adaRecommended, adaQuill] }));
    expect(r.companies).toEqual([]);
  });

  it("a referral type stored undirected is not presented as a referral", () => {
    const odd = relationship({ source_id: teo.id, target_id: noor.id, type_id: t("recommended"), custom_label: null, is_directed: false });
    const r = select(full({ relationships: [odd] }));
    expect(r.referrals.incoming).toEqual([]);
    expect(r.people[0].relations[0]).toMatchObject({ label: "Recommended", direction: "none", referral: null });
  });
});

// --- Derivation ------------------------------------------------------------------------------

const derive = (records: Pick<PrepRecords, "meetings" | "followUps">, today = TODAY, cal = UTC) => derivePreparation(records, today, cal);

describe("derivePreparation: meetings", () => {
  it("no meetings", () => {
    const d = derive({ meetings: [], followUps: [] });
    expect(d.summary).toEqual({ kind: "none" });
    expect(d.lastPast).toBeNull();
  });

  it("only future-dated meetings: no past meeting", () => {
    const d = derive({ meetings: [noorFuture], followUps: [] });
    expect(d.summary).toEqual({ kind: "future-only", total: 1, futureCount: 1, nextFuture: "2026-12-20" });
    expect(d.future).toEqual([noorFuture]);
    expect(d.completedSince).toBeNull();
  });

  it("only past meetings: the most recent past one and its elapsed days", () => {
    const d = derive({ meetings: [noorAug, noorMay], followUps: [] });
    expect(d.summary).toMatchObject({ kind: "past", total: 2, lastPast: noorAug, daysSince: 128, futureCount: 0, nextFuture: null });
    expect(d.earlier).toEqual([noorMay]);
  });

  it("past and future: future records are separate (earliest first) and never the last meeting", () => {
    const later = m(noor, "2027-01-15");
    const d = derive({ meetings: [later, noorFuture, noorAug, noorMay], followUps: [] });
    expect(d.lastPast).toBe(noorAug);
    expect(d.future).toEqual([noorFuture, later]);
    expect(d.summary).toMatchObject({ kind: "past", total: 4, futureCount: 2, nextFuture: "2026-12-20" });
  });

  it("a meeting dated today is past (0 days)", () => {
    const today = m(noor, TODAY);
    expect(derive({ meetings: [today, noorAug], followUps: [] }).summary).toMatchObject({ lastPast: today, daysSince: 0 });
  });

  it("rolls over at midnight: tomorrow's record becomes the last past meeting", () => {
    const tomorrow = m(noor, "2026-12-08");
    const records = { meetings: [tomorrow, noorAug], followUps: [] };
    expect(derive(records).lastPast).toBe(noorAug);
    expect(derive(records, "2026-12-08").lastPast).toBe(tomorrow);
  });

  it("ordinary notes never count as meetings", () => {
    const r = select(full({ notes: [noorNote] }));
    expect(derive(r).summary).toEqual({ kind: "none" });
  });
});

describe("derivePreparation: follow-ups", () => {
  it("open follow-ups: overdue, then dated (any future date, no 7-day window), then undated", () => {
    const far = followUp({ entity_id: noor.id, title: "Far future", due_date: "2027-06-01" });
    const r = select(full({ followUps: [...Object.values(fu), far] }));
    const d = derive(r);
    expect(titles(d.open.overdue)).toEqual(["Send Noor the deck"]);
    expect(titles(d.open.upcoming)).toEqual(["Update deck", "Far future"]);
    expect(titles(d.open.undated)).toEqual(["Ask about pilot", "Thank Ada's contact"]);
    expect(d.openCount).toBe(5);
  });

  const done = (title: string, completed_at: string) =>
    followUp({ entity_id: noor.id, title, is_completed: true, completed_at });
  const withDone = (...rows: ReturnType<typeof done>[]) => ({
    meetings: [noorAug],
    followUps: rows.map((row) => ({ row, entry: null, meeting: null })),
  });

  it("completed since the last meeting: same day included, the day before excluded, future excluded, newest first", () => {
    const d = derive(withDone(
      done("Same day", "2026-08-01T08:00:00Z"),
      done("Day before", "2026-07-31T23:00:00Z"),
      done("Recent", "2026-12-06T12:00:00Z"),
      done("Tomorrow", "2026-12-08T09:00:00Z"),
    ));
    expect(d.completedSince!.from).toBe("2026-08-01");
    expect(titles(d.completedSince!.items)).toEqual(["Recent", "Same day"]);
    expect(d.openCount).toBe(0);
  });

  it("no past meeting: no completed section", () => {
    const d = derive({ meetings: [noorFuture], followUps: [{ row: done("Recent", "2026-12-06T12:00:00Z"), entry: null, meeting: null }] });
    expect(d.completedSince).toBeNull();
  });

  it("no qualifying completions: no completed section", () => {
    expect(derive(withDone(done("Old", "2026-01-01T12:00:00Z"))).completedSince).toBeNull();
  });

  it("uses the local calendar date of the completion time near midnight", () => {
    // 22:30 UTC on 31 Jul is 1 Aug in Budapest (inside) but 31 Jul in New York (outside).
    const records = withDone(done("Late", "2026-07-31T22:30:00Z"));
    expect(derive(records, TODAY, zoneCalendar("Europe/Budapest")).completedSince!.items).toHaveLength(1);
    expect(derive(records, TODAY, zoneCalendar("America/New_York")).completedSince).toBeNull();
  });

  it("keeps every qualifying completion (more than 10)", () => {
    const many = Array.from({ length: 13 }, (_, i) => done(`Done ${i}`, `2026-11-${String(10 + i)}T12:00:00Z`));
    expect(derive(withDone(...many)).completedSince!.items).toHaveLength(13);
  });
});
