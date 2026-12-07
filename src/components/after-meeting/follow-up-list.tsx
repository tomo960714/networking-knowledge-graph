"use client";

/**
 * The follow-up part of the after-meeting workflow: editable suggestion rows
 * (from next steps, manual, thank-you), selection with the 50-item limit,
 * duplicate warnings, "Create", and the state of every batch attempt
 * (uncertain → Retry / Check what was created; partial results; missing
 * items; id conflicts).
 */

import { useEffect, useId, useState, type ReactNode } from "react";
import {
  AlertTriangle, Check, ChevronDown, ChevronRight, CircleHelp, HeartHandshake, Loader2, Plus, Search, X,
} from "lucide-react";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { EntryPicker, KIND_ICON } from "@/components/connections/entry-picker";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { FOLLOW_UP_DUE_DATE_RANGE, LIMITS } from "@/lib/db/constants";
import type { FollowUpRow, NoteRow } from "@/lib/db/database.types";
import { BATCH_LIMIT, referralPhrase, type DraftRow, type Referrer } from "@/lib/follow-ups/after-meeting";
import {
  canCheckAttempt, canRetryAttempt, missingItems, replaceableItems, type BatchAttempt,
} from "@/lib/follow-ups/batch-attempt";
import { meetingLabel } from "@/lib/meetings/meetings";
import { cn } from "@/lib/utils";
import { KIND_LABEL } from "@/lib/workspace/types";
import type { FollowUpBatch, RowState } from "./use-follow-up-batch";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Notice({ tone, children, role = "status" }: { tone: "warning" | "error" | "info" | "success"; children: ReactNode; role?: "status" | "alert" }) {
  return (
    <div
      role={role}
      className={cn(
        "grid gap-1 rounded-md border p-2.5 text-xs",
        tone === "error" && "border-destructive/40 bg-destructive/5 text-destructive",
        tone === "warning" && "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
        tone === "success" && "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
        tone === "info" && "bg-muted/50",
      )}
    >
      {children}
    </div>
  );
}

export function FollowUpList({
  batch, meeting, personName, referrers, existingFromMeeting,
}: {
  batch: FollowUpBatch;
  meeting: NoteRow;
  personName: string;
  referrers: readonly { referrer: Referrer }[];
  /** Follow-ups from this meeting when the workflow opened. */
  existingFromMeeting: number;
}) {
  const baseId = useId();
  const [confirm, setConfirm] = useState<{ type: "missing" | "replace"; seq: number } | null>(null);
  const { info, rows, focusRequest, clearFocusRequest } = batch;
  const { data } = useWorkspace();
  // When the meeting is gone from the loaded data, the dialog itself says so.
  const meetingLoaded = data.notes.some((n) => n.id === meeting.id);

  // Focus a row field once it is rendered (after expanding it).
  useEffect(() => {
    if (!focusRequest) return;
    const el = document.getElementById(`${baseId}-${focusRequest.key}-${focusRequest.field}`);
    if (!el) return;
    el.focus();
    el.scrollIntoView?.({ block: "nearest" });
    clearFocusRequest();
  }, [focusRequest, baseId, clearFocusRequest, batch.expanded]);

  const selectAllHint = !info.canSelectAll
    ? `More than ${BATCH_LIMIT} follow-ups: select up to ${BATCH_LIMIT} individually.`
    : null;
  const confirmAttempt = confirm ? batch.attempts.find((a) => a.seq === confirm.seq) : undefined;

  return (
    <section aria-labelledby={`${baseId}-heading`} className="grid gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${baseId}-heading`} className="text-sm font-semibold">Follow-ups</h3>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {info.selected} of {info.selectable} selected · at most {BATCH_LIMIT} at a time
        </span>
      </div>

      {batch.suggestionCount === 0 ? (
        <p className="text-xs text-muted-foreground">
          {meeting.next_steps?.trim() ? "No suggestions could be read from the next steps." : "This meeting has no next steps recorded."}{" "}
          You can still add follow-ups below.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {plural(batch.suggestionCount, "suggestion")} from the next steps. They are drafts: edit, link or unselect
          them before creating. Nothing is created until you press Create.
        </p>
      )}
      {existingFromMeeting > 0 && (
        <Notice tone="info">
          This meeting already has {plural(existingFromMeeting, "follow-up")}, so no suggestion was selected
          automatically.
        </Notice>
      )}
      {batch.suggestionCount > BATCH_LIMIT && (
        <Notice tone="warning">
          There are {batch.suggestionCount} suggestions, but at most {BATCH_LIMIT} follow-ups can be created at a time. None
          was selected automatically: select up to {BATCH_LIMIT}, create them, then select the next ones.
        </Notice>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button" size="xs" variant="outline"
          onClick={batch.selectAll}
          disabled={!info.canSelectAll || info.selectable === 0 || info.selected === info.selectable}
          aria-describedby={selectAllHint ? `${baseId}-select-all-hint` : undefined}
        >
          Select all
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={batch.clearSelection} disabled={info.selected === 0}>
          Clear selection
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={batch.addManual}>
          <Plus className="size-3.5" aria-hidden /> Add follow-up
        </Button>
        {selectAllHint && <span id={`${baseId}-select-all-hint`} className="text-xs text-muted-foreground">{selectAllHint}</span>}
      </div>

      {referrers.length > 0 && (
        <div className="grid gap-1 rounded-md border border-dashed p-2">
          <p className="text-xs text-muted-foreground">Thank the people who referred {personName}:</p>
          <ul className="flex flex-wrap gap-1.5">
            {referrers.map(({ referrer }) => (
              <li key={referrer.person.id}>
                <Button type="button" size="xs" variant="ghost" onClick={() => batch.addReferrer(referrer)}>
                  <HeartHandshake className="size-3.5" aria-hidden />
                  Add thank-you for {referrer.person.name}
                  <span className="text-muted-foreground">({referralPhrase(referrer.kinds, personName)})</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="grid gap-1.5" aria-label="Follow-up drafts">
          {rows.map((row, index) => (
            <DraftRowItem key={row.key} row={row} index={index} batch={batch} baseId={baseId} meeting={meeting} />
          ))}
        </ul>
      )}

      {batch.meetingGone && meetingLoaded && <Notice tone="warning" role="alert">{batch.meetingGoneMessage}</Notice>}
      {batch.message && !batch.meetingGone && <Notice tone="error" role="alert">{batch.message}</Notice>}
      {batch.lastRejected?.failure && (
        <Notice tone="error" role="alert">
          <p>{batch.lastRejected.failure.message}</p>
          <p>Nothing was created by this request. Your drafts are kept{batch.lastRejected.failure.retrySame ? "; Create sends them again." : "."}</p>
          {batch.lastRejected.failure.signIn && <SignInAgainLink className="text-foreground" />}
        </Notice>
      )}

      {batch.attempts.map((attempt) => (
        <AttemptPanel
          key={attempt.seq}
          attempt={attempt}
          batch={batch}
          onConfirm={(type) => setConfirm({ type, seq: attempt.seq })}
        />
      ))}

      {!batch.blocked && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {batch.needsAck && (
            <p className="mr-auto text-xs text-amber-800 dark:text-amber-300" role="status">
              {plural(batch.warnedCount, "selected follow-up has", "selected follow-ups have")} possible duplicates (see the
              highlighted rows). Create anyway only if you want them as well.
            </p>
          )}
          <Button
            type="button"
            size="sm"
            onClick={() => void batch.submit()}
            disabled={batch.busy || info.selected === 0 || batch.meetingGone}
          >
            {batch.busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {batch.busy
              ? "Creating…"
              : batch.needsAck
                ? `Create anyway (${info.selected})`
                : batch.lastRejected?.failure?.retrySame
                  ? `Retry (${info.selected})`
                  : `Create ${plural(info.selected, "follow-up")}`}
          </Button>
        </div>
      )}

      <AlertDialog open={confirm !== null} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.type === "missing" ? "Create the missing follow-ups?" : "Create them as new follow-ups?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.type === "missing"
                ? `This sends ${plural(confirmAttempt ? missingItems(confirmAttempt).length : 0, "missing follow-up")} again as a new request, with the same ids and content. It does not change the follow-ups that were found. If one of them was created earlier and deleted since, it is created again.`
                : `This turns ${plural(confirmAttempt ? replaceableItems(confirmAttempt).length : 0, "item")} into new drafts that get new ids when you create them. If an existing follow-up is the same one (saved earlier, edited since), you will have two.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirm) return;
                if (confirm.type === "missing") void batch.createMissing(confirm.seq);
                else batch.replaceWithNew(confirm.seq);
                setConfirm(null);
              }}
            >
              {confirm?.type === "missing" ? "Create missing" : "Make new drafts"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

const FIELD_LABEL = { description: "Description", due_date: "Due date", entity_id: "Linked entry" } as const;

const STATE_BADGE: Record<Exclude<RowState, "editable">, string> = {
  created: "Created",
  frozen: "Sent – outcome open",
  differs: "Exists with other content",
};

function DraftRowItem({
  row, index, batch, baseId, meeting,
}: { row: DraftRow; index: number; batch: FollowUpBatch; baseId: string; meeting: NoteRow }) {
  const { entries, data } = useWorkspace();
  const state = batch.rowState(row);
  const editable = state === "editable";
  const expanded = batch.expanded.has(row.key);
  const errors = batch.liveErrors(row);
  const warnings = editable && row.selected ? batch.warningsFor(row.key) : null;
  const id = (field: string) => `${baseId}-${row.key}-${field}`;
  const describedBy = (field: string) => (errors[field] ? `${id(field)}-error` : undefined);
  const label = row.title.trim() || "Untitled follow-up";
  const hasErrors = Object.keys(errors).length > 0;
  const EntityIcon = row.entity ? KIND_ICON[row.entity.kind] : null;
  const error = (field: string) =>
    errors[field] && <p id={`${id(field)}-error`} role="alert" className="text-xs text-destructive">{errors[field]}</p>;

  return (
    <li
      role="group"
      aria-label={`Follow-up ${index + 1}: ${label}`}
      data-row-key={row.key}
      className={cn(
        "grid gap-1.5 rounded-md border p-2",
        editable && row.selected && "border-primary/40 bg-primary/5",
        state === "created" && "bg-emerald-50/60 dark:bg-emerald-950/20",
        hasErrors && "border-destructive/50",
      )}
    >
      <div className="flex items-start gap-2">
        <div className="pt-2">
          <Checkbox
            id={id("select")}
            checked={editable ? row.selected : state === "created"}
            disabled={!editable}
            onCheckedChange={() => batch.toggle(row.key)}
            aria-label={`Select “${label}”`}
          />
        </div>
        <div className="grid min-w-0 flex-1 gap-1">
          <Label htmlFor={id("title")} className="sr-only">Title</Label>
          {editable ? (
            <Input
              id={id("title")}
              value={row.title}
              maxLength={LIMITS.followUpTitle}
              aria-invalid={errors.title ? true : undefined}
              aria-describedby={describedBy("title")}
              onChange={(e) => batch.edit(row.key, { title: e.target.value })}
              className="h-8"
            />
          ) : (
            <p id={id("title")} tabIndex={-1} className="py-1.5 text-sm font-medium break-words">{label}</p>
          )}
          {error("title")}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {state !== "editable" && (
              <Badge variant={state === "created" ? "default" : "outline"}>
                {state === "created" && <Check className="size-3" aria-hidden />} {STATE_BADGE[state]}
              </Badge>
            )}
            {row.entity && (
              <span className="inline-flex items-center gap-1">
                {EntityIcon && <EntityIcon className="size-3" aria-hidden />} For {row.entity.name}
              </span>
            )}
            {row.due_date && <span>Due {row.due_date}</span>}
            {row.origin.type === "referrer" && <span>Thank-you</span>}
            {row.origin.type === "manual" && <span>Added manually</span>}
          </div>
          {row.origin.type === "suggestion" && <SuggestionHints row={row} />}
          {/* Collapsed: the details' errors are listed here, so none goes unnoticed. */}
          {!expanded && (["description", "due_date", "entity_id"] as const).some((f) => errors[f]) && (
            <div role="alert" className="grid gap-0.5 text-xs text-destructive">
              {(["description", "due_date", "entity_id"] as const).map((f) => errors[f] && <p key={f}>{FIELD_LABEL[f]}: {errors[f]}</p>)}
              <p className="text-muted-foreground">Show the details to correct it.</p>
            </div>
          )}
        </div>
        <Button
          type="button" size="icon-xs" variant="ghost"
          aria-expanded={expanded}
          aria-controls={id("details")}
          aria-label={`${expanded ? "Hide" : "Show"} details of “${label}”`}
          onClick={() => batch.toggleExpanded(row.key)}
        >
          {expanded ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
        </Button>
      </div>

      <div id={id("details")} hidden={!expanded} className="grid gap-2 pl-6">
        {expanded && (
          <>
            <div className="grid gap-1">
              <Label htmlFor={id("description")} className="text-xs text-muted-foreground">Description (optional)</Label>
              <Textarea
                id={id("description")}
                rows={3}
                value={row.description}
                readOnly={!editable}
                aria-readonly={!editable || undefined}
                aria-invalid={errors.description ? true : undefined}
                aria-describedby={describedBy("description")}
                onChange={(e) => batch.edit(row.key, { description: e.target.value })}
              />
              <span className="text-xs text-muted-foreground">
                {row.description.length.toLocaleString("en-US")} / {LIMITS.longText.toLocaleString("en-US")} characters
              </span>
              {error("description")}
            </div>
            <div className="grid gap-1">
              <Label htmlFor={id("due_date")} className="text-xs text-muted-foreground">Due date (optional)</Label>
              <div className="flex items-center gap-2">
                <Input
                  id={id("due_date")}
                  type="date"
                  value={row.due_date}
                  readOnly={!editable}
                  min={FOLLOW_UP_DUE_DATE_RANGE.min}
                  max={FOLLOW_UP_DUE_DATE_RANGE.max}
                  className="h-8 max-w-44"
                  aria-invalid={errors.due_date ? true : undefined}
                  aria-describedby={describedBy("due_date")}
                  onChange={(e) => batch.edit(row.key, { due_date: e.target.value })}
                />
                <Button
                  type="button" size="icon-xs" variant="ghost"
                  aria-label={`Clear due date of “${label}”`}
                  disabled={!editable || row.due_date === ""}
                  onClick={() => batch.edit(row.key, { due_date: "" })}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </div>
              {error("due_date")}
            </div>
            <div className="grid gap-1">
              <Label htmlFor={id("entity_id")} className="text-xs text-muted-foreground">Linked entry</Label>
              {editable ? (
                <EntryPicker
                  id={id("entity_id")}
                  kinds={["task", "company", "person"]}
                  excludeId=""
                  value={row.entity && entries.has(row.entity.id) ? entries.get(row.entity.id)! : row.entity}
                  onChange={(entity) => batch.edit(row.key, { entity })}
                  allowCreate={false}
                  placeholder="Choose a task, company or person…"
                />
              ) : (
                <p id={id("entity_id")} className="text-sm">
                  {row.entity ? `${KIND_LABEL[row.entity.kind].one} · ${row.entity.name}` : "—"}
                </p>
              )}
              {error("entity_id")}
            </div>
            <p className="text-xs text-muted-foreground">
              From meeting: {data.notes.some((n) => n.id === meeting.id) ? meetingLabel(meeting) : `${meetingLabel(meeting)} (deleted)`}{" "}
              (cannot be changed)
            </p>
          </>
        )}
      </div>

      {warnings && <RowWarnings warnings={warnings} rows={batch.rows} />}
      {state === "differs" && row.id && <DiffersNote row={batch.differing.get(row.id)} />}
    </li>
  );
}

function SuggestionHints({ row }: { row: DraftRow }) {
  const hints: string[] = [];
  if (row.titleShortened) hints.push("Title shortened to 200 characters — the full text is in the description.");
  if (row.checkedInSource) hints.push("Checked off in the meeting notes; it would still be created as open.");
  if (row.looksLikeHeading) hints.push("Looks like a heading, so it was not selected.");
  if (row.occurrences > 1) hints.push(`Appears ${row.occurrences} times in the next steps (shown once).`);
  if (hints.length === 0) return null;
  return (
    <ul className="grid gap-0.5 text-xs text-muted-foreground">
      {hints.map((h) => (
        <li key={h} className="flex items-start gap-1"><CircleHelp className="mt-0.5 size-3 shrink-0" aria-hidden /> {h}</li>
      ))}
    </ul>
  );
}

function RowWarnings({ warnings, rows }: { warnings: ReturnType<FollowUpBatch["warningsFor"]>; rows: readonly DraftRow[] }) {
  const { entries } = useWorkspace();
  const { fromMeeting, onEntry, inBatch } = warnings;
  if (fromMeeting.length + onEntry.length + inBatch.length === 0) return null;
  const describe = (f: FollowUpRow) => {
    const entry = entries.get(f.entity_id);
    return `“${f.title}” (${f.is_completed ? "completed" : "open"}${entry ? `, ${KIND_LABEL[entry.kind].one.toLowerCase()} ${entry.name}` : ""})`;
  };
  return (
    <Notice tone="warning">
      <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="size-3.5" aria-hidden /> Possible duplicate</p>
      {fromMeeting.map((f) => <p key={f.id}>Matching follow-up from this meeting: {describe(f)}.</p>)}
      {onEntry.map((f) => <p key={f.id}>Open follow-up with the same title on the linked entry: {describe(f)}.</p>)}
      {inBatch.length > 0 && (
        <p>
          Same title and linked entry as selected follow-up{inBatch.length > 1 ? "s" : ""}{" "}
          {inBatch.map((k) => `#${rows.findIndex((r) => r.key === k) + 1}`).join(", ")} in this list.
        </p>
      )}
    </Notice>
  );
}

function DiffersNote({ row }: { row?: FollowUpRow }) {
  const { entries } = useWorkspace();
  if (!row) return null;
  const entry = entries.get(row.entity_id);
  return (
    <Notice tone="info">
      <p>
        A follow-up with this id exists with other content: “{row.title}”
        {entry ? ` (${KIND_LABEL[entry.kind].one.toLowerCase()} ${entry.name})` : ""}, {row.is_completed ? "completed" : "open"}
        {row.due_date ? `, due ${row.due_date}` : ""}. It may be this follow-up, edited since. It was left unchanged; edit
        it from {entry ? `${entry.name}’s` : "its entry’s"} Follow-ups after closing this workflow.
      </p>
    </Notice>
  );
}

function AttemptPanel({
  attempt, batch, onConfirm,
}: { attempt: BatchAttempt; batch: FollowUpBatch; onConfirm: (type: "missing" | "replace") => void }) {
  const n = attempt.items.length;
  const what = attempt.kind === "missing" ? plural(n, "missing follow-up") : plural(n, "follow-up");
  const busy = batch.busy;
  const missing = missingItems(attempt);
  const replaceable = replaceableItems(attempt);
  const title = (id: string) => attempt.items.find((i) => i.id === id)?.title ?? "";

  if (attempt.status === "rejected") return null; // shown with the drafts (editable again)
  if ((attempt.status === "uncertain" || attempt.status === "conflict") && attempt.superseded.length === n) {
    return <Notice tone="info"><p>{plural(n, "item")} of an earlier request {n === 1 ? "was" : "were"} turned into new drafts.</p></Notice>;
  }
  if (attempt.status === "pending") {
    return (
      <Notice tone="info">
        <p className="flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin" aria-hidden /> Creating {what}…</p>
      </Notice>
    );
  }
  if (attempt.status === "created") {
    const cleared = attempt.reconciliation?.clearedMeeting.length ?? 0;
    return (
      <Notice tone="success">
        <p>
          Created {what}.{attempt.check === "done" && " (Confirmed by checking what exists.)"}
        </p>
        {cleared > 0 && <p>{plural(cleared, "of them has", "of them have")} lost the link to the meeting, because the meeting was deleted since.</p>}
      </Notice>
    );
  }

  const checkNotice = (() => {
    switch (attempt.check) {
      case "checking":
        return <p>Checking what was created…</p>;
      case "failed":
        return <p>The check did not complete, so it is still not known whether they were created. Try the check again.</p>;
      case "none_found":
        return attempt.status === "conflict" ? (
          <p>None of these follow-ups is accessible to you. The conflicting id may belong to a record you cannot see, so Retry will most likely meet the same conflict.</p>
        ) : (
          <p>No accessible matching records were found. That does not prove the request failed. Retry sends exactly the same follow-ups again and cannot create copies.</p>
        );
      default:
        return null;
    }
  })();

  if (attempt.status === "uncertain" || attempt.status === "conflict") {
    return (
      <Notice tone="warning" role="alert">
        {attempt.status === "uncertain" ? (
          <p className="font-medium">Not certain whether these {what} were created.</p>
        ) : (
          <p className="font-medium">An id of this batch belongs to a follow-up with other content. Nothing was created or overwritten by this request.</p>
        )}
        {attempt.failure && <p>{attempt.failure.message}</p>}
        {attempt.status === "uncertain" && (
          <p>They are locked, so Retry sends exactly the same request — it cannot create copies. Or check what exists first.</p>
        )}
        {attempt.failure?.signIn && <SignInAgainLink className="text-foreground" />}
        {checkNotice}
        <div className="flex flex-wrap gap-2 pt-1">
          {canCheckAttempt(attempt) && (
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void batch.check(attempt.seq)}>
              {attempt.check === "checking" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Search className="size-3.5" aria-hidden />}
              Check what was created
            </Button>
          )}
          {canRetryAttempt(attempt) && (
            <Button type="button" size="xs" disabled={busy} onClick={() => void batch.retry(attempt.seq)}>
              Retry unchanged
            </Button>
          )}
          {replaceable.length > 0 && (
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => onConfirm("replace")}>
              Create as new follow-ups…
            </Button>
          )}
        </div>
      </Notice>
    );
  }

  // reconciled: a completed read found some of the items.
  const r = attempt.reconciliation!;
  return (
    <Notice tone="warning" role="status">
      <p className="font-medium">Checked what exists now for these {what}:</p>
      <p className="text-xs">
        This shows the current state, not which part of the request succeeded: records may have been edited or deleted
        since.
      </p>
      {r.matching.length > 0 && (
        <p>Found as sent ({r.matching.length}): {r.matching.map((m) => `“${m.title}”`).join(", ")}.</p>
      )}
      {r.differing.length > 0 && (
        <p>Found with other content ({r.differing.length}, left unchanged): {r.differing.map((d) => `“${d.row.title}”`).join(", ")}.</p>
      )}
      {r.missing.length > 0 && (
        <p>Not found ({r.missing.length}): {r.missing.map((m) => `“${title(m.id)}”`).join(", ")}.</p>
      )}
      {r.clearedMeeting.length > 0 && <p>{plural(r.clearedMeeting.length, "found follow-up has", "found follow-ups have")} lost the link to the deleted meeting.</p>}
      <div className="flex flex-wrap gap-2 pt-1">
        {missing.length > 0 && !batch.blocked && (
          <Button type="button" size="xs" disabled={busy || batch.meetingGone} onClick={() => onConfirm("missing")}>
            Create missing ({missing.length})…
          </Button>
        )}
        {replaceable.length > 0 && (
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => onConfirm("replace")}>
            Create as new follow-ups…
          </Button>
        )}
      </div>
    </Notice>
  );
}
