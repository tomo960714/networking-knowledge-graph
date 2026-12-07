import type { Metadata } from "next";
import { DashboardView } from "@/components/dashboard/dashboard-view";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import { requireSession } from "@/lib/auth/session";
import { loadWorkspace } from "@/lib/workspace/load";

export const metadata: Metadata = { title: "Dashboard · Networking Graph" };

/**
 * The networking dashboard. Uses the same complete workspace load as the
 * People page (every person note, so every meeting): no extra queries. A
 * failed load shows the app's error page — never an empty dashboard.
 */
export default async function DashboardPage() {
  // Layouts do not re-run on every navigation, so each page checks too.
  const { db } = await requireSession();
  const data = await loadWorkspace(db, "person");
  return (
    <WorkspaceProvider initial={data}>
      <DashboardView />
    </WorkspaceProvider>
  );
}
