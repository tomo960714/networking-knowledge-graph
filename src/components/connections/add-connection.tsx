"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { createEntry } from "@/app/actions/entries";
import { createRelationship } from "@/app/actions/details";
import { useUnfinishedForm } from "@/components/autosave/autosave-provider";
import { useDuplicateWarnings } from "@/components/entries/duplicates";
import { DiscardChangesDialog } from "@/components/forms/discard-changes-dialog";
import { STATUS_LABEL } from "@/components/entries/overviews";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { CONFIDENCE_LEVELS, CONTACT_STATUSES, LIMITS, type ConfidenceLevel, type ContactStatus } from "@/lib/db/constants";
import type { NoteRow, RelationshipRow } from "@/lib/db/database.types";
import { recommendationMatches } from "@/lib/relationships/recommendations";
import { eligibleMeetings, isReferralType, meetingLabel } from "@/lib/meetings/meetings";
import { connectableKinds, orient, typeOptions } from "@/lib/relationships/describe";
import { KIND_LABEL, type EntryRef } from "@/lib/workspace/types";
import { EntryPicker } from "./entry-picker";

export const CONFIDENCE_LABEL: Record<ConfidenceLevel, string> = {
  hypothesis: "Hypothesis",
  indicated: "Indicated",
  confirmed: "Confirmed",
};

const CUSTOM = "__custom__";
const NO_MEETING = "__none__";
/** Placeholder id of an entry that will be created when the connection is saved. */
const NEW_ENTRY = "__new__";

/** Plain-language meaning of the referral types (the user is implicit in the network). */
function meaningOf(typeKey: string | null | undefined, source: string, target: string): string | null {
  if (typeKey === "recommended") return `${source} recommended ${target} to you.`;
  if (typeKey === "introduced_me_to") return `${source} introduced you to ${target}.`;
  return null;
}

/**
 * Adds a relationship from the current entry to another (existing or new) entry.
 * With `meeting`, the connection is recorded from that meeting: the current
 * entry is its owner and the meeting is preselected as the origin.
 *
 * With `preset="recommendation"` (the after-meeting workflow) the form only
 * records "<self> recommended <person>" from `meeting`: people only, the
 * Recommended type and direction fixed, the meeting fixed. It also warns
 * about the same recommendation already recorded (acknowledged by "Record
 * anyway"), says which step succeeded when the person was created but the
 * relationship was not, and never repeats a relationship whose outcome is
 * uncertain without an explicit "Record again anyway".
 */
export function AddConnection({
  self, onDone, initialOther = null, onCreated, meeting = null, onDirtyChange, preset, onBusyChange, onRequestReload,
}: {
  self: EntryRef;
  onDone: () => void;
  /** Preselected counterpart (e.g. when connecting by dragging in the graph). */
  initialOther?: EntryRef | null;
  /**
   * A relationship was recorded. `found` (recommendation preset only): after an
   * uncertain attempt, a matching relationship appeared in reloaded data. That
   * is NOT proof the attempt created it (another tab or device may have).
   */
  onCreated?: (relationship: RelationshipRow, how?: "created" | "found") => void;
  /** Originating meeting to preselect (a meeting note of `self`). */
  meeting?: NoteRow | null;
  /** Reports whether the form holds meaningful input (e.g. to guard closing a dialog). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Constrains the form to one operation (see above). Requires `meeting`. */
  preset?: "recommendation";
  /** Reports whether a request is in flight (an uncertain outcome counts as dirty instead). */
  onBusyChange?: (busy: boolean) => void;
  /** Reloads the workspace data (offered when an outcome is uncertain). */
  onRequestReload?: () => void;
}) {
  const { data, dispatch } = useWorkspace();
  const recommendation = preset === "recommendation";
  const recommendedType = recommendation
    ? (data.relationshipTypes.find((t) => t.key === "recommended" && t.owner_id === null) ??
      data.relationshipTypes.find((t) => t.key === "recommended"))
    : undefined;
  const initialType = initialOther ? typeOptions(data.relationshipTypes, self.kind, initialOther.kind)[0] : undefined;
  const [other, setOther] = useState<EntryRef | null>(initialOther);
  const [typeId, setTypeId] = useState<string>(initialType ? initialType.type.id : CUSTOM);
  const [direction, setDirection] = useState<"outgoing" | "incoming">(initialType ? initialType.directions[0] : "outgoing");
  const [directed, setDirected] = useState(true);
  const [label, setLabel] = useState("");
  const [confidence, setConfidence] = useState<ConfidenceLevel>("hypothesis");
  const [description, setDescription] = useState("");
  const [meetingId, setMeetingId] = useState<string | null>(meeting?.id ?? null);
  const [statusChoice, setStatusChoice] = useState<ContactStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // Recommendation preset only:
  const [ackTarget, setAckTarget] = useState<string | null>(null);
  const [createdHere, setCreatedHere] = useState<EntryRef | null>(null);
  /** The relationship may have been recorded; `baseline` = matching ids known before sending. */
  const [uncertain, setUncertain] = useState<{ baseline: string[] } | null>(null);
  /** Name of a new person whose creation had no definite answer; not created again without an explicit choice. */
  const [personUncertain, setPersonUncertain] = useState<string | null>(null);
  const inFlight = useRef(false);
  useEffect(() => onBusyChange?.(pending), [pending, onBusyChange]);

  // Meaningful input = anything changed from how the form opened.
  const dirty =
    (other?.id ?? null) !== (initialOther?.id ?? null) ||
    typeId !== (initialType ? initialType.type.id : CUSTOM) ||
    label.trim() !== "" ||
    description.trim() !== "" ||
    confidence !== "hypothesis" ||
    meetingId !== (meeting?.id ?? null) ||
    statusChoice !== null ||
    uncertain !== null;
  useUnfinishedForm(`add-connection:${useId()}`, dirty);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  const cancel = () => (dirty ? setConfirmingDiscard(true) : onDone());

  const options = useMemo(
    () => (other ? typeOptions(data.relationshipTypes, self.kind, other.kind) : []),
    [data.relationshipTypes, self.kind, other],
  );
  const selected = recommendation
    ? (recommendedType ? { type: recommendedType, directions: ["outgoing" as const] } : undefined)
    : options.find((o) => o.type.id === typeId);
  const directions: readonly ("outgoing" | "incoming")[] = selected
    ? selected.directions
    : directed
      ? ["outgoing", "incoming"]
      : ["outgoing"];
  const effectiveDirection = directions.includes(direction) ? direction : directions[0];
  const isDirected = selected ? selected.type.is_directed : directed;
  const isNew = other?.id === NEW_ENTRY;

  // The source decides which meetings may be referenced (the database enforces
  // the same rule). Undirected relationships keep the current entry as source.
  const [source, target] = other ? (effectiveDirection === "outgoing" ? [self, other] : [other, self]) : [self, null];
  const meetings = source.id === NEW_ENTRY ? [] : eligibleMeetings(data.notes, source);
  const effectiveMeetingId = recommendation
    ? (meeting?.id ?? null)
    : meetingId && meetings.some((m) => m.id === meetingId) ? meetingId : null;
  const droppedMeeting = meetingId && !effectiveMeetingId ? data.notes.find((n) => n.id === meetingId) : undefined;

  // A new person recommended or introduced to me starts as "Recommended" (changeable before saving).
  const referral = isReferralType(selected?.type) && isDirected;
  const defaultStatus: ContactStatus = isNew && other?.kind === "person" && referral && target?.id === NEW_ENTRY ? "recommended" : "identified";
  const newStatus = statusChoice ?? defaultStatus;

  // Recommendation preset: the same recommendation already recorded (advisory).
  const matches =
    recommendation && recommendedType && other && !isNew
      ? recommendationMatches(data.relationships, { sourceId: self.id, targetId: other.id, typeId: recommendedType.id, meetingId: meeting?.id ?? null })
      : null;
  const hasMatches = !!matches && matches.fromMeeting.length + matches.elsewhere.length > 0;
  const needsAck = hasMatches && ackTarget !== other?.id;

  // An uncertain recommendation that shows up after a reload was recorded.
  const appeared =
    uncertain && matches
      ? [...matches.fromMeeting, ...matches.elsewhere].find((r) => r.source_note_id === effectiveMeetingId && !uncertain.baseline.includes(r.id))
      : undefined;
  useEffect(() => {
    // While "Record again anyway" is in flight, wait for its answer: the form
    // must not close (and stop tracking) an unresolved request. Its outcome
    // decides afterwards (success reports it; otherwise this runs again).
    if (!appeared || pending) return;
    // Found after a reload. It may come from the uncertain attempt or from elsewhere:
    // report what exists, close the form, send nothing again.
    onCreated?.(appeared, "found");
    toast.success("A matching recommendation from this meeting now exists. Nothing was sent again.");
    onDone();
  }, [appeared, pending, onCreated, onDone]);

  const chooseOther = (entry: EntryRef) => {
    setOther(entry);
    setStatusChoice(null);
    const first = typeOptions(data.relationshipTypes, self.kind, entry.kind)[0];
    setTypeId(first ? first.type.id : CUSTOM);
    setDirection(first ? first.directions[0] : "outgoing");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (recommendation) return void submitRecommendation();
    if (!other) return setError("Choose an entry to connect.");
    if (typeId === CUSTOM && !label.trim()) return setError("Enter a label or choose a relationship type.");
    setPending(true);
    setError(null);
    try {
      let counterpart = other;
      if (isNew) {
        const created = await createEntry(other.kind, other.kind === "person" ? { name: other.name, contact_status: newStatus } : { name: other.name });
        if (!created.ok) return setError(created.fieldErrors?.name ?? created.message);
        dispatch({ type: "upsertEntry", kind: other.kind, row: created.data });
        counterpart = { id: created.data.id, kind: other.kind, name: created.data.name };
        // From now on it is an existing entry: retrying cannot create it twice.
        setOther(counterpart);
        toast.success(`Created ${KIND_LABEL[other.kind].one.toLowerCase()} “${created.data.name}”`);
      }
      const result = await createRelationship({
        ...orient(self, counterpart, effectiveDirection),
        type_id: typeId === CUSTOM ? null : typeId,
        custom_label: label,
        is_directed: isDirected,
        confidence,
        description,
        source_note_id: effectiveMeetingId,
      });
      if (!result.ok) return setError(Object.values(result.fieldErrors ?? {})[0] ?? result.message);
      dispatch({ type: "upsertRelationship", relationship: result.data });
      onCreated?.(result.data);
      onDone();
    } catch {
      setError("Could not reach the server. Nothing more was saved — try again.");
    } finally {
      setPending(false);
    }
  };

  /**
   * Recommendation preset. Two separate operations: creating a new person
   * (if needed), then the relationship. A created person is kept and reused
   * by every retry; an uncertain relationship is not re-sent unless the user
   * explicitly chooses "Record again anyway".
   */
  const submitRecommendation = async (force = false) => {
    if (inFlight.current) return;
    if (!other) return setError("Choose the recommended person.");
    if (!recommendedType || !meeting) return setError("The “Recommended” relationship type is not available, so nothing can be recorded here.");
    if (uncertain && !force) return;
    const sameUncertainPerson = isNew && personUncertain !== null && other.name.trim() === personUncertain;
    if (sameUncertainPerson && !force) return; // only "Create … anyway" may try again
    if (needsAck && !uncertain) setAckTarget(other.id);
    inFlight.current = true;
    setPending(true);
    setError(null);
    let stage: "person" | "relationship" = "person";
    let counterpart = other;
    try {
      if (isNew) {
        // A new recommended person starts as "Recommended" (or the chosen status).
        const created = await createEntry("person", { name: other.name, contact_status: newStatus });
        if (!created.ok) {
          if (created.kind === "unavailable" || created.kind === "unknown") throw new Error(created.message);
          return setError(created.fieldErrors?.name ?? created.message);
        }
        setPersonUncertain(null);
        dispatch({ type: "upsertEntry", kind: "person", row: created.data });
        counterpart = { id: created.data.id, kind: "person", name: created.data.name };
        setOther(counterpart); // from now on an existing person: never created twice
        setCreatedHere(counterpart);
        setStatusChoice(null);
      }
      stage = "relationship";
      const baseline = recommendationMatches(data.relationships, {
        sourceId: self.id, targetId: counterpart.id, typeId: recommendedType.id, meetingId: meeting.id,
      });
      const known = [...baseline.fromMeeting, ...baseline.elsewhere].map((r) => r.id);
      let result: Awaited<ReturnType<typeof createRelationship>> | "network";
      try {
        result = await createRelationship({
          ...orient(self, counterpart, "outgoing"),
          type_id: recommendedType.id,
          custom_label: label,
          is_directed: true,
          confidence,
          description,
          source_note_id: meeting.id,
        });
      } catch {
        result = "network";
      }
      if (result !== "network" && result.ok) {
        setUncertain(null);
        dispatch({ type: "upsertRelationship", relationship: result.data });
        onCreated?.(result.data);
        onDone();
        return;
      }
      if (result === "network" || result.kind === "unavailable" || result.kind === "unknown") {
        setUncertain({ baseline: known });
        setError(result === "network" ? "No answer from the server." : result.message);
        return;
      }
      // Definitive: this request recorded nothing (an earlier uncertain one may have).
      setError(Object.values(result.fieldErrors ?? {})[0] ?? result.message);
    } catch {
      if (stage === "person") {
        setPersonUncertain(other.name.trim()); // explained by the warning shown for it
        setError(null);
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const arrowText = (d: "outgoing" | "incoming") =>
    other ? (d === "outgoing" ? `${self.name} → ${other.name}` : `${other.name} → ${self.name}`) : "";
  const meaning = isDirected && other && target ? meaningOf(selected?.type.key, source.name, target.name) : null;

  if (recommendation) {
    const locked = pending || uncertain !== null;
    const personBlocked = isNew && personUncertain !== null && other?.name.trim() === personUncertain;
    return (
      <form onSubmit={submit} className="grid gap-3 rounded-lg border bg-muted/30 p-3" aria-busy={pending || undefined}>
        {meeting && (
          <p className="text-xs text-muted-foreground">
            Recording from the meeting <span className="font-medium text-foreground">{meetingLabel(meeting)}</span>.
          </p>
        )}
        <fieldset disabled={locked} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="rec-other" className="text-xs text-muted-foreground">Recommended person</Label>
            <EntryPicker
              id="rec-other"
              kinds={["person"]}
              excludeId={self.id}
              value={other}
              onChange={chooseOther}
              placeholder="Choose or create a person…"
              onCreateRequest={(kind, name) => chooseOther({ id: NEW_ENTRY, kind, name })}
            />
          </div>
          {other && isNew && <NewEntryOptions entry={other} status={newStatus} onStatus={setStatusChoice} />}
          {other && (
            <>
              <p className="text-xs">
                <span className="text-muted-foreground">Relationship: </span>
                <span className="font-medium">Recommended</span> · {self.name} → {other.name}
              </p>
              <p className="text-xs text-muted-foreground">
                {self.name} recommended {other.name} to you. This records the recommendation only; it does not mean an
                introduction has happened.
              </p>
              {!isNew && other.id !== createdHere?.id && (
                <p className="text-xs text-muted-foreground">{other.name}’s contact status is not changed.</p>
              )}
              {matches && hasMatches && (
                <div role="status" className="grid gap-1 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
                  <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="size-3.5" aria-hidden /> Possible duplicate</p>
                  {matches.fromMeeting.length > 0 && (
                    <p>Already recorded from this meeting: {self.name} recommended {other.name}.</p>
                  )}
                  {matches.elsewhere.length > 0 && (
                    <p>
                      Already recorded {matches.elsewhere.length === 1 ? "once" : `${matches.elsewhere.length} times`} elsewhere (another or no meeting).
                    </p>
                  )}
                  <p>You can still record it again.</p>
                </div>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor="rec-label" className="text-xs text-muted-foreground">Custom label (optional)</Label>
                <Input id="rec-label" value={label} maxLength={LIMITS.relationshipLabel} onChange={(e) => setLabel(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="rec-confidence" className="text-xs text-muted-foreground">Confidence</Label>
                <Select value={confidence} onValueChange={(v) => setConfidence(v as ConfidenceLevel)} disabled={locked}>
                  <SelectTrigger id="rec-confidence" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CONFIDENCE_LEVELS.map((c) => <SelectItem key={c} value={c}>{CONFIDENCE_LABEL[c]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="rec-description" className="text-xs text-muted-foreground">Description (optional)</Label>
                <Textarea id="rec-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
            </>
          )}
        </fieldset>
        {createdHere && !pending && (error || uncertain) && (
          <p role="status" className="text-xs">
            Created person “{createdHere.name}”. {uncertain ? "Whether the recommendation was recorded is not certain." : "The recommendation was not recorded."}{" "}
            {!uncertain && `Retrying uses the existing ${createdHere.name}; the person is not created again.`}
          </p>
        )}
        {personBlocked && !pending && (
          <div id="rec-person-uncertain" role="alert" className="grid gap-1 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            <p className="font-medium">Not certain whether “{personUncertain}” was created.</p>
            <p>
              Reload the data to check. If they appear, choose them from the list. Creating them again without checking
              may create a duplicate person.
            </p>
          </div>
        )}
        {uncertain && !pending ? (
          <div id="rec-uncertain" role="alert" className="grid gap-1 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            <p className="font-medium">Not certain whether the recommendation was recorded.</p>
            {error && <p>{error}</p>}
            <p>
              Reload the data to check: if it was recorded, it appears in the list and this form closes. Recording again
              without checking may create a duplicate.
            </p>
          </div>
        ) : (
          error && !pending && <p role="alert" className="text-xs text-destructive">{error}</p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={cancel} disabled={pending}>Cancel</Button>
          {(uncertain || personBlocked) && onRequestReload && (
            <Button type="button" variant="outline" size="sm" onClick={onRequestReload} disabled={pending}>
              <RefreshCw className="size-4" aria-hidden /> Reload to check
            </Button>
          )}
          {uncertain ? (
            <Button type="button" variant="outline" size="sm" disabled={pending} aria-describedby="rec-uncertain" onClick={() => void submitRecommendation(true)}>
              Record again anyway
            </Button>
          ) : personBlocked ? (
            <Button type="button" variant="outline" size="sm" disabled={pending} aria-describedby="rec-person-uncertain" onClick={() => void submitRecommendation(true)}>
              Create “{personUncertain}” anyway
            </Button>
          ) : (
            <Button type="submit" size="sm" disabled={pending || !other || !recommendedType}>
              {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {pending ? "Recording…" : needsAck ? "Record anyway" : "Record recommendation"}
            </Button>
          )}
        </div>
        <DiscardChangesDialog
          open={confirmingDiscard}
          what="the recommendation"
          description={
            uncertain
              ? "It may already have been recorded: the outcome of the last attempt is not known. Discarding only closes this form."
              : undefined
          }
          onKeep={() => setConfirmingDiscard(false)}
          onDiscard={() => { setConfirmingDiscard(false); onDone(); }}
        />
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg border bg-muted/30 p-3">
      {meeting && (
        <p className="text-xs text-muted-foreground">
          Recording from the meeting <span className="font-medium text-foreground">{meetingLabel(meeting)}</span>.
        </p>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="rel-other" className="text-xs text-muted-foreground">Connect to</Label>
        <EntryPicker
          id="rel-other"
          kinds={connectableKinds(self.kind)}
          excludeId={self.id}
          value={other}
          onChange={chooseOther}
          onCreateRequest={(kind, name) => chooseOther({ id: NEW_ENTRY, kind, name })}
        />
      </div>
      {other && isNew && (
        <NewEntryOptions entry={other} status={newStatus} onStatus={setStatusChoice} />
      )}
      {other && (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor="rel-type" className="text-xs text-muted-foreground">Relationship</Label>
            <Select value={typeId} onValueChange={setTypeId}>
              <SelectTrigger id="rel-type" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {options.map((o) => <SelectItem key={o.type.id} value={o.type.id}>{o.type.name}</SelectItem>)}
                <SelectItem value={CUSTOM}>Custom label only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {typeId === CUSTOM && (
            <div className="flex items-center gap-2">
              <Checkbox id="rel-directed" checked={directed} onCheckedChange={(c) => setDirected(c === true)} />
              <Label htmlFor="rel-directed" className="text-sm font-normal">Has a direction</Label>
            </div>
          )}
          {isDirected && directions.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor="rel-direction" className="text-xs text-muted-foreground">Direction</Label>
              <Select value={effectiveDirection} onValueChange={(v) => setDirection(v as "outgoing" | "incoming")}>
                <SelectTrigger id="rel-direction" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {directions.map((d) => <SelectItem key={d} value={d}>{arrowText(d)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {isDirected && directions.length === 1 && (
            <p className="text-xs text-muted-foreground">Direction: {arrowText(effectiveDirection)}</p>
          )}
          {meaning && <p className="text-xs text-muted-foreground">{meaning}</p>}
          <MeetingField
            source={source}
            meetings={meetings}
            value={effectiveMeetingId}
            onChange={setMeetingId}
            dropped={droppedMeeting}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="rel-label" className="text-xs text-muted-foreground">
              {typeId === CUSTOM ? "Label" : "Custom label (optional)"}
            </Label>
            <Input id="rel-label" value={label} maxLength={LIMITS.relationshipLabel} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rel-confidence" className="text-xs text-muted-foreground">Confidence</Label>
            <Select value={confidence} onValueChange={(v) => setConfidence(v as ConfidenceLevel)}>
              <SelectTrigger id="rel-confidence" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CONFIDENCE_LEVELS.map((c) => <SelectItem key={c} value={c}>{CONFIDENCE_LABEL[c]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rel-description" className="text-xs text-muted-foreground">Description (optional)</Label>
            <Textarea id="rel-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={cancel} disabled={pending}>Cancel</Button>
        <Button type="submit" size="sm" disabled={pending || !other}>
          {pending && <Loader2 className="size-4 animate-spin" aria-hidden />} Add connection
        </Button>
      </div>
      <DiscardChangesDialog
        open={confirmingDiscard}
        what="the new connection"
        onKeep={() => setConfirmingDiscard(false)}
        onDiscard={() => { setConfirmingDiscard(false); onDone(); }}
      />
    </form>
  );
}

/** A new entry, created when the connection is saved: duplicate warning and (people) initial status. */
function NewEntryOptions({
  entry, status, onStatus,
}: { entry: EntryRef; status: ContactStatus; onStatus: (s: ContactStatus) => void }) {
  const duplicates = useDuplicateWarnings(entry.kind, { name: entry.name });
  return (
    <div className="grid gap-2 rounded-md border border-dashed bg-background p-2.5 text-xs">
      <p className="flex items-center gap-1.5">
        <Plus className="size-3.5 text-muted-foreground" aria-hidden />
        New {KIND_LABEL[entry.kind].one.toLowerCase()} “{entry.name}” will be created when you add the connection.
      </p>
      {duplicates.length > 0 && (
        <p role="status" className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
          <AlertTriangle className="size-3.5" aria-hidden />
          Possible duplicate: {duplicates.map((d) => `${d.name} (${d.reasons})`).join(", ")}
        </p>
      )}
      {entry.kind === "person" && (
        <div className="grid gap-1">
          <Label htmlFor="rel-new-status" className="text-xs text-muted-foreground">Contact status</Label>
          <Select value={status} onValueChange={(v) => onStatus(v as ContactStatus)}>
            <SelectTrigger id="rel-new-status" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CONTACT_STATUSES.map((s) => <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

/** Optional originating meeting: only meetings of the source person are offered. */
function MeetingField({
  source, meetings, value, onChange, dropped,
}: {
  source: EntryRef;
  meetings: NoteRow[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** A previously chosen meeting that no longer fits the source (after a direction change). */
  dropped?: NoteRow;
}) {
  if (source.kind !== "person") {
    return (
      <p className="text-xs text-muted-foreground">
        Originating meeting: only relationships that start from a person can reference a meeting (the source here is a{" "}
        {KIND_LABEL[source.kind].one.toLowerCase()}).
      </p>
    );
  }
  if (source.id === NEW_ENTRY) {
    return <p className="text-xs text-muted-foreground">Originating meeting: {source.name} is new and has no meetings yet.</p>;
  }
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="rel-meeting" className="text-xs text-muted-foreground">Originating meeting (optional)</Label>
      <Select value={value ?? NO_MEETING} onValueChange={(v) => onChange(v === NO_MEETING ? null : v)} disabled={meetings.length === 0}>
        <SelectTrigger id="rel-meeting" className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_MEETING}>{meetings.length === 0 ? `No meetings with ${source.name} yet` : "No meeting"}</SelectItem>
          {meetings.map((m) => <SelectItem key={m.id} value={m.id}>{meetingLabel(m)}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">Meetings with {source.name}, the source of this relationship.</p>
      {dropped && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
          “{meetingLabel(dropped)}” is not a meeting with {source.name}, so it will not be linked. Switch the direction back to link it.
        </p>
      )}
    </div>
  );
}
