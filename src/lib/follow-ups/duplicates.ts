/**
 * Advisory duplicate warnings for follow-ups: an OPEN follow-up of the same
 * entry whose title is equal after normalization (case, accents, punctuation
 * and spacing ignored). Never blocks anything; there is no uniqueness rule in
 * the database, and identical titles are legitimate.
 */

import type { FollowUpRow } from "@/lib/db/database.types";
import { normalizeText } from "@/lib/duplicates";

export function followUpTitleKey(title: string): string {
  return normalizeText(title);
}

/**
 * Open follow-ups of `entityId` with the same normalized title. `excludeId`
 * is the follow-up being edited, or the id of the creation attempt — so a
 * retry that finds its own saved follow-up never reports it as a duplicate.
 * A title that normalizes to nothing matches nothing.
 */
export function findFollowUpDuplicates(
  followUps: readonly FollowUpRow[],
  candidate: { entityId: string; title: string; excludeId?: string | null },
): FollowUpRow[] {
  const key = followUpTitleKey(candidate.title);
  if (!key) return [];
  return followUps.filter(
    (f) =>
      !f.is_completed &&
      f.entity_id === candidate.entityId &&
      f.id !== candidate.excludeId &&
      followUpTitleKey(f.title) === key,
  );
}

/** What a duplicate acknowledgement refers to: this title on this entry. */
export function duplicateAckKey(entityId: string, title: string): string {
  return `${entityId}\u0000${followUpTitleKey(title)}`;
}
