"use client";

import { useMemo } from "react";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import type { EntityKind } from "@/lib/db/constants";
import { REASON_LABEL, findCompanyDuplicates, findPersonDuplicates } from "@/lib/duplicates";

export type DuplicateWarning = { id: string; name: string; reasons: string };

/** Advisory duplicate matches for a company or person (never for tasks). */
export function useDuplicateWarnings(
  kind: EntityKind,
  candidate: { id?: string; name?: string | null; website?: string | null; linkedin_url?: string | null },
): DuplicateWarning[] {
  const { data } = useWorkspace();
  const { id, name, website, linkedin_url } = candidate;
  return useMemo(() => {
    const matches =
      kind === "company"
        ? findCompanyDuplicates(data.companies, { id, name, website })
        : kind === "person"
          ? findPersonDuplicates(data.people, { id, name, linkedin_url })
          : [];
    return matches.map((m) => ({
      id: m.entry.id,
      name: m.entry.name,
      reasons: m.reasons.map((r) => REASON_LABEL[r]).join(", "),
    }));
  }, [kind, data.companies, data.people, id, name, website, linkedin_url]);
}
