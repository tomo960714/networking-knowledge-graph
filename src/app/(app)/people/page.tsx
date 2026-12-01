import type { Metadata } from "next";
import { PeopleSection } from "@/components/entries/lists";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import { requireSession } from "@/lib/auth/session";
import { loadWorkspace } from "@/lib/workspace/load";

export const metadata: Metadata = { title: "People · Networking Graph" };

export default async function PeoplePage() {
  // Layouts do not re-run on every navigation, so each page checks too.
  const { db } = await requireSession();
  const data = await loadWorkspace(db, "person");
  return (
    <WorkspaceProvider initial={data}>
      <PeopleSection />
    </WorkspaceProvider>
  );
}
