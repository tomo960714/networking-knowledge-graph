"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Minus, Plus, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { deleteRelationship, updateRelationship } from "@/app/actions/details";
import { toSaveOutcome, useAutosaveRecord, useAutosaveRegistry } from "@/components/autosave/autosave-provider";
import { AutosaveCheckbox, AutosaveInput, AutosaveSelect, AutosaveTextarea } from "@/components/autosave/fields";
import { SaveStatus } from "@/components/autosave/save-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { CONFIDENCE_LEVELS } from "@/lib/db/constants";
import type { NoteRow, RelationshipRow } from "@/lib/db/database.types";
import { eligibleMeetings, meetingLabel } from "@/lib/meetings/meetings";
import { describeRelationship, groupByCounterpart, typeOptions, type RelationshipView } from "@/lib/relationships/describe";
import { validateRelationshipUpdate } from "@/lib/validation/entities";
import { KIND_LABEL, SECTION_PATH, type EntryRef } from "@/lib/workspace/types";
import { AddConnection, CONFIDENCE_LABEL } from "./add-connection";
import { KIND_ICON } from "./entry-picker";

const relKey = (id: string) => `rel:${id}`;

/** An entry's relationships, grouped by the connected entry, plus "Add connection". */
export function ConnectionsTab({ self, onOpenEntry }: { self: EntryRef; onOpenEntry?: (id: string) => void }) {
  const { data, entries, typesById } = useWorkspace();
  const [adding, setAdding] = useState(false);

  const groups = useMemo(() => {
    const views = data.relationships
      .filter((r) => r.source_id === self.id || r.target_id === self.id)
      .map((r) => describeRelationship(r, self.id, typesById));
    return [...groupByCounterpart(views)].sort(([a], [b]) =>
      (entries.get(a)?.name ?? "").localeCompare(entries.get(b)?.name ?? ""),
    );
  }, [data.relationships, self.id, typesById, entries]);

  return (
    <div className="grid gap-3">
      {adding ? (
        <AddConnection self={self} onDone={() => setAdding(false)} />
      ) : (
        <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden /> Add connection
        </Button>
      )}
      {groups.length === 0 && !adding && (
        <p className="py-6 text-center text-sm text-muted-foreground">No connections yet.</p>
      )}
      <ul className="grid gap-3">
        {groups.map(([counterpartId, views]) => {
          const counterpart = entries.get(counterpartId);
          if (!counterpart) return null;
          const Icon = KIND_ICON[counterpart.kind];
          return (
            <li key={counterpartId} className="rounded-lg border">
              {onOpenEntry ? (
                <button
                  type="button"
                  onClick={() => onOpenEntry(counterpart.id)}
                  className="flex w-full items-center gap-2 border-b px-3 py-2 text-left text-sm font-medium hover:bg-muted/50"
                >
                  <Icon className="size-4 text-muted-foreground" aria-hidden /> {counterpart.name}
                  {views.length > 1 && <Badge variant="outline" className="ml-auto">{views.length}</Badge>}
                </button>
              ) : (
                <Link
                  href={`${SECTION_PATH[counterpart.kind]}?selected=${counterpart.id}`}
                  className="flex items-center gap-2 border-b px-3 py-2 text-sm font-medium hover:bg-muted/50"
                >
                  <Icon className="size-4 text-muted-foreground" aria-hidden /> {counterpart.name}
                  {views.length > 1 && <Badge variant="outline" className="ml-auto">{views.length}</Badge>}
                </Link>
              )}
              <ul className="divide-y">
                {views.map((view) => (
                  <RelationshipItem key={view.relationship.id} view={view} self={self} counterpart={counterpart} />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const ARROW = { out: ArrowRight, in: ArrowLeft, none: Minus } as const;

/** One relationship: summary row (type, direction, confidence, description) + autosaved editor. */
export function RelationshipItem({
  view, self, counterpart, defaultOpen = false, showDirection = false, onDeleted,
}: {
  view: RelationshipView;
  self: EntryRef;
  counterpart: EntryRef;
  defaultOpen?: boolean;
  /** Also show the direction as text in the summary row. */
  showDirection?: boolean;
  onDeleted?: () => void;
}) {
  const { data, dispatch } = useWorkspace();
  const registry = useAutosaveRegistry();
  const [open, setOpen] = useState(defaultOpen);
  const [confirming, setConfirming] = useState(false);
  const row = view.relationship;

  // Latest stored row: the server checks "type or label" against these values.
  const latest = useRef(row);
  useEffect(() => { latest.current = row; }, [row]);

  const [controller, snapshot] = useAutosaveRecord<RelationshipRow>(relKey(row.id), () => ({
    initial: row,
    save: async (patch) => {
      const { id, type_id, custom_label } = latest.current;
      return toSaveOutcome(await updateRelationship({ id, type_id, custom_label }, patch as Record<string, unknown>));
    },
    validate: (field, value) => {
      const current = { type_id: latest.current.type_id, custom_label: latest.current.custom_label };
      const result = validateRelationshipUpdate(current, { [field]: value });
      return result.ok ? null : (result.errors[field] ?? Object.values(result.errors)[0] ?? null);
    },
  }));
  useEffect(() => controller.setBase(row), [controller, row]);
  useEffect(() => controller.onSaved((saved) => dispatch({ type: "upsertRelationship", relationship: saved })), [controller, dispatch]);

  // Types valid for this orientation (endpoints never change on edit).
  const orientation = view.arrow === "in" ? "incoming" : "outgoing";
  const allowedTypes = typeOptions(data.relationshipTypes, self.kind, counterpart.kind).filter((o) =>
    o.directions.includes(orientation) && (row.is_directed || !o.type.is_directed || o.type.source_kind === null),
  );

  const remove = async () => {
    try {
      const result = await deleteRelationship(row.id);
      if (!result.ok) return toast.error(result.message);
      registry.remove(relKey(row.id));
      dispatch({ type: "removeRelationship", id: row.id });
      onDeleted?.();
    } catch {
      toast.error("Could not reach the server. The connection was not deleted.");
    }
  };

  const Arrow = ARROW[view.arrow];
  const direction =
    view.arrow === "out" ? `${self.name} → ${counterpart.name}` : view.arrow === "in" ? `${counterpart.name} → ${self.name}` : "No direction";
  const source = row.source_id === self.id ? self : counterpart;
  const meeting = row.source_note_id ? (data.notes.find((n) => n.id === row.source_note_id) ?? null) : null;
  const meetings = eligibleMeetings(data.notes, source);

  return (
    <li className="px-3 py-2">
      <div className="flex items-center gap-2 text-sm">
        <button type="button" onClick={() => setOpen((o) => !o)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open}>
          {open ? <ChevronDown className="size-3.5 shrink-0" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0" aria-hidden />}
          <Arrow className="size-3.5 shrink-0 text-muted-foreground" aria-label={direction} />
          <span className="truncate">{view.label}</span>
        </button>
        <Badge variant={row.confidence === "confirmed" ? "default" : "outline"} className="shrink-0">{CONFIDENCE_LABEL[row.confidence]}</Badge>
      </div>
      {showDirection && !open && <p className="mt-0.5 pl-5 text-xs text-muted-foreground">{direction}</p>}
      {row.source_note_id && <MeetingLink meeting={meeting} source={source} />}
      {row.description && !open && <p className="mt-1 line-clamp-2 pl-5 text-xs text-muted-foreground">{row.description}</p>}
      {open && (
        <div className="mt-3 grid gap-3 pl-5">
          <p className="text-xs text-muted-foreground">{direction}</p>
          <AutosaveSelect
            controller={controller}
            field="type_id"
            label="Relationship type"
            allowNone
            noneLabel="No type (label only)"
            options={allowedTypes.map((o) => ({ value: o.type.id, label: o.type.name }))}
          />
          <AutosaveInput controller={controller} field="custom_label" label="Custom label" />
          {row.type_id === null && <AutosaveCheckbox controller={controller} field="is_directed" label="Has a direction" />}
          <AutosaveSelect
            controller={controller}
            field="confidence"
            label="Confidence"
            options={CONFIDENCE_LEVELS.map((c) => ({ value: c, label: CONFIDENCE_LABEL[c] }))}
          />
          <AutosaveTextarea controller={controller} field="description" label="Description" rows={2} />
          {source.kind === "person" ? (
            <div className="grid gap-1">
              <AutosaveSelect
                controller={controller}
                field="source_note_id"
                label="Originating meeting"
                allowNone
                noneLabel={meetings.length === 0 ? `No meetings with ${source.name} yet` : "No meeting"}
                options={meetings.map((m) => ({ value: m.id, label: meetingLabel(m) }))}
              />
              <p className="text-xs text-muted-foreground">Meetings with {source.name}, the source of this relationship.</p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Only relationships that start from a person can reference a meeting (the source here is a{" "}
              {KIND_LABEL[source.kind].one.toLowerCase()}).
            </p>
          )}
          <div className="flex items-center gap-2">
            <SaveStatus snapshot={snapshot} onRetry={() => void controller.retry()} />
            <span className="flex-1" />
            {confirming ? (
              <>
                <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
                <Button size="xs" variant="destructive" onClick={() => void remove()}>Delete connection</Button>
              </>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => setConfirming(true)}>
                <Trash2 className="size-3.5" aria-hidden /> Delete
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/** "From meeting with Jane: 15 Nov 2026 — …" with a link that opens the meeting. */
function MeetingLink({ meeting, source }: { meeting: NoteRow | null; source: EntryRef }) {
  const navigation = useEntryNavigation();
  if (!meeting) {
    return <p className="mt-1 pl-5 text-xs text-muted-foreground">From a meeting with {source.name} (not loaded)</p>;
  }
  return (
    <p className="mt-1 flex items-center gap-1 pl-5 text-xs text-muted-foreground">
      <Users className="size-3 shrink-0" aria-hidden />
      <span className="shrink-0">From meeting with {source.name}:</span>
      <button
        type="button"
        className="min-w-0 truncate text-left text-primary hover:underline"
        onClick={() => navigation.openMeeting(source.id, meeting.id)}
        aria-label={`Open meeting ${meetingLabel(meeting)} with ${source.name}`}
      >
        {meetingLabel(meeting)}
      </button>
    </p>
  );
}
