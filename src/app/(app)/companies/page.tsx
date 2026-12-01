import type { Metadata } from "next";
import { CompaniesSection } from "@/components/entries/lists";
import { WorkspaceProvider } from "@/components/workspace/workspace-provider";
import { requireSession } from "@/lib/auth/session";
import { loadWorkspace } from "@/lib/workspace/load";

export const metadata: Metadata = { title: "Companies · Networking Graph" };

export default async function CompaniesPage() {
  // Layouts do not re-run on every navigation, so each page checks too.
  const { db } = await requireSession();
  const data = await loadWorkspace(db, "company");
  return (
    <WorkspaceProvider initial={data}>
      <CompaniesSection />
    </WorkspaceProvider>
  );
}
