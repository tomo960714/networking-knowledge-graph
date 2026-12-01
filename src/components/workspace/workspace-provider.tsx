"use client";

/**
 * Client-side copy of the section's data. Loaded by the server page,
 * updated locally after each successful action, and replaced when the server
 * sends fresher data (router.refresh()).
 */

import { createContext, useContext, useEffect, useMemo, useReducer, type ReactNode } from "react";
import type { EntityKind } from "@/lib/db/constants";
import type {
  EntityTagRow, NoteRow, RelationshipRow, RelationshipTypeRow, TagRow, TaskRow,
} from "@/lib/db/database.types";
import type { EntryRef, EntryRow, WorkspaceData } from "@/lib/workspace/types";

type Action =
  | { type: "reset"; data: WorkspaceData }
  | { type: "upsertEntry"; kind: EntityKind; row: EntryRow }
  | { type: "removeEntries"; ids: string[] }
  | { type: "reparentChildren"; fromParentId: string; toParentId: string | null }
  | { type: "upsertNote"; note: NoteRow }
  | { type: "removeNote"; id: string }
  | { type: "upsertRelationship"; relationship: RelationshipRow }
  | { type: "removeRelationship"; id: string }
  | { type: "upsertTag"; tag: TagRow }
  | { type: "removeTag"; id: string }
  | { type: "addEntityTag"; row: EntityTagRow }
  | { type: "removeEntityTag"; entityId: string; tagId: string };

const LIST_KEY = { task: "tasks", company: "companies", person: "people" } as const;

function upsert<T extends { id: string }>(list: T[], row: T): T[] {
  const index = list.findIndex((x) => x.id === row.id);
  if (index === -1) return [...list, row];
  const copy = list.slice();
  copy[index] = row;
  return copy;
}

export function workspaceReducer(state: WorkspaceData, action: Action): WorkspaceData {
  switch (action.type) {
    case "reset":
      return action.data;
    case "upsertEntry": {
      const key = LIST_KEY[action.kind];
      return { ...state, [key]: upsert(state[key] as EntryRow[], action.row) };
    }
    case "removeEntries": {
      const ids = new Set(action.ids);
      return {
        ...state,
        tasks: state.tasks.filter((t) => !ids.has(t.id)),
        companies: state.companies.filter((c) => !ids.has(c.id)),
        people: state.people.filter((p) => !ids.has(p.id)),
        relationships: state.relationships.filter((r) => !ids.has(r.source_id) && !ids.has(r.target_id)),
        entityTags: state.entityTags.filter((t) => !ids.has(t.entity_id)),
        notes: state.notes.filter((n) => !ids.has(n.entity_id)),
      };
    }
    case "reparentChildren":
      return {
        ...state,
        tasks: state.tasks.map((t): TaskRow =>
          t.parent_id === action.fromParentId ? { ...t, parent_id: action.toParentId } : t,
        ),
      };
    case "upsertNote":
      return { ...state, notes: upsert(state.notes, action.note) };
    case "removeNote":
      return {
        ...state,
        notes: state.notes.filter((n) => n.id !== action.id),
        relationships: state.relationships.map((r) =>
          r.source_note_id === action.id ? { ...r, source_note_id: null } : r,
        ),
      };
    case "upsertRelationship":
      return { ...state, relationships: upsert(state.relationships, action.relationship) };
    case "removeRelationship":
      return { ...state, relationships: state.relationships.filter((r) => r.id !== action.id) };
    case "upsertTag":
      return { ...state, tags: upsert(state.tags, action.tag) };
    case "removeTag":
      return {
        ...state,
        tags: state.tags.filter((t) => t.id !== action.id),
        entityTags: state.entityTags.filter((t) => t.tag_id !== action.id),
      };
    case "addEntityTag":
      return state.entityTags.some((t) => t.entity_id === action.row.entity_id && t.tag_id === action.row.tag_id)
        ? state
        : { ...state, entityTags: [...state.entityTags, action.row] };
    case "removeEntityTag":
      return {
        ...state,
        entityTags: state.entityTags.filter((t) => !(t.entity_id === action.entityId && t.tag_id === action.tagId)),
      };
  }
}

type WorkspaceContextValue = {
  data: WorkspaceData;
  dispatch: (action: Action) => void;
  /** Every task, company and person by id (for names and pickers). */
  entries: ReadonlyMap<string, EntryRef>;
  typesById: ReadonlyMap<string, RelationshipTypeRow>;
  tagsById: ReadonlyMap<string, TagRow>;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ initial, children }: { initial: WorkspaceData; children: ReactNode }) {
  const [data, dispatch] = useReducer(workspaceReducer, initial);

  // Fresh server data (navigation or router.refresh()) replaces the local copy.
  useEffect(() => {
    dispatch({ type: "reset", data: initial });
  }, [initial]);

  const value = useMemo<WorkspaceContextValue>(() => {
    const entries = new Map<string, EntryRef>();
    for (const t of data.tasks) entries.set(t.id, { id: t.id, kind: "task", name: t.name });
    for (const c of data.companies) entries.set(c.id, { id: c.id, kind: "company", name: c.name });
    for (const p of data.people) entries.set(p.id, { id: p.id, kind: "person", name: p.name });
    return {
      data,
      dispatch,
      entries,
      typesById: new Map(data.relationshipTypes.map((t) => [t.id, t])),
      tagsById: new Map(data.tags.map((t) => [t.id, t])),
    };
  }, [data]);

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return value;
}

export function rowsOf(data: WorkspaceData, kind: EntityKind): EntryRow[] {
  return data[LIST_KEY[kind]];
}
