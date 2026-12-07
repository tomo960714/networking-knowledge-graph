"use client";

/**
 * The networking dashboard (/dashboard, the default page after signing in):
 * what to do (follow-ups), who to contact (reconnect suggestions, recommended
 * contacts) and what happened recently (meetings), plus contact status
 * counts. Everything is derived from the loaded workspace (no extra
 * requests) and recomputed when it or the local date changes.
 *
 * Layout: on wide screens follow-ups take two thirds, people one third; on
 * narrow screens one column in priority order. The DOM follows that priority
 * order (Overdue, Next 7 days, people sections, No due date / Recently
 * completed, Contact status); grid placement arranges it in columns, so the
 * keyboard order stays close to the visual one.
 */

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, ListTree, Users } from "lucide-react";
import { CreateEntryDialog } from "@/components/entries/create-entry-dialog";
import { useLocalToday } from "@/components/follow-ups/use-local-today";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace/workspace-provider";
import { deriveDatedDashboard, derivePeopleOverview } from "@/lib/dashboard/derive";
import { formatCalendarDate } from "@/lib/dates/local-date";
import type { EntityKind } from "@/lib/db/constants";
import { SECTION_PATH } from "@/lib/workspace/types";
import { useDashboardFollowUps } from "./dashboard-follow-ups";
import { ReconnectSection, RecentMeetingsSection, RecommendedSection, StatusOverviewSection } from "./people-sections";
import { focusSectionHeading, SECTION_ID, type SectionKey } from "./section";

export function DashboardView() {
  const { data, typesById } = useWorkspace();
  const today = useLocalToday();
  const overview = useMemo(() => derivePeopleOverview(data, typesById), [data, typesById]);
  const dated = useMemo(() => (today ? deriveDatedDashboard(data, today) : null), [data, today]);
  const [announcement, setAnnouncement] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const followUps = useDashboardFollowUps({ dated, rootRef, announce: setAnnouncement });

  if (overview.isEmptyWorkspace) return <EmptyWorkspace />;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div ref={rootRef} className="mx-auto grid max-w-6xl gap-4 p-4">
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-lg font-semibold">Dashboard</h1>
          {today && <p className="text-sm text-muted-foreground">{formatCalendarDate(today)}</p>}
        </header>

        {dated && (
          <SummaryNav
            items={[
              { key: "overdue", label: `${dated.followUps.overdue.length} overdue` },
              { key: "upcoming", label: `${dated.followUps.upcoming.length} due in the next 7 days` },
              { key: "reconnect", label: `${dated.reconnect.length} to reconnect with` },
              { key: "recommended", label: `${overview.recommended.length} recommended` },
            ]}
          />
        )}

        <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
          <div className="grid gap-4 lg:col-span-2 lg:row-start-1">{followUps.primary}</div>
          <div className="grid gap-4 lg:col-start-3 lg:row-span-2 lg:row-start-1">
            <ReconnectSection suggestions={dated?.reconnect ?? null} announce={setAnnouncement} />
            <RecommendedSection recommended={overview.recommended} />
            <RecentMeetingsSection meetings={dated?.recentMeetings ?? null} futureCount={dated?.futureMeetings ?? 0} />
          </div>
          {followUps.secondary && <div className="grid gap-4 lg:col-span-2 lg:row-start-2">{followUps.secondary}</div>}
          <div className="lg:col-start-3 lg:row-start-3">
            <StatusOverviewSection overview={overview} />
          </div>
        </div>
        <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      </div>
      {followUps.dialogs}
    </div>
  );
}

/** Counts that link to their sections (in-page navigation, not statistics). */
function SummaryNav({ items }: { items: { key: SectionKey; label: string }[] }) {
  return (
    <nav aria-label="Dashboard summary">
      <ul className="flex flex-wrap gap-2">
        {items.map(({ key, label }) => (
          <li key={key}>
            <a
              href={`#${SECTION_ID[key]}`}
              onClick={(event) => {
                if (focusSectionHeading(key)) event.preventDefault();
              }}
              className="inline-flex rounded-md border px-2.5 py-1 text-sm hover:bg-muted/60"
            >
              {label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const START: { kind: EntityKind; label: string; icon: typeof Users }[] = [
  { kind: "person", label: "Add a person", icon: Users },
  { kind: "company", label: "Add a company", icon: Building2 },
  { kind: "task", label: "Add a task", icon: ListTree },
];

/** No tasks, companies or people yet: one welcome card instead of empty sections. */
function EmptyWorkspace() {
  const router = useRouter();
  const [creating, setCreating] = useState<EntityKind | null>(null);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid max-w-2xl gap-4 p-4">
        <h1 className="text-lg font-semibold">Dashboard</h1>
        <section aria-labelledby="dashboard-welcome" className="grid gap-3 rounded-lg border p-4">
          <h2 id="dashboard-welcome" className="text-base font-semibold">Start your network</h2>
          <p className="text-sm text-muted-foreground">
            This page will show your overdue and upcoming follow-ups, people worth reconnecting with, recommended
            contacts and your recent meetings. Start by adding a person, a company or a task (a capability you
            want to use).
          </p>
          <div className="flex flex-wrap gap-2">
            {START.map(({ kind, label, icon: Icon }) => (
              <Button key={kind} type="button" variant="outline" size="sm" onClick={() => setCreating(kind)}>
                <Icon className="size-4" aria-hidden /> {label}
              </Button>
            ))}
          </div>
        </section>
      </div>
      {creating && (
        <CreateEntryDialog
          kind={creating}
          open
          onOpenChange={(open) => {
            if (!open) setCreating(null);
          }}
          onCreated={(row) => router.push(`${SECTION_PATH[row.kind]}?selected=${encodeURIComponent(row.id)}`)}
        />
      )}
    </div>
  );
}
