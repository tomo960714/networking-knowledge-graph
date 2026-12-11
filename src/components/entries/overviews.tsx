"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, ChevronsUpDown, ClipboardList, CornerDownRight, ExternalLink, Loader2, Plus, Users } from "lucide-react";
import { AutosaveCheckbox, AutosaveInput, AutosaveSelect, AutosaveTextarea, type FieldController } from "@/components/autosave/fields";
import { useLocalToday } from "@/components/follow-ups/use-local-today";
import { TagInput } from "@/components/tags/tag-input";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEntryNavigation } from "@/components/workspace/entry-navigation";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { networkingSummary, meetingLabel, type Referral } from "@/lib/meetings/meetings";
import { prepareHref } from "@/lib/meeting-prep/href";
import { describeRelationship } from "@/lib/relationships/describe";
import { INTEREST_LEVELS, type ContactStatus, type InterestLevel } from "@/lib/db/constants";
import type { CompanyRow, PersonRow, TaskRow } from "@/lib/db/database.types";
import { ancestorPath, buildTaskTree, validParentOptions, visibleRows } from "@/lib/tasks/tree";
import { isOpenableUrl } from "@/lib/urls";
import { cn } from "@/lib/utils";
import { useDuplicateWarnings } from "./duplicates";

export const INTEREST_LABEL: Record<InterestLevel, string> = { low: "Low", medium: "Medium", high: "High" };
export const STATUS_LABEL: Record<ContactStatus, string> = {
  identified: "Identified", recommended: "Recommended", contacted: "Contacted", connected: "Connected", met: "Met",
};

// --- Task ----------------------------------------------------------------------

export function TaskOverview({
  task, controller, onAddSubtask, onSelect,
}: {
  task: TaskRow;
  controller: FieldController;
  onAddSubtask: () => void;
  onSelect: (id: string) => void;
}) {
  const { data } = useWorkspace();
  const children = data.tasks.filter((t) => t.parent_id === task.id).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="grid gap-4">
      <AutosaveInput controller={controller} field="name" label="Name" />
      <ParentPicker task={task} controller={controller} />
      <AutosaveTextarea controller={controller} field="description" label="Description" rows={3} />
      <AutosaveTextarea controller={controller} field="potential_value" label="Potential value" rows={3} placeholder="Where could this create value?" />
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">Subtasks ({children.length})</span>
          <Button size="xs" variant="ghost" onClick={onAddSubtask}><Plus className="size-3.5" aria-hidden /> Add subtask</Button>
        </div>
        {children.length > 0 && (
          <ul className="grid gap-0.5">
            {children.map((child) => (
              <li key={child.id}>
                <button type="button" onClick={() => onSelect(child.id)} className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-sm hover:bg-muted">
                  <CornerDownRight className="size-3.5 text-muted-foreground" aria-hidden /> {child.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Parent selection that never offers the task itself or its descendants. */
function ParentPicker({ task, controller }: { task: TaskRow; controller: FieldController }) {
  const { data } = useWorkspace();
  const [open, setOpen] = useState(false);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const parentId = (snapshot.values.parent_id as string | null) ?? null;
  const error = snapshot.fieldErrors.parent_id;
  const options = validParentOptions(data.tasks, task.id);
  const rows = visibleRows(buildTaskTree(options), new Set(options.map((t) => t.id)));
  const parentLabel = parentId ? ancestorPath(data.tasks, parentId).join(" › ") : "None (top level)";

  const choose = (id: string | null) => {
    controller.set("parent_id", id, { immediate: true });
    setOpen(false);
  };

  return (
    <div className="grid gap-1.5">
      <Label htmlFor="parent-picker" className="text-xs font-medium text-muted-foreground">Parent task</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id="parent-picker" variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-normal">
            <span className="truncate">{parentLabel}</span>
            <ChevronsUpDown className="size-4 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search tasks…" />
            <CommandList>
              <CommandEmpty>No other task can be the parent.</CommandEmpty>
              <CommandGroup>
                <CommandItem value="__top__ none top level" onSelect={() => choose(null)}>
                  <Check className={cn("size-4", parentId === null ? "opacity-100" : "opacity-0")} aria-hidden /> None (top level)
                </CommandItem>
                {rows.map(({ node }) => (
                  <CommandItem key={node.task.id} value={`${node.task.name} ${node.task.id}`} onSelect={() => choose(node.task.id)}>
                    <Check className={cn("size-4", parentId === node.task.id ? "opacity-100" : "opacity-0")} aria-hidden />
                    <span style={{ paddingLeft: `${node.depth * 12}px` }}>{node.task.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

// --- Company -------------------------------------------------------------------

export function CompanyOverview({ company, controller }: { company: CompanyRow; controller: FieldController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const website = (snapshot.values.website as string | null) ?? null;
  return (
    <div className="grid gap-4">
      <AutosaveInput controller={controller} field="name" label="Name" />
      <div className="grid gap-4 sm:grid-cols-2">
        <AutosaveInput controller={controller} field="industry" label="Industry" />
        <AutosaveInput controller={controller} field="location" label="Location" />
      </div>
      <AutosaveInput
        controller={controller}
        field="website"
        type="url"
        label="Website"
        placeholder="https://"
        hint={<UrlHint url={website} kind="company" id={company.id} />}
      />
      <AutosaveSelect
        controller={controller}
        field="interest_level"
        label="Interest level"
        allowNone
        options={INTEREST_LEVELS.map((l) => ({ value: l, label: INTEREST_LABEL[l] }))}
      />
      <TagInput entity={{ id: company.id, kind: "company" }} />
      <AutosaveTextarea controller={controller} field="description" label="Description" rows={4} />
    </div>
  );
}

// --- Person --------------------------------------------------------------------

export function PersonOverview({ person, controller }: { person: PersonRow; controller: FieldController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const linkedin = (snapshot.values.linkedin_url as string | null) ?? null;
  return (
    <div className="grid gap-4">
      <PrepareForMeetingLink personId={person.id} controller={controller} />
      <NetworkingSummaryCard personId={person.id} />
      <AutosaveInput controller={controller} field="name" label="Name" />
      <AutosaveInput controller={controller} field="job_title" label="Job title" />
      <AutosaveInput
        controller={controller}
        field="linkedin_url"
        type="url"
        label="LinkedIn"
        placeholder="https://www.linkedin.com/in/…"
        hint={<UrlHint url={linkedin} kind="person" id={person.id} />}
      />
      <div className="grid gap-2">
        <span className="text-xs font-medium text-muted-foreground">Classification</span>
        <AutosaveCheckbox controller={controller} field="is_networking_contact" label="Networking contact" />
        <AutosaveCheckbox controller={controller} field="is_career_inspiration" label="Career inspiration" />
      </div>
      <TagInput entity={{ id: person.id, kind: "person" }} />
    </div>
  );
}

/**
 * Opens the read-only meeting preparation page. Unsaved field edits of this
 * person are saved first (the page is loaded from the server), so it never
 * shows an older value; if the save fails or a field is invalid, the panel
 * stays open with the error and its Retry.
 */
function PrepareForMeetingLink({ personId, controller }: { personId: string; controller: FieldController }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const href = prepareHref(personId);
  return (
    <Button asChild variant="outline" size="sm" className="justify-self-start">
      <Link
        href={href}
        aria-disabled={saving || undefined}
        onClick={async (event) => {
          if (!saving && !controller.getSnapshot().hasUnsaved) return; // ordinary navigation
          event.preventDefault();
          if (saving) return;
          setSaving(true);
          try {
            await controller.flush();
          } finally {
            setSaving(false);
          }
          if (!controller.getSnapshot().hasUnsaved) router.push(href);
        }}
      >
        {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ClipboardList className="size-4" aria-hidden />}
        {saving ? "Saving changes…" : "Prepare for meeting"}
      </Link>
    </Button>
  );
}

/**
 * Compact networking summary built from existing data: who recommended or
 * introduced this person, whom they recommended or introduced, the most recent
 * meeting (dated today or earlier) and its next steps. (The full history is in
 * the Notes tab.) The meeting part depends on the browser's local date, so it
 * renders only after hydration.
 */
function NetworkingSummaryCard({ personId }: { personId: string }) {
  const { data, typesById } = useWorkspace();
  const navigation = useEntryNavigation();
  const today = useLocalToday();
  const summary = networkingSummary(personId, data, typesById, today);
  const { referredBy, referred, latestMeeting, latestNextSteps } = summary;
  if (referredBy.length === 0 && referred.length === 0 && !latestMeeting) return null;
  return (
    <section aria-label="Networking summary" className="grid gap-2.5 rounded-lg border bg-muted/30 p-3 text-sm">
      {referredBy.length > 0 && (
        <ReferralList title="Recommended or introduced by" items={referredBy} />
      )}
      {referred.length > 0 && (
        <ReferralList title="Recommended or introduced by them" items={referred} />
      )}
      {latestMeeting && (
        <div className="grid gap-0.5">
          <span className="text-xs font-medium text-muted-foreground">Most recent meeting</span>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 justify-self-start text-left text-primary hover:underline"
            onClick={() => navigation.openMeeting(personId, latestMeeting.id)}
          >
            <Users className="size-3.5 shrink-0" aria-hidden /> {meetingLabel(latestMeeting)}
          </button>
        </div>
      )}
      {latestMeeting && (
        <div className="grid gap-0.5">
          <span className="text-xs font-medium text-muted-foreground">Latest meeting’s next steps</span>
          {latestNextSteps ? (
            <p className="line-clamp-4 whitespace-pre-line">{latestNextSteps}</p>
          ) : (
            <p className="text-muted-foreground">None recorded.</p>
          )}
        </div>
      )}
    </section>
  );
}

function ReferralList({ title, items }: { title: string; items: Referral[] }) {
  const { entries, typesById } = useWorkspace();
  const navigation = useEntryNavigation();
  return (
    <div className="grid gap-1">
      <span className="text-xs font-medium text-muted-foreground">{title}</span>
      <ul className="grid gap-1">
        {items.map(({ relationship, otherId, meeting }) => {
          const other = entries.get(otherId);
          if (!other) return null;
          const { label } = describeRelationship(relationship, otherId, typesById);
          // The meeting always belongs to the source (the person who recommended or introduced).
          const meetingOwner = relationship.source_id;
          return (
            <li key={relationship.id} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => navigation.openEntry(other.id)}>
                {other.name}
              </button>
              <span className="text-xs text-muted-foreground">{label}</span>
              {meeting && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                  onClick={() => navigation.openMeeting(meetingOwner, meeting.id)}
                  aria-label={`Open meeting ${meetingLabel(meeting)}`}
                >
                  <Users className="size-3" aria-hidden /> {meetingLabel(meeting)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** "Open" link for a valid URL plus an advisory duplicate warning. */
function UrlHint({ url, kind, id }: { url: string | null; kind: "company" | "person"; id: string }) {
  const duplicates = useDuplicateWarnings(kind, kind === "company" ? { id, website: url } : { id, linkedin_url: url });
  const urlMatches = duplicates; // only the URL is compared here
  const valid = isOpenableUrl(url);
  if (!valid && urlMatches.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {valid && (
        <a href={url!} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">
          <ExternalLink className="size-3" aria-hidden /> Open
        </a>
      )}
      {urlMatches.map((d) => (
        <Link
          key={d.id}
          href={`${kind === "company" ? "/companies" : "/people"}?selected=${d.id}`}
          className="inline-flex items-center gap-1 text-amber-700 hover:underline dark:text-amber-400"
        >
          <AlertTriangle className="size-3" aria-hidden /> Also used by {d.name}
        </Link>
      ))}
    </span>
  );
}
