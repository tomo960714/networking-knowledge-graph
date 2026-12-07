"use client";

import { useState, type ReactNode } from "react";
import { Trash2, X } from "lucide-react";
import { AfterMeetingProvider } from "@/components/after-meeting/after-meeting-provider";
import { ConnectionsTab } from "@/components/connections/connections-tab";
import { FollowUpsSection } from "@/components/follow-ups/follow-ups-section";
import { KIND_ICON } from "@/components/connections/entry-picker";
import { AutosaveSelect } from "@/components/autosave/fields";
import { SaveStatus } from "@/components/autosave/save-status";
import { NotesTab } from "@/components/notes/notes-tab";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRevealedNote } from "@/components/workspace/use-selection";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { CONTACT_STATUSES, type EntityKind } from "@/lib/db/constants";
import type { CompanyRow, PersonRow, TaskRow } from "@/lib/db/database.types";
import { KIND_LABEL, type EntryRow } from "@/lib/workspace/types";
import { CreateEntryDialog } from "./create-entry-dialog";
import { DeleteEntryDialog } from "./delete-entry-dialog";
import { CompanyOverview, PersonOverview, STATUS_LABEL, TaskOverview } from "./overviews";
import { useEntryAutosave } from "./use-entry-autosave";

/** The consistent right-side panel: Overview, Connections, Notes. */
export function DetailsPanel({
  kind,
  row,
  onClose,
  onSelect,
  actions,
  onOpenEntry,
}: {
  kind: EntityKind;
  row: EntryRow;
  onClose: () => void;
  onSelect: (id: string) => void;
  /** Extra header buttons (e.g. "Focus" on the network page). */
  actions?: ReactNode;
  /** Opens a connected entry in place instead of navigating to its section. */
  onOpenEntry?: (id: string) => void;
}) {
  const { data } = useWorkspace();
  const [controller, snapshot] = useEntryAutosave(kind, row);
  const [deleting, setDeleting] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const Icon = KIND_ICON[kind];
  const name = (snapshot.values.name as string) || row.name;
  const connections = data.relationships.filter((r) => r.source_id === row.id || r.target_id === row.id).length;
  const notes = data.notes.filter((n) => n.entity_id === row.id).length;

  // ?note=<id> of this entry (following a link to a meeting): show the Notes tab.
  const [noteParam, clearNoteParam] = useRevealedNote();
  const revealNoteId = noteParam && data.notes.some((n) => n.id === noteParam && n.entity_id === row.id) ? noteParam : null;
  const [tab, setTab] = useState(revealNoteId ? "notes" : "overview");
  const [handledReveal, setHandledReveal] = useState<string | null>(null);
  if (revealNoteId !== handledReveal) {
    setHandledReveal(revealNoteId);
    if (revealNoteId) setTab("notes");
  }

  const panel = (
    <section aria-label={`${KIND_LABEL[kind].one} details`} className="flex h-full min-h-0 flex-col">
      <header className="border-b px-4 py-3">
        <div className="flex items-start gap-2">
          <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold" title={name}>{name}</h2>
          </div>
          {kind === "person" && (
            <AutosaveSelect
              controller={controller}
              field="contact_status"
              label="Contact status"
              className="w-36 shrink-0 gap-1 [&_label]:sr-only"
              options={CONTACT_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            />
          )}
          {actions}
          <Button size="icon-sm" variant="ghost" aria-label={`Delete ${KIND_LABEL[kind].one.toLowerCase()}`} onClick={() => setDeleting(true)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Close details" onClick={onClose}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        {/* Own full-width line: failure messages with Retry / "Sign in again" stay readable. */}
        <SaveStatus snapshot={snapshot} onRetry={() => void controller.retry()} className="ml-6" />
      </header>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="mx-4 mt-3 w-auto self-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="connections">Connections{connections > 0 && ` (${connections})`}</TabsTrigger>
          <TabsTrigger value="notes">Notes{notes > 0 && ` (${notes})`}</TabsTrigger>
        </TabsList>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <TabsContent value="overview" className="grid gap-4">
            <FollowUpsSection entity={{ id: row.id, kind, name }} />
            {kind === "task" && (
              <TaskOverview task={row as TaskRow} controller={controller} onAddSubtask={() => setAddingSubtask(true)} onSelect={onSelect} />
            )}
            {kind === "company" && <CompanyOverview company={row as CompanyRow} controller={controller} />}
            {kind === "person" && <PersonOverview person={row as PersonRow} controller={controller} />}
          </TabsContent>
          <TabsContent value="connections">
            <ConnectionsTab self={{ id: row.id, kind, name }} onOpenEntry={onOpenEntry} />
          </TabsContent>
          <TabsContent value="notes">
            <NotesTab entity={{ id: row.id, kind }} revealNoteId={revealNoteId} onRevealed={clearNoteParam} />
          </TabsContent>
        </div>
      </Tabs>

      <DeleteEntryDialog kind={kind} id={row.id} open={deleting} onOpenChange={setDeleting} onDeleted={onClose} />
      {kind === "task" && (
        <CreateEntryDialog
          kind="task"
          parentId={row.id}
          open={addingSubtask}
          onOpenChange={setAddingSubtask}
          onCreated={(created) => onSelect(created.id)}
        />
      )}
    </section>
  );
  // A person's after-meeting workflow lives above the tabs (survives collapsing, tab switches and refreshes).
  return kind === "person" ? <AfterMeetingProvider person={{ id: row.id, kind, name }}>{panel}</AfterMeetingProvider> : panel;
}
