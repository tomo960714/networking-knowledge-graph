"use client";

/**
 * The shared create / edit dialog of a follow-up (explicit Save, no autosave).
 *
 * Creation follows the retry-safe contract (src/lib/follow-ups/create-attempt.ts):
 * one id per dialog session, the payload frozen once the outcome is
 * uncertain, Retry re-sends exactly the same request, "Check whether it was
 * saved" reads the id from the server, and a new id is only ever generated
 * after the user's explicit "Save as new" following a checked id conflict.
 */

import { useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { createFollowUp, findFollowUp, updateFollowUp } from "@/app/actions/follow-ups";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { useUnfinishedForm } from "@/components/autosave/autosave-provider";
import { DiscardChangesDialog } from "@/components/forms/discard-changes-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { ActionResult } from "@/lib/actions/result";
import { FOLLOW_UP_DUE_DATE_RANGE, LIMITS } from "@/lib/db/constants";
import type { FollowUpRow } from "@/lib/db/database.types";
import {
  canCheck, canSaveAsNew, editValues, initialCreation, isLocked, mayHaveBeenSaved, prepareSubmission,
  receiveCheck, receiveResult, saveAsNew, startCheck, type CreationState, type FollowUpFormValues,
} from "@/lib/follow-ups/create-attempt";
import { duplicateAckKey, findFollowUpDuplicates, followUpTitleKey } from "@/lib/follow-ups/duplicates";
import { meetingLabel } from "@/lib/meetings/meetings";
import { validateFollowUpUpdate } from "@/lib/validation/follow-ups";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";

type CreateProps = {
  mode: "create";
  entity: EntryRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The follow-up as the database stored it (also after a check found it saved). */
  onCreated: (row: FollowUpRow) => void;
  /** Opens the edit dialog of an existing follow-up (after an id conflict). */
  onEditExisting: (row: FollowUpRow) => void;
  /** Where focus goes when the dialog closes (default: the element that opened it). */
  onCloseAutoFocus?: (event: Event) => void;
};

type EditProps = {
  mode: "edit";
  row: FollowUpRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (row: FollowUpRow) => void;
  /** Where focus goes when the dialog closes (see DialogContent). */
  onCloseAutoFocus?: (event: Event) => void;
};

export function FollowUpDialog(props: CreateProps | EditProps) {
  return props.mode === "create" ? <CreateFollowUpDialog {...props} /> : <EditFollowUpDialog {...props} />;
}

// --- Shared parts ----------------------------------------------------------------

const NETWORK_EDIT_MESSAGE =
  "No answer from the server, so it is not certain whether the change was saved. Your text is kept; Retry sends it again.";

function FollowUpFields({
  values, onChange, readOnly, errors,
}: {
  values: FollowUpFormValues;
  onChange: (values: FollowUpFormValues) => void;
  readOnly: boolean;
  errors: Record<string, string>;
}) {
  const id = useId();
  const field = (name: keyof FollowUpFormValues) => ({
    id: `${id}-${name}`,
    value: values[name],
    readOnly,
    "aria-readonly": readOnly || undefined,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${id}-${name}-error` : undefined,
    onChange: (e: { target: { value: string } }) => onChange({ ...values, [name]: e.target.value }),
  });
  const error = (name: keyof FollowUpFormValues) =>
    errors[name] && <p id={`${id}-${name}-error`} role="alert" className="text-xs text-destructive">{errors[name]}</p>;

  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-title`}>Title</Label>
        <Input {...field("title")} autoFocus maxLength={LIMITS.followUpTitle} aria-required />
        {error("title")}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-description`}>Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <Textarea {...field("description")} rows={3} maxLength={LIMITS.longText} />
        {error("description")}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-due_date`}>Due date <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <div className="flex items-center gap-2">
          <Input {...field("due_date")} type="date" min={FOLLOW_UP_DUE_DATE_RANGE.min} max={FOLLOW_UP_DUE_DATE_RANGE.max} className="max-w-44" />
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Clear due date"
            disabled={readOnly || values.due_date === ""}
            onClick={() => onChange({ ...values, due_date: "" })}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        {error("due_date")}
      </div>
    </>
  );
}

function DuplicateWarning({ duplicates }: { duplicates: FollowUpRow[] }) {
  if (duplicates.length === 0) return null;
  return (
    <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
      <p className="mb-1 flex items-center gap-1.5 font-medium">
        <AlertTriangle className="size-3.5" aria-hidden /> Possible duplicate
      </p>
      <p>
        This entry already has an open follow-up with the same title
        {duplicates.length > 1 ? ` (${duplicates.length})` : ""}: “{duplicates[0].title}”. You can still save it.
      </p>
    </div>
  );
}

function Notice({ tone, children, role = "status" }: { tone: "warning" | "error" | "info"; children: React.ReactNode; role?: "status" | "alert" }) {
  return (
    <div
      role={role}
      className={
        tone === "error"
          ? "grid gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive"
          : tone === "warning"
            ? "grid gap-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
            : "grid gap-1 rounded-md border bg-muted/50 p-3 text-xs"
      }
    >
      {children}
    </div>
  );
}

function generalErrors(fieldErrors: Record<string, string>): string[] {
  return Object.entries(fieldErrors)
    .filter(([k]) => k !== "title" && k !== "description" && k !== "due_date")
    .map(([, v]) => v);
}

// --- Create ----------------------------------------------------------------------

function CreateFollowUpDialog({ entity, open, onOpenChange, onCreated, onEditExisting, onCloseAutoFocus }: CreateProps) {
  const router = useRouter();
  const { data, dispatch, entries } = useWorkspace();
  const [state, setState] = useState<CreationState>(() => initialCreation());
  const [separate, setSeparate] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // Synchronous guard: a second click before React re-renders sends nothing.
  const inFlight = useRef(false);

  const locked = isLocked(state);
  const busy = state.status === "pending" || state.check === "checking";
  const link = { entity_id: entity.id, entity_kind: entity.kind };
  const duplicates = locked
    ? []
    : findFollowUpDuplicates(data.followUps, { entityId: entity.id, title: state.values.title, excludeId: state.id });
  const ackKey = duplicateAckKey(entity.id, state.values.title);
  const needsAck = duplicates.length > 0 && state.ackKey !== ackKey;
  const dirty = Object.values(state.values).some((v) => v.trim() !== "");
  const unfinished = open && (dirty || busy || mayHaveBeenSaved(state));
  useUnfinishedForm(`follow-up-create:${useId()}`, unfinished);

  const reset = () => {
    setState(initialCreation());
    setSeparate(false);
  };
  const close = () => {
    reset();
    onOpenChange(false);
  };

  const finish = (row: FollowUpRow) => {
    dispatch({ type: "upsertFollowUp", followUp: row });
    onCreated(row);
    close();
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (inFlight.current) return;
    // Clicking "Create anyway" acknowledges the warning for THIS title on THIS entry.
    const prepared = prepareSubmission(state, link, () => crypto.randomUUID(), duplicates.length > 0 ? ackKey : state.ackKey);
    setState(prepared.state);
    if (!prepared.ok) return;
    inFlight.current = true;
    let result: ActionResult<FollowUpRow> | "network";
    try {
      result = await createFollowUp(prepared.payload);
    } catch {
      result = "network";
    }
    inFlight.current = false;
    const next = receiveResult(prepared.state, result);
    if (next.status === "created" && next.created) return finish(next.created);
    if (result !== "network" && !result.ok && result.kind === "invalid" && result.fieldErrors?.entity_id) {
      // The database confirms the linked entry is gone (deleting it also
      // deletes its follow-ups, so nothing of this attempt can remain).
      toast.error(`“${entity.name}” no longer exists, so the follow-up could not be saved.`);
      close();
      router.refresh();
      return;
    }
    setState(next);
  };

  const check = async () => {
    if (inFlight.current || !canCheck(state)) return;
    inFlight.current = true;
    const checking = startCheck(state);
    setState(checking);
    let result: ActionResult<FollowUpRow | null> | "network";
    try {
      result = await findFollowUp(checking.id);
    } catch {
      result = "network";
    }
    inFlight.current = false;
    const next = receiveCheck(checking, result);
    if (next.status === "created" && next.created) {
      toast.success("The follow-up had already been saved.");
      return finish(next.created);
    }
    // Reveal the record that holds the id (never changed here).
    if (next.found) dispatch({ type: "upsertFollowUp", followUp: next.found });
    setState(next);
  };

  const requestClose = () => {
    if (busy) return;
    if (dirty || mayHaveBeenSaved(state)) setConfirmingDiscard(true);
    else close();
  };

  const discard = () => {
    const maybeSaved = mayHaveBeenSaved(state);
    setConfirmingDiscard(false);
    close();
    if (maybeSaved) router.refresh(); // a follow-up that was saved after all then appears
  };

  const failure = state.failure;
  const found = state.found;
  const foundEntry = found ? entries.get(found.entity_id) : undefined;
  const kindLabel = KIND_LABEL[entity.kind].one;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (busy) return; if (o) onOpenChange(true); else requestClose(); }}>
      <DialogContent className="sm:max-w-md" onCloseAutoFocus={onCloseAutoFocus}>
        <form onSubmit={(e) => void submit(e)} className="grid gap-4" aria-busy={busy || undefined}>
          <DialogHeader>
            <DialogTitle>New follow-up</DialogTitle>
            <DialogDescription>
              For {kindLabel} · <span className="font-medium text-foreground">{entity.name}</span>
            </DialogDescription>
          </DialogHeader>

          {separate && state.status === "draft" && (
            <Notice tone="info">This will be saved as a separate, new follow-up.</Notice>
          )}

          <FollowUpFields
            values={state.values}
            onChange={(values) => setState((s) => editValues(s, values))}
            readOnly={locked}
            errors={locked ? {} : (failure?.fieldErrors ?? {})}
          />

          {!locked && <DuplicateWarning duplicates={duplicates} />}

          {/* Definitive rejection of a draft (editable). */}
          {failure && !locked && state.status !== "pending" && (
            <Notice tone="error" role="alert">
              <p>{failure.message}</p>
              {generalErrors(failure.fieldErrors).map((m) => <p key={m}>{m}</p>)}
              {failure.signIn && <SignInAgainLink className="text-foreground" />}
            </Notice>
          )}

          {state.status === "uncertain" && (
            <Notice tone="warning" role="alert">
              <p className="font-medium">Not certain whether this follow-up was saved.</p>
              {failure && <p>{failure.message}</p>}
              <p>
                The form is locked, so Retry sends exactly the same follow-up again — it cannot create a second copy.
              </p>
              {failure?.signIn && <SignInAgainLink className="text-foreground" />}
            </Notice>
          )}

          {state.status === "conflict" && (
            <Notice tone="warning" role="alert">
              <p className="font-medium">A follow-up with this id already exists with different content.</p>
              <p>
                Nothing was created or overwritten. An earlier attempt may have saved this follow-up before it was
                changed, or the id belongs to another record. Check what exists before deciding.
              </p>
            </Notice>
          )}

          <CheckNotice state={state} found={found} foundEntry={foundEntry} />

          {canSaveAsNew(state) && (
            <p className="text-xs text-muted-foreground">
              “Save as new” creates a separate follow-up with a new id. If the existing one is this same follow-up,
              you will have two.
            </p>
          )}

          <DialogFooter className="flex-wrap gap-2">
            {!locked || state.status === "pending" ? (
              <>
                <Button type="button" variant="ghost" onClick={requestClose} disabled={busy}>Cancel</Button>
                <Button type="submit" disabled={busy}>
                  {state.status === "pending" && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  {state.status === "pending" ? "Saving…" : needsAck ? "Create anyway" : failure?.retrySame ? "Retry" : "Create"}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="ghost" onClick={requestClose} disabled={busy}>Discard…</Button>
                {canCheck(state) && (
                  <Button type="button" variant="outline" onClick={() => void check()} disabled={busy}>
                    {state.check === "checking" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Search className="size-4" aria-hidden />}
                    Check whether it was saved
                  </Button>
                )}
                {found && (
                  <Button type="button" variant="outline" disabled={busy} onClick={() => { onEditExisting(found); close(); }}>
                    Edit existing
                  </Button>
                )}
                {canSaveAsNew(state) && (
                  <Button type="button" variant="outline" disabled={busy} onClick={() => { setState(saveAsNew(state)); setSeparate(true); }}>
                    Save as new…
                  </Button>
                )}
                {(state.status === "uncertain" || (state.status === "conflict" && state.check === "not_found")) && (
                  <Button type="submit" disabled={busy}>Retry</Button>
                )}
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
      <DiscardChangesDialog
        open={confirmingDiscard}
        what="the new follow-up"
        description={
          mayHaveBeenSaved(state)
            ? "It may already have been saved: the outcome of an earlier attempt is not known. Discarding only closes this form; the page then reloads its data, so a saved follow-up will appear in the list."
            : undefined
        }
        onKeep={() => setConfirmingDiscard(false)}
        onDiscard={discard}
      />
    </Dialog>
  );
}

function CheckNotice({
  state, found, foundEntry,
}: { state: CreationState; found: FollowUpRow | null; foundEntry?: EntryRef }) {
  switch (state.check) {
    case "checking":
      return <Notice tone="info">Checking whether it was saved…</Notice>;
    case "failed":
      return (
        <Notice tone="error" role="alert">
          The check did not complete, so it is still not known whether the follow-up was saved. Try again.
        </Notice>
      );
    case "not_found":
      return (
        <Notice tone="info">
          {state.status === "conflict" ? (
            <p>
              No follow-up with this id is accessible to you, so the id may belong to a record you cannot see. Retry
              will most likely meet the same conflict.
            </p>
          ) : (
            <p>
              No follow-up with this id is accessible to you. That does not prove the earlier request failed. Retry
              sends the same follow-up again and cannot create a second copy.
            </p>
          )}
        </Notice>
      );
    case "different":
      return found ? (
        <Notice tone="info">
          <p>
            Found a follow-up with this id: “{found.title}”
            {foundEntry ? ` (${KIND_LABEL[foundEntry.kind].one} · ${foundEntry.name})` : ""}. Its content differs from
            what you entered, so it was left unchanged. It may be this follow-up, edited since.
          </p>
        </Notice>
      ) : null;
    default:
      return null;
  }
}

// --- Edit ------------------------------------------------------------------------

const valuesOf = (row: FollowUpRow): FollowUpFormValues => ({
  title: row.title,
  description: row.description ?? "",
  due_date: row.due_date ?? "",
});

type EditFailure = { message: string; fieldErrors: Record<string, string>; signIn: boolean; retry: boolean };

function EditFollowUpDialog({ row, open, onOpenChange, onSaved, onCloseAutoFocus }: EditProps) {
  const router = useRouter();
  const { data, dispatch, entries } = useWorkspace();
  const initial = valuesOf(row);
  const [values, setValues] = useState(initial);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<EditFailure | null>(null);
  const [ackKey, setAckKey] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const inFlight = useRef(false);

  const changed = (Object.keys(initial) as (keyof FollowUpFormValues)[]).filter((k) => values[k] !== initial[k]);
  const dirty = changed.length > 0;
  useUnfinishedForm(`follow-up-edit:${useId()}`, open && (dirty || pending));

  // Warn only when the title itself changed to match another open follow-up.
  const titleChanged = followUpTitleKey(values.title) !== followUpTitleKey(row.title);
  const duplicates =
    titleChanged && !row.is_completed
      ? findFollowUpDuplicates(data.followUps, { entityId: row.entity_id, title: values.title, excludeId: row.id })
      : [];
  const currentAck = duplicateAckKey(row.entity_id, values.title);
  const needsAck = duplicates.length > 0 && ackKey !== currentAck;

  const meeting = row.meeting_note_id ? data.notes.find((n) => n.id === row.meeting_note_id) : undefined;
  const entry = entries.get(row.entity_id);

  const close = () => onOpenChange(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (inFlight.current) return;
    if (!dirty) return close();
    const patch = Object.fromEntries(changed.map((k) => [k, values[k]]));
    const valid = validateFollowUpUpdate(patch);
    if (!valid.ok) {
      setFailure({ message: "Check the highlighted fields.", fieldErrors: valid.errors, signIn: false, retry: false });
      return;
    }
    if (duplicates.length > 0) setAckKey(currentAck);
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try {
      const result = await updateFollowUp(row.id, valid.value);
      if (result.ok) {
        dispatch({ type: "upsertFollowUp", followUp: result.data });
        onSaved(result.data);
        close();
        return;
      }
      if (result.kind === "not_found") {
        dispatch({ type: "removeFollowUp", id: row.id });
        toast.error(result.message);
        close();
        router.refresh();
        return;
      }
      setFailure({
        message: result.message,
        fieldErrors: result.fieldErrors ?? {},
        signIn: result.kind === "unauthorized",
        retry: result.kind !== "validation" && result.kind !== "invalid",
      });
    } catch {
      setFailure({ message: NETWORK_EDIT_MESSAGE, fieldErrors: {}, signIn: false, retry: true });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const requestClose = () => {
    if (pending) return;
    if (dirty) setConfirmingDiscard(true);
    else close();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (pending) return; if (o) onOpenChange(true); else requestClose(); }}>
      <DialogContent className="sm:max-w-md" onCloseAutoFocus={onCloseAutoFocus}>
        <form onSubmit={(e) => void submit(e)} className="grid gap-4" aria-busy={pending || undefined}>
          <DialogHeader>
            <DialogTitle>Edit follow-up</DialogTitle>
            <DialogDescription>
              {entry ? <>For {KIND_LABEL[entry.kind].one} · <span className="font-medium text-foreground">{entry.name}</span></> : "Edit the title, description or due date."}
            </DialogDescription>
          </DialogHeader>
          <FollowUpFields
            values={values}
            onChange={(v) => { setValues(v); setFailure((f) => f && { ...f, fieldErrors: {} }); }}
            readOnly={pending}
            errors={failure?.fieldErrors ?? {}}
          />
          {row.meeting_note_id && (
            <p className="text-xs text-muted-foreground">
              From meeting: {meeting ? meetingLabel(meeting) : "a meeting"} (cannot be changed here)
            </p>
          )}
          <DuplicateWarning duplicates={duplicates} />
          {failure && !pending && (
            <Notice tone="error" role="alert">
              <p>{failure.message}</p>
              {generalErrors(failure.fieldErrors).map((m) => <p key={m}>{m}</p>)}
              {failure.signIn && <SignInAgainLink className="text-foreground" />}
            </Notice>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={requestClose} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {pending ? "Saving…" : needsAck ? "Save anyway" : failure?.retry ? "Retry" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <DiscardChangesDialog
        open={confirmingDiscard}
        what="your changes to this follow-up"
        onKeep={() => setConfirmingDiscard(false)}
        onDiscard={() => { setConfirmingDiscard(false); setValues(initial); close(); }}
      />
    </Dialog>
  );
}
