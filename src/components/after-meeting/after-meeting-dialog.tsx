"use client";

/**
 * "After this meeting": one optional modal with three INDEPENDENT,
 * separately confirmed actions — create selected follow-ups, mark the
 * meeting's person as Met, record recommended people. They are not one
 * transaction: each shows its own pending / done / failed state, a failure
 * of one never undoes another, and nothing is repeated automatically. The
 * meeting itself is never changed. Closing the workflow does not undo
 * anything that was saved.
 */

import { useCallback, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ChevronDown, ChevronRight, Plus, Users } from "lucide-react";
import { useUnfinishedForm } from "@/components/autosave/autosave-provider";
import { AddConnection } from "@/components/connections/add-connection";
import { DiscardChangesDialog } from "@/components/forms/discard-changes-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { NoteRow, RelationshipRow } from "@/lib/db/database.types";
import { eligibleReferrers } from "@/lib/follow-ups/after-meeting";
import { meetingLabel } from "@/lib/meetings/meetings";
import { recommendationsFromMeeting } from "@/lib/relationships/recommendations";
import type { EntryRef } from "@/lib/workspace/types";
import { FollowUpList, Notice } from "./follow-up-list";
import { MarkAsMet, type MarkMetState } from "./mark-as-met";
import { useFollowUpBatch } from "./use-follow-up-batch";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function AfterMeetingDialog({ person, meeting, onClose }: {
  person: EntryRef;
  /** The meeting as saved when the workflow was opened. */
  meeting: NoteRow;
  onClose: () => void;
}) {
  const router = useRouter();
  const { data, entries, typesById } = useWorkspace();
  const descriptionId = useId();
  const [announcement, setAnnouncement] = useState("");
  const [sourceOpen, setSourceOpen] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [adding, setAdding] = useState(false);
  const [recDirty, setRecDirty] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const [recorded, setRecorded] = useState<string[]>([]);
  /** Found after an uncertain attempt: exists now, but not proven to come from that attempt. */
  const [found, setFound] = useState<string[]>([]);
  const [markState, setMarkState] = useState<MarkMetState>("idle");
  const [existingFromMeeting] = useState(() => data.followUps.filter((f) => f.meeting_note_id === meeting.id).length);

  const refresh = useCallback(() => router.refresh(), [router]);
  const batch = useFollowUpBatch({ meeting, person, onAnnounce: setAnnouncement, onStaleData: refresh });
  const personRow = data.people.find((p) => p.id === person.id);
  const personName = personRow?.name ?? person.name;
  const liveMeeting = data.notes.find((n) => n.id === meeting.id);
  const referrers = useMemo(
    () => eligibleReferrers(person.id, data, typesById, entries).map((referrer) => ({ referrer })),
    [person.id, data, typesById, entries],
  );
  const recommendations = recommendationsFromMeeting(data.relationships, typesById, meeting);

  // The recommendation form reports its own state while it is mounted. It
  // unmounts as soon as it finishes (onDone), before it can report "no longer
  // busy", so its last report only counts while the form is shown.
  const recFormShown = adding && !!liveMeeting;
  const busy = batch.busy || (recFormShown && recBusy);
  const unsavedWork = batch.dirty || batch.mayHaveCreated || (adding && recDirty);
  useUnfinishedForm(`after-meeting:${meeting.id}`, busy || unsavedWork);

  const close = () => {
    setConfirmingClose(false);
    onClose();
  };
  const requestClose = () => {
    if (busy) return; // a request is in flight: wait for its answer
    if (unsavedWork) setConfirmingClose(true);
    else close();
  };

  const onRecorded = useCallback((r: RelationshipRow, how: "created" | "found" = "created") => {
    const name = entries.get(r.target_id)?.name ?? "the person";
    if (how === "found") {
      setFound((list) => (list.includes(r.id) ? list : [...list, r.id]));
      setAnnouncement(`A recommendation of ${name} from this meeting now exists.`);
      return;
    }
    setRecorded((list) => (list.includes(r.id) ? list : [...list, r.id]));
    setAnnouncement(`Recorded the recommendation of ${name}.`);
  }, [entries]);
  const onRecDone = useCallback(() => {
    // The form calls onDone only once no request of its own is in flight.
    setAdding(false);
    setRecBusy(false);
    setRecDirty(false);
  }, []);

  // Outcome summary: confirmed results only, uncertain ones named as such.
  const summary: string[] = [];
  if (batch.createdRows.length > 0) summary.push(`Created ${plural(batch.createdRows.length, "follow-up")}.`);
  if (batch.mayHaveCreated) summary.push("Some follow-ups may or may not have been created — see Follow-ups.");
  if (markState === "confirmed") summary.push(`${personName} marked as Met.`);
  if (markState === "pending") summary.push("Status “Met”: saving…");
  if (markState === "failed") summary.push("Status “Met”: not saved.");
  if (recorded.length > 0) {
    const names = recorded
      .map((id) => data.relationships.find((r) => r.id === id))
      .map((r) => (r ? entries.get(r.target_id)?.name : undefined))
      .filter(Boolean);
    summary.push(`Recorded ${plural(recorded.length, "recommendation")}${names.length ? `: ${names.join(", ")}` : ""}.`);
  }
  if (found.length > 0) {
    const names = found
      .map((id) => data.relationships.find((r) => r.id === id))
      .map((r) => (r ? entries.get(r.target_id)?.name : undefined))
      .filter(Boolean);
    summary.push(
      `Found ${plural(found.length, "matching recommendation")}${names.length ? ` (${names.join(", ")})` : ""} after an uncertain attempt — it may have been recorded by that attempt or elsewhere.`,
    );
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) requestClose(); }}>
      {/* One way to close (the footer button), which asks before discarding anything. */}
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" aria-describedby={descriptionId} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>After this meeting</DialogTitle>
          <DialogDescription id={descriptionId}>
            Meeting with <span className="font-medium text-foreground">{personName}</span> · {meetingLabel(meeting)}. Optional:
            nothing is created or changed until you confirm each action. The meeting notes stay as they are.
          </DialogDescription>
        </DialogHeader>

        {!liveMeeting && (
          <Notice tone="warning" role="alert">
            This meeting no longer exists. New follow-ups and recommendations cannot reference it any more; what was
            already saved is kept.
          </Notice>
        )}

        <div className="grid gap-1">
          <button
            type="button"
            aria-expanded={sourceOpen}
            aria-controls={`${descriptionId}-source`}
            onClick={() => setSourceOpen((o) => !o)}
            className="inline-flex items-center gap-1 justify-self-start text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {sourceOpen ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
            Next steps as written in the meeting
          </button>
          <div id={`${descriptionId}-source`} hidden={!sourceOpen}>
            {meeting.next_steps?.trim() ? (
              <p className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 p-2 text-xs whitespace-pre-wrap break-words">{meeting.next_steps}</p>
            ) : (
              <p className="text-xs text-muted-foreground">No next steps recorded.</p>
            )}
          </div>
        </div>

        <FollowUpList
          batch={batch}
          meeting={meeting}
          personName={personName}
          referrers={referrers}
          existingFromMeeting={existingFromMeeting}
        />

        <hr />
        {personRow ? (
          <MarkAsMet person={personRow} onStateChange={setMarkState} />
        ) : (
          <p className="text-xs text-muted-foreground">{personName} no longer exists.</p>
        )}

        <hr />
        <section aria-labelledby={`${descriptionId}-recs`} className="grid gap-2">
          <h3 id={`${descriptionId}-recs`} className="text-sm font-semibold">Recommended contacts</h3>
          {recommendations.length > 0 ? (
            <ul className="grid gap-1" aria-label="Recommendations recorded from this meeting">
              {recommendations.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-1.5 text-sm">
                  <Users className="size-3.5 text-muted-foreground" aria-hidden />
                  <span className="text-muted-foreground">{personName}</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-label="recommended" />
                  <span className="font-medium">{entries.get(r.target_id)?.name ?? "Unknown"}</span>
                  {recorded.includes(r.id) && <span className="text-xs text-emerald-700 dark:text-emerald-400">recorded now</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No recommendations recorded from this meeting yet.</p>
          )}
          {adding && liveMeeting ? (
            <AddConnection
              self={{ id: person.id, kind: "person", name: personName }}
              meeting={liveMeeting}
              preset="recommendation"
              onDone={onRecDone}
              onCreated={onRecorded}
              onDirtyChange={setRecDirty}
              onBusyChange={setRecBusy}
              onRequestReload={refresh}
            />
          ) : (
            liveMeeting && (
              <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={() => setAdding(true)}>
                <Plus className="size-4" aria-hidden /> Record a recommended person
              </Button>
            )
          )}
        </section>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <div role="status" aria-live="polite" className="grid gap-0.5 text-xs">
            {summary.length > 0 ? summary.map((line) => <p key={line}>{line}</p>) : <p className="text-muted-foreground">Nothing saved yet.</p>}
          </div>
          <Button type="button" variant="outline" onClick={requestClose} disabled={busy}>Close</Button>
        </DialogFooter>
        <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      </DialogContent>
      <DiscardChangesDialog
        open={confirmingClose}
        what="the unsaved parts of this workflow"
        description={
          (batch.mayHaveCreated
            ? "Some follow-ups may already have been created: the outcome of an earlier request is not known. Closing only stops tracking it; check the meeting's follow-ups afterwards. "
            : "") +
          "Unsaved drafts and unfinished forms are discarded. Everything already saved — follow-ups, status, recommendations — is kept; closing does not undo it."
        }
        onKeep={() => setConfirmingClose(false)}
        onDiscard={() => {
          const maybe = batch.mayHaveCreated;
          close();
          if (maybe) router.refresh(); // follow-ups that were created after all then appear
        }}
      />
    </Dialog>
  );
}
