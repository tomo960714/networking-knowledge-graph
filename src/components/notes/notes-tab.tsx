"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, ListChecks, Loader2, Minus, Plus, StickyNote, Trash2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { createNote, deleteNote, updateNote } from "@/app/actions/details";
import { useAfterMeeting } from "@/components/after-meeting/after-meeting-provider";
import { toSaveOutcome, useAutosaveRecord, useAutosaveRegistry } from "@/components/autosave/autosave-provider";
import { AutosaveInput, AutosaveTextarea } from "@/components/autosave/fields";
import { SaveStatus } from "@/components/autosave/save-status";
import { AddConnection, CONFIDENCE_LABEL } from "@/components/connections/add-connection";
import { KIND_ICON } from "@/components/connections/entry-picker";
import { fieldValidator } from "@/components/entries/use-entry-autosave";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import type { AutosaveSnapshot } from "@/lib/autosave/controller";
import type { NoteRow } from "@/lib/db/database.types";
import { noteRemovalCascade } from "@/lib/follow-ups/cascade";
import { firstLine, formatNoteDate, relationshipsFromMeeting } from "@/lib/meetings/meetings";
import { describeRelationship } from "@/lib/relationships/describe";
import { todayIsoDate, validateNoteUpdate } from "@/lib/validation/entities";
import { cn } from "@/lib/utils";
import { onRadioGroupKeyDown, radioTabIndex } from "@/components/ui/radio-group-keys";

const noteKey = (id: string) => `note:${id}`;
type Filter = "all" | "meeting" | "note";
const FILTER_LABEL: Record<Filter, string> = { all: "All", meeting: "Meetings", note: "Notes" };

/**
 * Dated notes for an entry, newest first; people can also have structured
 * meeting notes. The newest note (and any new or revealed one) is expanded.
 * `revealNoteId` expands that note and brings it into view (then `onRevealed`).
 */
export function NotesTab({
  entity, revealNoteId = null, onRevealed,
}: {
  entity: { id: string; kind: EntityKind };
  revealNoteId?: string | null;
  onRevealed?: () => void;
}) {
  const { data, dispatch } = useWorkspace();
  const [creating, setCreating] = useState<"note" | "meeting" | null>(null);
  const [created, setCreated] = useState<ReadonlySet<string>>(new Set());
  // Dismissed "turn next steps into follow-ups?" hints (this tab only; the meeting is not changed).
  const [dismissedHints, setDismissedHints] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState<Filter>("all");
  const notes = data.notes
    .filter((n) => n.entity_id === entity.id)
    .sort((a, b) => b.note_date.localeCompare(a.note_date) || b.created_at.localeCompare(a.created_at));

  // A revealed note is never hidden by the filter.
  const revealed = revealNoteId ? notes.find((n) => n.id === revealNoteId) : undefined;
  const [lastReveal, setLastReveal] = useState<string | null>(null);
  if ((revealed?.id ?? null) !== lastReveal) {
    setLastReveal(revealed?.id ?? null);
    if (revealed && filter !== "all" && filter !== revealed.kind) setFilter("all");
  }

  const isPerson = entity.kind === "person";
  const shown = filter === "all" ? notes : notes.filter((n) => n.kind === filter);
  const meetingCount = notes.filter((n) => n.kind === "meeting").length;

  const add = async (kind: "note" | "meeting") => {
    setCreating(kind);
    try {
      const result = await createNote({ entity_id: entity.id, entity_kind: entity.kind, kind, note_date: todayIsoDate() });
      if (!result.ok) return toast.error(result.message);
      dispatch({ type: "upsertNote", note: result.data });
      setCreated((prev) => new Set(prev).add(result.data.id));
      if (filter !== "all" && filter !== kind) setFilter("all");
    } catch {
      toast.error("Could not reach the server. The note was not created.");
    } finally {
      setCreating(null);
    }
  };

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void add("note")} disabled={creating !== null}>
          {creating === "note" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />} Add note
        </Button>
        {isPerson && (
          <Button size="sm" variant="outline" onClick={() => void add("meeting")} disabled={creating !== null}>
            {creating === "meeting" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Users className="size-4" aria-hidden />} Add meeting
          </Button>
        )}
        {isPerson && notes.length > 0 && (
          <div role="radiogroup" aria-label="Show" onKeyDown={onRadioGroupKeyDown} className="ml-auto flex gap-0.5 rounded-md bg-muted p-0.5 text-xs">
            {(["all", "meeting", "note"] as const).map((f) => (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={filter === f}
                tabIndex={radioTabIndex(filter === f)}
                onClick={() => setFilter(f)}
                className={cn("rounded px-2 py-0.5", filter === f ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {FILTER_LABEL[f]}{f === "meeting" && meetingCount > 0 ? ` (${meetingCount})` : ""}
              </button>
            ))}
          </div>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {notes.length === 0 ? "No notes yet." : filter === "meeting" ? "No meetings yet." : "No notes of this kind."}
        </p>
      ) : (
        <ul className="grid gap-3">
          {shown.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              defaultOpen={note.id === notes[0]?.id || created.has(note.id)}
              reveal={note.id === revealed?.id}
              onRevealed={onRevealed}
              isNew={created.has(note.id)}
              hintDismissed={dismissedHints.has(note.id)}
              onDismissHint={() => setDismissedHints((prev) => new Set(prev).add(note.id))}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function NoteCard({
  note, defaultOpen, reveal, onRevealed, isNew = false, hintDismissed = false, onDismissHint,
}: {
  note: NoteRow;
  defaultOpen: boolean;
  reveal: boolean;
  onRevealed?: () => void;
  /** Created in this tab during this visit (offers the after-meeting hint). */
  isNew?: boolean;
  hintDismissed?: boolean;
  onDismissHint?: () => void;
}) {
  const { data, dispatch } = useWorkspace();
  const registry = useAutosaveRegistry();
  const [confirming, setConfirming] = useState(false);
  const [open, setOpen] = useState(defaultOpen || reveal);
  const [wasRevealed, setWasRevealed] = useState(reveal);
  if (reveal !== wasRevealed) {
    setWasRevealed(reveal);
    if (reveal) setOpen(true);
  }
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!reveal) return;
    ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    ref.current?.focus({ preventScroll: true });
    onRevealed?.();
  }, [reveal, onRevealed]);

  const [controller, snapshot] = useAutosaveRecord<NoteRow>(noteKey(note.id), () => ({
    initial: note,
    save: async (patch) => toSaveOutcome(await updateNote({ id: note.id, kind: note.kind }, patch as Record<string, unknown>)),
    validate: fieldValidator((input) => validateNoteUpdate(note.kind, input)),
  }));
  useEffect(() => controller.setBase(note), [controller, note]);
  useEffect(() => controller.onSaved((row) => dispatch({ type: "upsertNote", note: row })), [controller, dispatch]);

  const remove = async () => {
    try {
      const result = await deleteNote(note.id);
      if (!result.ok) return toast.error(result.message);
      registry.remove(noteKey(note.id));
      dispatch({ type: "removeNote", id: note.id });
    } catch {
      toast.error("Could not reach the server. The note was not deleted.");
    }
  };

  const isMeeting = note.kind === "meeting";
  // Same rule as the workspace reducer (src/lib/follow-ups/cascade.ts).
  const meetingFollowUps = isMeeting ? noteRemovalCascade(data.followUps, note.id).clearedMeeting.size : 0;
  const c = controller;
  const preview = isMeeting ? (firstLine(note.topics) ?? firstLine(note.body)) : firstLine(note.body);
  const title = `${isMeeting ? "Meeting" : "Note"} — ${formatNoteDate(note.note_date)}`;
  return (
    <li
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      className={cn(
        "grid gap-3 rounded-lg border p-3 outline-none",
        isMeeting && "border-l-4 border-l-emerald-600 bg-emerald-50/40 dark:bg-emerald-950/20",
        reveal && "ring-2 ring-primary/60",
      )}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0" aria-hidden />}
          {isMeeting ? <Users className="size-4 shrink-0 text-emerald-700" aria-hidden /> : <StickyNote className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          {isMeeting && <Badge variant="secondary">Meeting</Badge>}
          <span className="shrink-0 font-medium">{formatNoteDate(note.note_date)}</span>
          {!open && preview && <span className="min-w-0 truncate text-muted-foreground">{preview}</span>}
        </button>
        <SaveStatus snapshot={snapshot} onRetry={() => void controller.retry()} />
        {confirming ? (
          <>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
            <Button size="xs" variant="destructive" onClick={() => void remove()}>Delete note</Button>
          </>
        ) : (
          <Button size="icon-xs" variant="ghost" aria-label="Delete note" onClick={() => setConfirming(true)}>
            <Trash2 className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>
      {confirming && isMeeting && (
        <p className="text-xs text-muted-foreground">
          Connections recorded from this meeting are kept; only their link to the meeting is removed.
          {meetingFollowUps > 0 &&
            ` ${meetingFollowUps} follow-up${meetingFollowUps === 1 ? "" : "s"} from this meeting ${meetingFollowUps === 1 ? "is" : "are"} kept; only ${meetingFollowUps === 1 ? "its" : "their"} link to the meeting is removed.`}
        </p>
      )}
      {open && (
        <>
          <AutosaveInput controller={c} field="note_date" label={isMeeting ? "Meeting date" : "Date"} type="date" className="max-w-44" />
          {isMeeting ? (
            <>
              <AutosaveTextarea controller={c} field="topics" label="Topics discussed" rows={2} />
              <AutosaveTextarea controller={c} field="recommendations" label="Recommendations" rows={2} />
              <AutosaveTextarea controller={c} field="takeaways" label="Key takeaways" rows={2} />
              <AutosaveTextarea controller={c} field="next_steps" label="Next steps" rows={2} />
              <AutosaveTextarea controller={c} field="body" label="Other notes" rows={2} />
              <MeetingConnections meeting={note} />
              <AfterMeetingEntry
                meeting={note}
                snapshot={snapshot}
                showHint={isNew && !hintDismissed}
                onDismissHint={onDismissHint}
              />
            </>
          ) : (
            <AutosaveTextarea controller={c} field="body" label="Note" rows={4} />
          )}
        </>
      )}
    </li>
  );
}

/** Relationships recorded from this meeting, plus "Add connection from this meeting". */
function MeetingConnections({ meeting }: { meeting: NoteRow }) {
  const { data, entries, typesById } = useWorkspace();
  const navigation = useEntryNavigation();
  const [adding, setAdding] = useState(false);
  const owner = entries.get(meeting.entity_id);
  if (!owner) return null;
  const linked = relationshipsFromMeeting(data.relationships, meeting.id);

  return (
    <section aria-label="Connections from this meeting" className="grid gap-2 border-t pt-3">
      <h3 className="text-xs font-medium text-muted-foreground">Connections from this meeting</h3>
      {linked.length === 0 && !adding && <p className="text-xs text-muted-foreground">None recorded yet.</p>}
      {linked.length > 0 && (
        <ul className="grid gap-1.5">
          {linked.map((r) => {
            // The meeting belongs to the source, so the other entry is the target.
            const view = describeRelationship(r, owner.id, typesById);
            const other = entries.get(view.counterpartId);
            if (!other) return null;
            const Icon = KIND_ICON[other.kind];
            const Arrow = view.arrow === "none" ? Minus : ArrowRight;
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-1.5 text-sm">
                <span className="text-muted-foreground">{owner.name}</span>
                <Arrow className="size-3.5 text-muted-foreground" aria-label={view.arrow === "none" ? "No direction" : "to"} />
                <button
                  type="button"
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  onClick={() => navigation.openEntry(other.id)}
                >
                  <Icon className="size-3.5" aria-hidden /> {other.name}
                </button>
                <span className="text-muted-foreground">· {view.label}</span>
                <Badge variant={r.confidence === "confirmed" ? "default" : "outline"} className="ml-auto">{CONFIDENCE_LABEL[r.confidence]}</Badge>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <AddConnection self={{ id: owner.id, kind: owner.kind, name: owner.name }} meeting={meeting} onDone={() => setAdding(false)} />
      ) : (
        <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden /> Add connection from this meeting
        </Button>
      )}
    </section>
  );
}

/**
 * Opens the optional "After this meeting" workflow — only for a meeting whose
 * fields are all saved (no pending, unsaved or failed autosave), so it always
 * starts from the stored next steps, never from an unsaved draft. A newly
 * created meeting with saved next steps also gets a dismissible hint; the
 * workflow never opens by itself, and dismissing changes nothing.
 */
function AfterMeetingEntry({
  meeting, snapshot, showHint, onDismissHint,
}: { meeting: NoteRow; snapshot: AutosaveSnapshot; showHint: boolean; onDismissHint?: () => void }) {
  const afterMeeting = useAfterMeeting();
  const explanationId = `after-meeting-blocked-${meeting.id}`;
  if (!afterMeeting) return null;
  const blocked =
    snapshot.status === "failed"
      ? "Some changes to this meeting were not saved. Retry saving them first; the workflow uses the saved meeting."
      : snapshot.status === "saving" || snapshot.status === "pending" || snapshot.hasUnsaved
        ? "Saving the meeting… The workflow can be opened once it is saved."
        : null;
  const savedSteps = meeting.next_steps?.trim();
  const open = () => {
    if (!blocked) afterMeeting.open(meeting);
  };
  return (
    <section aria-label="After this meeting" className="grid gap-2 border-t pt-3">
      {showHint && savedSteps && !blocked && (
        <div role="status" className="flex items-start gap-2 rounded-md border border-dashed bg-background p-2.5 text-xs">
          <ListChecks className="mt-0.5 size-4 shrink-0 text-emerald-700" aria-hidden />
          <p className="flex-1">
            Next steps saved. Want to turn them into follow-ups, update the contact status or record recommendations?
          </p>
          <Button size="xs" variant="outline" onClick={open}>Open</Button>
          <Button size="icon-xs" variant="ghost" aria-label="Dismiss this suggestion" onClick={onDismissHint}>
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={open}
          disabled={blocked !== null}
          aria-describedby={blocked ? explanationId : undefined}
        >
          <ListChecks className="size-4" aria-hidden /> After this meeting…
        </Button>
        {blocked ? (
          <span id={explanationId} className="text-xs text-muted-foreground">{blocked}</span>
        ) : (
          <span className="text-xs text-muted-foreground">Optional: follow-ups, status, recommendations.</span>
        )}
      </div>
    </section>
  );
}
