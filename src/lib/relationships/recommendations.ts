/**
 * Advisory duplicate detection for recommendations recorded in the
 * after-meeting workflow (pure). Relationships have no uniqueness rule:
 * recording the same recommendation twice is allowed after a warning.
 */

import type { RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";

export type RecommendationMatches = {
  /** The same recommendation, recorded from this meeting. */
  fromMeeting: RelationshipRow[];
  /** The same recommendation, recorded from another meeting or without one. */
  elsewhere: RelationshipRow[];
};

/** Existing "<source> recommended <target>" relationships, split by originating meeting. */
export function recommendationMatches(
  relationships: readonly RelationshipRow[],
  { sourceId, targetId, typeId, meetingId }: { sourceId: string; targetId: string; typeId: string; meetingId: string | null },
): RecommendationMatches {
  const same = relationships.filter((r) => r.source_id === sourceId && r.target_id === targetId && r.type_id === typeId);
  return {
    fromMeeting: same.filter((r) => meetingId !== null && r.source_note_id === meetingId),
    elsewhere: same.filter((r) => meetingId === null || r.source_note_id !== meetingId),
  };
}

/** Recommendations recorded from this meeting by its person (oldest first). */
export function recommendationsFromMeeting(
  relationships: readonly RelationshipRow[],
  types: ReadonlyMap<string, RelationshipTypeRow>,
  meeting: { id: string; entity_id: string },
): RelationshipRow[] {
  return relationships.filter(
    (r) => r.source_note_id === meeting.id && r.source_id === meeting.entity_id && !!r.type_id && types.get(r.type_id)?.key === "recommended",
  );
}
