import type { Metadata } from "next";
import { NetworkScreen } from "@/components/network/network-view";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import { requireSession } from "@/lib/auth/session";
import { listNodePositions } from "@/lib/db/positions";
import { loadWorkspace } from "@/lib/workspace/load";

export const metadata: Metadata = { title: "Network · Networking Graph" };

export default async function NetworkPage() {
  // Layouts do not re-run on every navigation, so each page checks too.
  const { db } = await requireSession();
  const [data, positions] = await Promise.all([loadWorkspace(db, "all"), listNodePositions(db)]);
  return (
    <WorkspaceProvider initial={data}>
      <NetworkScreen positions={positions} />
    </WorkspaceProvider>
  );
}
